import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  Agent,
  AgentDistilledRule,
  Approval,
  AuditEvent,
  AuditIntegrityStatus,
  ConnectorDomainSyncPolicies,
  DeliverableReviewReport,
  Department,
  Evidence,
  Execution,
  ExecutionStepInvocation,
  ExtensionConfigKey,
  MetricDefinition,
  Organization,
  PersonalApprovalDecision,
  PersonalApprovalProfile,
  PersonalApprovalRule,
  PersonalApprovalRuleConditions,
  PersonalApprovalRuleOrigin,
  Project,
  ProjectMember,
  ProjectMemberRole,
  RiskAlert,
  RiskNotificationRecord,
  Role,
  RoleDataScope,
  Signal,
  Source,
  TaskDependency,
  TencentMeetingConfig,
  TransactionRecord,
  User,
  WorkDiscovery,
  WorkItem,
  WorkflowDefinition,
  WorkflowRun,
} from '../../src/types/domain';
import { buildRebasedSeedBundle, nowTimestamp } from './seedBootstrap';
import {
  isProductionMode,
  resolveBackupDir,
  resolveBackupRetentionCount,
  resolveDbPath,
} from '../security/runtimeConfig';

export class ProductionResetForbiddenError extends Error {
  constructor(message = '生产环境禁止执行演示数据库重置操作') {
    super(message);
    this.name = 'ProductionResetForbiddenError';
  }
}

export interface DatabasePersistenceDiagnostics {
  ok: boolean;
  persistenceMode: 'sqlite_file' | 'memory';
  dbFileName: string;
  journalMode: string;
  foreignKeys: boolean;
  synchronousMode: number;
  busyTimeoutMs: number;
  appliedMigrationsCount: number;
  latestMigration: string | null;
  appliedMigrations: string[];
  dbSizeBytes: number;
  walSizeBytes: number;
  integrityOk: boolean | null;
  checkedAt: string;
  error?: string;
}

export interface DatabaseBackupMetadata {
  backupId: string;
  fileName: string;
  filePath: string;
  createdAt: string;
  label: string;
  sizeBytes: number;
  sha256: string;
  appliedMigrationsCount: number;
  latestMigration: string | null;
  auditLogCount: number;
  workItemCount: number;
  integrityOk: boolean;
}

export interface DatabaseBackupVerificationResult {
  valid: boolean;
  fileName: string;
  filePath: string;
  sizeBytes: number;
  sha256: string;
  checksumMatched: boolean | null;
  integrityOk: boolean;
  requiredTablesPresent: boolean;
  missingTables: string[];
  appliedMigrationsCount: number;
  latestMigration: string | null;
  auditLogCount: number;
  workItemCount: number;
  errors: string[];
}

export interface DatabaseRestoreResult {
  ok: true;
  restoredFrom: string;
  targetDbPath: string;
  preRestoreBackupPath: string | null;
  appliedMigrationsCount: number;
  latestMigration: string | null;
  auditLogCount: number;
  workItemCount: number;
  integrityOk: true;
  restoredAt: string;
}

const BACKUP_FILE_REGEX = /^[a-zA-Z0-9._-]+\.sqlite$/;
const REQUIRED_CORE_TABLES = [
  'schema_migrations',
  'organizations',
  'departments',
  'roles',
  'users',
  'projects',
  'work_items',
  'audit_logs',
];

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function confineBackupPath(backupDir: string, fileName: string): string {
  const baseDir = path.resolve(backupDir);
  if (!BACKUP_FILE_REGEX.test(fileName)) {
    throw new Error('非法的备份文件名：仅允许字母、数字、点、连字符与下划线，且必须以 .sqlite 结尾');
  }
  const resolved = path.resolve(baseDir, fileName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('拒绝路径穿越：备份文件路径超出受限备份目录');
  }
  return resolved;
}

function inspectSqliteFile(filePath: string): {
  integrityOk: boolean;
  requiredTablesPresent: boolean;
  missingTables: string[];
  appliedMigrationsCount: number;
  latestMigration: string | null;
  auditLogCount: number;
  workItemCount: number;
} {
  const roDb = new DatabaseSync(filePath, { readOnly: true });
  try {
    const checkRow = roDb.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
    const integrityOk = checkRow?.integrity_check === 'ok';
    const tableRows = roDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as { name: string }[];
    const tableSet = new Set(tableRows.map((r) => r.name));
    const missingTables = REQUIRED_CORE_TABLES.filter((t) => !tableSet.has(t));
    const requiredTablesPresent = missingTables.length === 0;

    let appliedMigrationsCount = 0;
    let latestMigration: string | null = null;
    if (tableSet.has('schema_migrations')) {
      const migs = roDb
        .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
        .all() as { version: string }[];
      appliedMigrationsCount = migs.length;
      latestMigration = migs.length > 0 ? migs[migs.length - 1].version : null;
    }

    let auditLogCount = 0;
    if (tableSet.has('audit_logs')) {
      auditLogCount = Number(
        (roDb.prepare('SELECT COUNT(*) AS cnt FROM audit_logs').get() as { cnt: number }).cnt
      );
    }

    let workItemCount = 0;
    if (tableSet.has('work_items')) {
      workItemCount = Number(
        (roDb.prepare('SELECT COUNT(*) AS cnt FROM work_items').get() as { cnt: number }).cnt
      );
    }

    return {
      integrityOk,
      requiredTablesPresent,
      missingTables,
      appliedMigrationsCount,
      latestMigration,
      auditLogCount,
      workItemCount,
    };
  } finally {
    roDb.close();
  }
}

export function isProductionRuntime(): boolean {
  return isProductionMode();
}

function computeAuditEntryHash(ev: AuditEvent, prevHash: string): string {
  const payload = [
    ev.id,
    ev.timestamp,
    ev.actorType,
    ev.actorId,
    ev.actorName,
    ev.category || '任务编辑',
    ev.entityType,
    ev.entityId,
    ev.action,
    ev.result || '成功',
    ev.detail,
    ev.sourceRef ?? '',
    prevHash,
  ].join('|');
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function isSqliteCorruptionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; errcode?: unknown; message?: unknown; errstr?: unknown };
  const msg = `${String(e.message ?? '')} ${String(e.errstr ?? '')}`.toLowerCase();
  if (
    msg.includes('database disk image is malformed') ||
    msg.includes('file is not a database') ||
    msg.includes('malformed')
  ) {
    return true;
  }
  return e.code === 'ERR_SQLITE_ERROR' && (e.errcode === 11 || e.errcode === 26);
}

function moveFileSafe(src: string, dest: string): void {
  try {
    fs.renameSync(src, dest);
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code === 'EXDEV') {
      fs.copyFileSync(src, dest);
      fs.rmSync(src, { force: true });
      return;
    }
    throw err;
  }
}

function quarantineCorruptedSqliteFiles(dbPath: string): string | null {
  const baseName = path.basename(dbPath);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const quarantineRoot = path.join(os.tmpdir(), 'haflow-db-quarantine');
  const quarantineDir = path.join(quarantineRoot, `corrupted-auto-${stamp}`);
  fs.mkdirSync(quarantineDir, { recursive: true });
  let movedAny = false;
  for (const suffix of ['', '-wal', '-shm']) {
    const src = `${dbPath}${suffix}`;
    if (fs.existsSync(src)) {
      moveFileSafe(src, path.join(quarantineDir, `${baseName}${suffix}`));
      movedAny = true;
    }
  }
  return movedAny ? quarantineDir : null;
}

export class HAFlowDatabase {
  public db!: DatabaseSync;
  public readonly dbPath: string;
  private closed = false;
  private auditIntegrityCache: { key: string; value: AuditIntegrityStatus } | null = null;

  constructor(dbPath?: string) {
    this.dbPath = resolveDbPath(dbPath);
    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }
    this.initializeDatabaseWithRecovery();
  }

  private openAndBootstrapDatabase() {
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(
      'PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL; PRAGMA wal_autocheckpoint = 100; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000; PRAGMA mmap_size = 134217728;'
    );
    if (this.dbPath !== ':memory:') {
      const checkRow = this.db.prepare('PRAGMA quick_check(1)').get() as { quick_check?: string } | undefined;
      if (checkRow?.quick_check !== 'ok') {
        const err = new Error(`database disk image is malformed (quick_check: ${checkRow?.quick_check ?? 'unknown'})`) as Error & {
          code?: string;
          errcode?: number;
        };
        err.code = 'ERR_SQLITE_ERROR';
        err.errcode = 11;
        throw err;
      }
    }
    this.runMigrations();
    this.ensureSeeded();
    if (this.dbPath !== ':memory:') {
      this.checkpointWal();
    }
  }

  private initializeDatabaseWithRecovery() {
    try {
      this.openAndBootstrapDatabase();
    } catch (err) {
      if (this.dbPath === ':memory:' || isProductionRuntime() || !isSqliteCorruptionError(err)) {
        throw err;
      }
      try {
        this.db?.close();
      } catch {
        // ignore secondary close error on corrupted handle
      }
      const quarantineDir = quarantineCorruptedSqliteFiles(this.dbPath);
      this.openAndBootstrapDatabase();
      console.info(
        `[HAFlow][DB][AutoRecovery] 检测到开发库 SQLite 异常（${err instanceof Error ? err.message : String(err)}），` +
          `已将原文件隔离至 ${quarantineDir ?? '(none)'} 并完成健康数据库重建。`
      );
    }
  }

  public isClosed(): boolean {
    return this.closed;
  }

  public checkpointWal(): { busy: number; log: number; checkpointed: number } | null {
    if (this.closed || this.dbPath === ':memory:') return null;
    try {
      const row = this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as
        | { busy?: number; log?: number; checkpointed?: number }
        | undefined;
      return {
        busy: Number(row?.busy ?? 0),
        log: Number(row?.log ?? 0),
        checkpointed: Number(row?.checkpointed ?? 0),
      };
    } catch {
      return null;
    }
  }

  public close() {
    if (this.closed) return;
    try {
      if (this.dbPath !== ':memory:') {
        this.checkpointWal();
      }
    } finally {
      this.closed = true;
      this.db.close();
    }
  }

  private runMigrations() {
    const migrationsDir = path.resolve(process.cwd(), 'db', 'migrations');
    if (!fs.existsSync(migrationsDir)) return;
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);'
    );
    const appliedRows = this.db.prepare('SELECT version FROM schema_migrations').all() as { version: string }[];
    const applied = new Set(appliedRows.map((r) => r.version));
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      this.db.exec('BEGIN');
      try {
        this.db.exec(sql);
        this.db
          .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
          .run(file, nowTimestamp());
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  private ensureSeeded() {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM organizations').get() as { cnt: number };
    if (row.cnt === 0) {
      this.seedDatabase();
      this.checkpointWal();
      return;
    }
    if (!isProductionRuntime()) {
      const existing = this.db
        .prepare("SELECT id FROM users WHERE id = 'usr-lwr' OR lower(email) = 'lwr@iboran.com' LIMIT 1")
        .get() as { id?: string } | undefined;
      if (!existing?.id) {
        const bundle = buildRebasedSeedBundle();
        const seedLwr = bundle.users.find((u) => u.id === 'usr-lwr');
        if (seedLwr) {
          this.db
            .prepare(
              `INSERT OR IGNORE INTO users (id, name, email, password_hash, title, department_id, role_id, initials, avatar_color,
                weekly_capacity_points, available_hours_per_week, skills_json, responsibilities_json,
                historical_on_time_rate, historical_completed_count, active, is_demo_account, must_change_password)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              seedLwr.id,
              seedLwr.name,
              seedLwr.email.toLowerCase(),
              seedLwr.passwordHash,
              seedLwr.title,
              seedLwr.departmentId,
              seedLwr.roleId,
              seedLwr.initials,
              seedLwr.avatarColor,
              seedLwr.weeklyCapacityPoints,
              seedLwr.availableHoursPerWeek ?? 36,
              JSON.stringify(seedLwr.skills ?? []),
              JSON.stringify(seedLwr.responsibilities ?? []),
              seedLwr.historicalOnTimeRate ?? 96,
              seedLwr.historicalCompletedCount ?? 28,
              seedLwr.active ? 1 : 0,
              seedLwr.isDemoAccount ? 1 : 0,
              seedLwr.mustChangePassword ? 1 : 0
            );
          this.checkpointWal();
        }
      }
    }
  }

  public resetToSeedData(): { preservedAuditCount: number } {
    if (isProductionRuntime()) {
      throw new ProductionResetForbiddenError('PRODUCTION_RESET_FORBIDDEN: 生产环境严禁执行演示数据库重置操作');
    }
    const preservedAuditCount = this.getAuditLogCount();
    // CRITICAL AUDIT SECURITY RULE:
    // 'audit_logs' MUST NEVER be included in reset deletions.
    // Audit history is strictly append-only (also enforced by SQLite BEFORE UPDATE / BEFORE DELETE triggers).
    const tables = [
      'agent_distilled_rules',
      'system_extension_configs',
      'auth_login_attempts',
      'workflow_runs',
      'workflows',
      'idempotency_keys',
      'transaction_journal',
      'metric_definitions',
      'risk_notifications',
      'risk_alerts',
      'discoveries',
      'approvals',
      'evidence_meta',
      'evidence',
      'execution_step_invocations',
      'executions',
      'task_dependencies',
      'work_items',
      'signals',
      'project_members',
      'projects',
      'sources',
      'agents',
      'users',
      'role_policies',
      'roles',
      'departments',
      'organizations',
    ];
    this.db.exec('BEGIN');
    try {
      for (const t of tables) {
        this.db.exec(`DELETE FROM ${t}`);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    this.seedDatabase({ preserveExistingAudit: true });
    this.checkpointWal();
    return { preservedAuditCount };
  }

  private seedDatabase(options?: { preserveExistingAudit?: boolean }) {
    const bundle = buildRebasedSeedBundle();
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          'INSERT INTO organizations (id, name, code, industry, strategic_goals_json) VALUES (?, ?, ?, ?, ?)'
        )
        .run(
          bundle.organization.id,
          bundle.organization.name,
          bundle.organization.code,
          bundle.organization.industry,
          JSON.stringify(bundle.organization.strategicGoals)
        );

      const insDept = this.db.prepare(
        'INSERT INTO departments (id, organization_id, name, code, manager_id, description, capacity_hours_per_week) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      for (const d of bundle.departments) {
        insDept.run(d.id, d.organizationId, d.name, d.code, d.managerId, d.description, d.capacityHoursPerWeek);
      }

      const insRole = this.db.prepare(
        'INSERT INTO roles (id, name, code, permissions_json, can_approve_high_risk_agent, can_approve_discovery, description) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      for (const r of bundle.roles) {
        insRole.run(
          r.id,
          r.name,
          r.code,
          JSON.stringify(r.permissions),
          r.canApproveHighRiskAgent ? 1 : 0,
          r.canApproveDiscovery ? 1 : 0,
          r.description
        );
      }

      const insUser = this.db.prepare(
        `INSERT INTO users (id, name, email, password_hash, title, department_id, role_id, initials, avatar_color,
          weekly_capacity_points, available_hours_per_week, skills_json, responsibilities_json,
          historical_on_time_rate, historical_completed_count, active, is_demo_account, must_change_password)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const u of bundle.users) {
        insUser.run(
          u.id,
          u.name,
          u.email,
          u.passwordHash,
          u.title,
          u.departmentId,
          u.roleId,
          u.initials,
          u.avatarColor,
          u.weeklyCapacityPoints,
          u.availableHoursPerWeek ?? 36,
          JSON.stringify(u.skills ?? []),
          JSON.stringify(u.responsibilities ?? []),
          u.historicalOnTimeRate ?? 92,
          u.historicalCompletedCount ?? 20,
          u.active ? 1 : 0,
          u.isDemoAccount ? 1 : 0,
          u.mustChangePassword ? 1 : 0
        );
      }

      for (const a of bundle.agents) this.upsertAgent(a);
      for (const s of bundle.sources) this.upsertSource(s);
      for (const p of bundle.projects) this.upsertProject({ ...p, dataOrigin: 'seed_demo' });
      for (const sig of bundle.signals) this.upsertSignal({ ...sig, dataOrigin: 'seed_demo' });
      for (const wi of bundle.workItems) this.upsertWorkItem({ ...wi, dataOrigin: 'seed_demo' });
      for (const dep of bundle.dependencies) this.upsertDependency(dep);
      for (const ex of bundle.executions) this.upsertExecution({ ...ex, dataOrigin: 'seed_demo' });
      for (const ev of bundle.evidence) this.upsertEvidence({ ...ev, dataOrigin: 'seed_demo' });
      for (const ap of bundle.approvals) this.upsertApproval(ap);
      for (const d of bundle.discoveries) this.upsertDiscovery({ ...d, dataOrigin: 'seed_demo' });
      for (const r of bundle.riskAlerts) this.upsertRiskAlert({ ...r, dataOrigin: 'seed_demo' });
      for (const m of bundle.metricDefinitions) {
        this.db
          .prepare(
            'INSERT INTO metric_definitions (id, scope, category, name, formula, unit, caveat) VALUES (?, ?, ?, ?, ?, ?, ?)'
          )
          .run(m.id, m.scope, m.category, m.name, m.formula, m.unit, m.caveat);
      }
      for (const ev of bundle.events) {
        this.insertAuditLog(ev, { skipIfExists: Boolean(options?.preserveExistingAudit) });
      }
      for (const wf of bundle.workflows) this.upsertWorkflow(wf);

      const baselineRules: AgentDistilledRule[] = [
        {
          id: 'RULE-001',
          title: '性能与压测类交付物量化指标硬校验',
          targetAgent: '交付物 AI 验收辅审引擎',
          condition: '验收标准含「压测 / 并发 / 响应时间」',
          action: '缺少并发数、错误率或 P99 延迟任一指标时，结论强制降级为「需补充材料」',
          confidence: 96,
          hitCount: 19,
          status: '已发布生效',
          version: 'v1.2',
          sourceRef: 'BASELINE',
          createdBy: 'system',
          updatedAt: nowTimestamp(),
        },
        {
          id: 'RULE-002',
          title: '高风险写回 ERP 动作双人复核边界',
          targetAgent: 'Master Agent · DAG 调度器',
          condition: '执行步骤调用 SAP / 用友 / 金蝶 状态写回工具且涉及金额字段',
          action: '自动插入「人工审批卡点」节点，严禁 Agent 静默自动执行',
          confidence: 99,
          hitCount: 34,
          status: '已发布生效',
          version: 'v1.1',
          sourceRef: 'BASELINE',
          createdBy: 'system',
          updatedAt: nowTimestamp(),
        },
        {
          id: 'RULE-003',
          title: '跨部门依赖阻塞 24 小时自动升级策略',
          targetAgent: '风控巡检与自动催办 Agent',
          condition: 'P0/P1 任务处于「阻塞」状态超过 24 小时且催办未响应',
          action: '自动抄送关联部门负责人并生成风险升级简报',
          confidence: 91,
          hitCount: 12,
          status: '待人工审核',
          version: 'v1.3-rc',
          sourceRef: 'BASELINE',
          createdBy: 'system',
          updatedAt: nowTimestamp(),
        },
      ];
      for (const rule of baselineRules) {
        this.upsertAgentDistilledRule(rule);
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  // ---- Readers ----

  public getOrganization(): Organization {
    const r = this.db.prepare('SELECT * FROM organizations LIMIT 1').get() as Record<string, unknown>;
    return {
      id: String(r.id),
      name: String(r.name),
      code: String(r.code),
      industry: String(r.industry),
      strategicGoals: parseJson(r.strategic_goals_json, []),
    };
  }

  public getDepartments(): Department[] {
    return (this.db.prepare('SELECT * FROM departments ORDER BY id').all() as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      organizationId: String(r.organization_id),
      name: String(r.name),
      code: String(r.code),
      managerId: String(r.manager_id),
      description: String(r.description),
      capacityHoursPerWeek: Number(r.capacity_hours_per_week),
    }));
  }

  public upsertDepartment(d: Department): Department {
    this.db
      .prepare(
        `INSERT INTO departments (id, organization_id, name, code, manager_id, description, capacity_hours_per_week)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           organization_id = excluded.organization_id,
           name = excluded.name,
           code = excluded.code,
           manager_id = excluded.manager_id,
           description = excluded.description,
           capacity_hours_per_week = excluded.capacity_hours_per_week`
      )
      .run(
        d.id,
        d.organizationId,
        d.name,
        d.code,
        d.managerId,
        d.description,
        d.capacityHoursPerWeek
      );
    return this.getDepartments().find((item) => item.id === d.id)!;
  }

  public deleteDepartment(deptId: string): boolean {
    const info = this.db.prepare('DELETE FROM departments WHERE id = ?').run(deptId);
    return Number(info.changes || 0) > 0;
  }

  public getRoles(): Role[] {
    const BUILTIN_DEFAULTS: Record<string, { dataScope: RoleDataScope; dataScopeLabel: string }> = {
      EXECUTIVE: { dataScope: 'enterprise', dataScopeLabel: '全企业授权范围' },
      DEPT_LEAD: { dataScope: 'department', dataScopeLabel: '仅授权所属部门范围' },
      INTEGRATION_ADMIN: { dataScope: 'integration', dataScopeLabel: '仅系统集成管理 + 本人任务协同' },
      MEMBER: { dataScope: 'self_department', dataScopeLabel: '仅本部门只读 + 本人任务执行（严禁跨部门读取）' },
    };

    const rows = this.db
      .prepare(
        `SELECT r.*, rp.data_scope AS policy_data_scope, rp.data_scope_label AS policy_data_scope_label, rp.is_system AS policy_is_system
         FROM roles r
         LEFT JOIN role_policies rp ON rp.role_id = r.id
         ORDER BY r.id`
      )
      .all() as Record<string, unknown>[];

    return rows.map((r) => {
      const code = String(r.code);
      const builtin = BUILTIN_DEFAULTS[code];
      const dataScope = (r.policy_data_scope ? String(r.policy_data_scope) : builtin?.dataScope || 'self_department') as RoleDataScope;
      const dataScopeLabel = r.policy_data_scope_label
        ? String(r.policy_data_scope_label)
        : builtin?.dataScopeLabel || '按角色数据范围授权';
      const isSystem = r.policy_is_system !== null && r.policy_is_system !== undefined
        ? Boolean(r.policy_is_system)
        : Boolean(builtin);
      return {
        id: String(r.id),
        name: String(r.name),
        code,
        permissions: parseJson(r.permissions_json, []),
        canApproveHighRiskAgent: Boolean(r.can_approve_high_risk_agent),
        canApproveDiscovery: Boolean(r.can_approve_discovery),
        description: String(r.description),
        dataScope,
        dataScopeLabel,
        isSystem,
      };
    });
  }

  public upsertRole(role: Role) {
    const ts = nowTimestamp();
    const dataScope: RoleDataScope = role.dataScope || 'self_department';
    const dataScopeLabel = role.dataScopeLabel || '自定义数据范围';
    const isSystem = role.isSystem ? 1 : 0;
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO roles (id, name, code, permissions_json, can_approve_high_risk_agent, can_approve_discovery, description)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             code = excluded.code,
             permissions_json = excluded.permissions_json,
             can_approve_high_risk_agent = excluded.can_approve_high_risk_agent,
             can_approve_discovery = excluded.can_approve_discovery,
             description = excluded.description`
        )
        .run(
          role.id,
          role.name,
          role.code,
          JSON.stringify(role.permissions),
          role.canApproveHighRiskAgent ? 1 : 0,
          role.canApproveDiscovery ? 1 : 0,
          role.description
        );
      this.db
        .prepare(
          `INSERT INTO role_policies (role_id, data_scope, data_scope_label, is_system, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(role_id) DO UPDATE SET
             data_scope = excluded.data_scope,
             data_scope_label = excluded.data_scope_label,
             is_system = excluded.is_system,
             updated_at = excluded.updated_at`
        )
        .run(role.id, dataScope, dataScopeLabel, isSystem, ts);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public deleteRole(roleId: string): boolean {
    const info = this.db.prepare('DELETE FROM roles WHERE id = ?').run(roleId);
    return Number(info.changes || 0) > 0;
  }

  public updateUserRole(userId: string, roleId: string): boolean {
    const info = this.db.prepare('UPDATE users SET role_id = ? WHERE id = ?').run(roleId, userId);
    return Number(info.changes || 0) > 0;
  }

  public updateOrganizationStrategicGoals(
    orgId: string,
    strategicGoals: Organization['strategicGoals']
  ): Organization {
    this.db
      .prepare('UPDATE organizations SET strategic_goals_json = ? WHERE id = ?')
      .run(JSON.stringify(strategicGoals), orgId);
    return this.getOrganization();
  }

  public updateUserProfile(
    userId: string,
    patch: {
      title?: string;
      skills?: string[];
      responsibilities?: string[];
      weeklyCapacityPoints?: number;
      availableHoursPerWeek?: number;
    }
  ): User | null {
    const existing = this.getUsers().find((u) => u.id === userId);
    if (!existing) return null;
    const nextTitle = patch.title !== undefined ? patch.title : existing.title;
    const nextSkills = patch.skills !== undefined ? patch.skills : existing.skills || [];
    const nextResponsibilities =
      patch.responsibilities !== undefined ? patch.responsibilities : existing.responsibilities || [];
    const nextCapacity =
      patch.weeklyCapacityPoints !== undefined ? patch.weeklyCapacityPoints : existing.weeklyCapacityPoints;
    const nextHours =
      patch.availableHoursPerWeek !== undefined
        ? patch.availableHoursPerWeek
        : existing.availableHoursPerWeek ?? 36;

    this.db
      .prepare(
        `UPDATE users
         SET title = ?, skills_json = ?, responsibilities_json = ?, weekly_capacity_points = ?, available_hours_per_week = ?
         WHERE id = ?`
      )
      .run(
        nextTitle,
        JSON.stringify(nextSkills),
        JSON.stringify(nextResponsibilities),
        nextCapacity,
        nextHours,
        userId
      );
    return this.getUsers().find((u) => u.id === userId) || null;
  }

  public createUser(params: {
    id: string;
    name: string;
    email: string;
    passwordHash: string;
    title: string;
    departmentId: string;
    roleId: string;
    initials: string;
    avatarColor: string;
    weeklyCapacityPoints: number;
    availableHoursPerWeek: number;
    skills: string[];
    responsibilities: string[];
    active?: boolean;
    mustChangePassword?: boolean;
  }): User {
    this.db
      .prepare(
        `INSERT INTO users (id, name, email, password_hash, title, department_id, role_id, initials, avatar_color,
          weekly_capacity_points, available_hours_per_week, skills_json, responsibilities_json,
          historical_on_time_rate, historical_completed_count, active, is_demo_account, must_change_password)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        params.id,
        params.name,
        params.email.toLowerCase(),
        params.passwordHash,
        params.title,
        params.departmentId,
        params.roleId,
        params.initials,
        params.avatarColor,
        params.weeklyCapacityPoints,
        params.availableHoursPerWeek,
        JSON.stringify(params.skills),
        JSON.stringify(params.responsibilities),
        95,
        0,
        params.active === false ? 0 : 1,
        0,
        params.mustChangePassword ? 1 : 0
      );
    this.checkpointWal();
    return this.getUsers().find((u) => u.id === params.id)!;
  }

  public updateUserOrg(
    userId: string,
    patch: {
      name?: string;
      title?: string;
      departmentId?: string;
      roleId?: string;
      active?: boolean;
    }
  ): User | null {
    const existing = this.getUsers().find((u) => u.id === userId);
    if (!existing) return null;
    const nextName = patch.name !== undefined ? patch.name : existing.name;
    const nextTitle = patch.title !== undefined ? patch.title : existing.title;
    const nextDept = patch.departmentId !== undefined ? patch.departmentId : existing.departmentId;
    const nextRole = patch.roleId !== undefined ? patch.roleId : existing.roleId;
    const nextActive = patch.active !== undefined ? patch.active : existing.active;
    const nextInitials = nextName.trim().slice(0, 1) || existing.initials;

    this.db
      .prepare(
        `UPDATE users
         SET name = ?, initials = ?, title = ?, department_id = ?, role_id = ?, active = ?
         WHERE id = ?`
      )
      .run(nextName, nextInitials, nextTitle, nextDept, nextRole, nextActive ? 1 : 0, userId);
    this.checkpointWal();
    return this.getUsers().find((u) => u.id === userId) || null;
  }

  public deleteUser(userId: string): boolean {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    this.db.prepare('DELETE FROM project_members WHERE user_id = ?').run(userId);
    const info = this.db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    if (Number(info.changes || 0) > 0) {
      this.checkpointWal();
      return true;
    }
    return false;
  }

  public getAgentDistilledRules(): AgentDistilledRule[] {
    const rows = this.db
      .prepare('SELECT * FROM agent_distilled_rules ORDER BY updated_at DESC, id ASC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      targetAgent: String(r.target_agent),
      condition: String(r.condition_text),
      action: String(r.action_text),
      confidence: Number(r.confidence ?? 90),
      hitCount: Number(r.hit_count ?? 0),
      status: String(r.status) as AgentDistilledRule['status'],
      version: String(r.version ?? 'v1.0'),
      sourceRef: r.source_ref ? String(r.source_ref) : undefined,
      sourceSampleId: r.source_sample_id ? String(r.source_sample_id) : undefined,
      createdBy: r.created_by ? String(r.created_by) : 'system',
      updatedAt: r.updated_at ? String(r.updated_at) : undefined,
    }));
  }

  public upsertAgentDistilledRule(rule: AgentDistilledRule): AgentDistilledRule {
    const updatedAt = rule.updatedAt || nowTimestamp();
    this.db
      .prepare(
        `INSERT INTO agent_distilled_rules (
          id, title, target_agent, condition_text, action_text, confidence, hit_count,
          status, version, source_ref, source_sample_id, created_by, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          target_agent = excluded.target_agent,
          condition_text = excluded.condition_text,
          action_text = excluded.action_text,
          confidence = excluded.confidence,
          hit_count = excluded.hit_count,
          status = excluded.status,
          version = excluded.version,
          source_ref = excluded.source_ref,
          source_sample_id = excluded.source_sample_id,
          created_by = excluded.created_by,
          updated_at = excluded.updated_at`
      )
      .run(
        rule.id,
        rule.title,
        rule.targetAgent,
        rule.condition,
        rule.action,
        Math.max(0, Math.min(100, Math.round(Number(rule.confidence) || 90))),
        Math.max(0, Math.round(Number(rule.hitCount) || 0)),
        rule.status,
        rule.version || 'v1.0',
        rule.sourceRef ?? null,
        rule.sourceSampleId ?? null,
        rule.createdBy || 'system',
        updatedAt
      );
    return { ...rule, updatedAt };
  }

  public deleteAgentDistilledRule(id: string): boolean {
    const info = this.db.prepare('DELETE FROM agent_distilled_rules WHERE id = ?').run(id);
    return Number(info.changes || 0) > 0;
  }

  public getExtensionConfig(
    key: ExtensionConfigKey
  ): { configKey: ExtensionConfigKey; config: Record<string, unknown>; updatedBy: string; updatedAt: string } | null {
    const r = this.db
      .prepare('SELECT config_key, config_json, updated_by, updated_at FROM system_extension_configs WHERE config_key = ?')
      .get(key) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      configKey: String(r.config_key) as ExtensionConfigKey,
      config: parseJson<Record<string, unknown>>(r.config_json, {}),
      updatedBy: String(r.updated_by),
      updatedAt: String(r.updated_at),
    };
  }

  public upsertExtensionConfig(
    key: ExtensionConfigKey,
    config: Record<string, unknown>,
    updatedBy: string
  ): { configKey: ExtensionConfigKey; config: Record<string, unknown>; updatedBy: string; updatedAt: string } {
    const updatedAt = nowTimestamp();
    this.db
      .prepare(
        `INSERT INTO system_extension_configs (config_key, config_json, updated_by, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(config_key) DO UPDATE SET
           config_json = excluded.config_json,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      )
      .run(key, JSON.stringify(config), updatedBy, updatedAt);
    return { configKey: key, config, updatedBy, updatedAt };
  }

  public getTencentMeetingConfig(): TencentMeetingConfig {
    const r = this.db
      .prepare(
        `SELECT enabled, api_base_url, app_id, sdk_id, default_operator_id, operator_id_type,
                default_lookback_days, auto_pull_on_webhook, auto_analyze_on_sync, updated_by, updated_at
         FROM tencent_meeting_configs WHERE id = 'default'`
      )
      .get() as Record<string, unknown> | undefined;
    if (!r) {
      return {
        enabled: true,
        apiBaseUrl: 'https://api.meeting.qq.com',
        appId: '',
        sdkId: '',
        defaultOperatorId: '',
        operatorIdType: 1,
        defaultLookbackDays: 14,
        autoPullOnWebhook: true,
        autoAnalyzeOnSync: true,
        updatedBy: 'system',
        updatedAt: nowTimestamp(),
      };
    }
    const opType = Number(r.operator_id_type);
    return {
      enabled: Number(r.enabled) !== 0,
      apiBaseUrl: String(r.api_base_url || 'https://api.meeting.qq.com'),
      appId: String(r.app_id || ''),
      sdkId: String(r.sdk_id || ''),
      defaultOperatorId: String(r.default_operator_id || ''),
      operatorIdType: opType === 2 ? 2 : opType === 3 ? 3 : 1,
      defaultLookbackDays: Math.min(31, Math.max(1, Number(r.default_lookback_days) || 14)),
      autoPullOnWebhook: Number(r.auto_pull_on_webhook) !== 0,
      autoAnalyzeOnSync: Number(r.auto_analyze_on_sync) !== 0,
      updatedBy: String(r.updated_by || 'system'),
      updatedAt: String(r.updated_at || nowTimestamp()),
    };
  }

  public upsertTencentMeetingConfig(
    input: Omit<TencentMeetingConfig, 'updatedBy' | 'updatedAt'>,
    updatedBy: string
  ): TencentMeetingConfig {
    const updatedAt = nowTimestamp();
    const lookback = Math.min(31, Math.max(1, Math.round(Number(input.defaultLookbackDays) || 14)));
    const opType: 1 | 2 | 3 = input.operatorIdType === 2 ? 2 : input.operatorIdType === 3 ? 3 : 1;
    const apiBaseUrl = (input.apiBaseUrl || 'https://api.meeting.qq.com').trim().replace(/\/+$/, '');
    this.db
      .prepare(
        `INSERT INTO tencent_meeting_configs (
           id, enabled, api_base_url, app_id, sdk_id, default_operator_id,
           operator_id_type, default_lookback_days, auto_pull_on_webhook,
           auto_analyze_on_sync, updated_by, updated_at
         ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           enabled = excluded.enabled,
           api_base_url = excluded.api_base_url,
           app_id = excluded.app_id,
           sdk_id = excluded.sdk_id,
           default_operator_id = excluded.default_operator_id,
           operator_id_type = excluded.operator_id_type,
           default_lookback_days = excluded.default_lookback_days,
           auto_pull_on_webhook = excluded.auto_pull_on_webhook,
           auto_analyze_on_sync = excluded.auto_analyze_on_sync,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      )
      .run(
        input.enabled ? 1 : 0,
        apiBaseUrl,
        input.appId.trim(),
        input.sdkId.trim(),
        input.defaultOperatorId.trim(),
        opType,
        lookback,
        input.autoPullOnWebhook ? 1 : 0,
        input.autoAnalyzeOnSync ? 1 : 0,
        updatedBy,
        updatedAt
      );
    return this.getTencentMeetingConfig();
  }

  // ---- Leader Personal Approval Agent Persistence ----
  public getPersonalApprovalProfile(userId: string): PersonalApprovalProfile | null {
    const r = this.db
      .prepare('SELECT * FROM personal_approval_profiles WHERE user_id = ?')
      .get(userId) as Record<string, unknown> | undefined;
    if (!r) return null;
    const mode = String(r.autonomy_mode || 'batch_confirm');
    const fallback = String(r.fallback_decision || 'must_review');
    return {
      userId: String(r.user_id),
      enabled: Number(r.enabled) !== 0,
      agentName: String(r.agent_name || '我的审批代理'),
      autonomyMode: mode === 'suggest_only' ? 'suggest_only' : 'batch_confirm',
      plainLanguagePreferences: String(r.plain_language_preferences || ''),
      fallbackDecision:
        fallback === 'suggest_approve' || fallback === 'suggest_reject' ? fallback : 'must_review',
      autoApproveMaxAmountWan: Number.isFinite(Number(r.auto_approve_max_amount_wan))
        ? Number(r.auto_approve_max_amount_wan)
        : 5,
      requireEvidenceForAcceptance: Number(r.require_evidence_for_acceptance) !== 0,
      defaultApproveNote: String(r.default_approve_note || '已按个人审批标准复核通过'),
      defaultRejectNote: String(r.default_reject_note || '暂不符合审批要求，请补充材料后重新提交'),
      updatedAt: String(r.updated_at || nowTimestamp()),
    };
  }

  public upsertPersonalApprovalProfile(profile: PersonalApprovalProfile): PersonalApprovalProfile {
    const updatedAt = profile.updatedAt || nowTimestamp();
    this.db
      .prepare(
        `INSERT INTO personal_approval_profiles (
           user_id, enabled, agent_name, autonomy_mode, plain_language_preferences,
           fallback_decision, auto_approve_max_amount_wan, require_evidence_for_acceptance,
           default_approve_note, default_reject_note, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           enabled = excluded.enabled,
           agent_name = excluded.agent_name,
           autonomy_mode = excluded.autonomy_mode,
           plain_language_preferences = excluded.plain_language_preferences,
           fallback_decision = excluded.fallback_decision,
           auto_approve_max_amount_wan = excluded.auto_approve_max_amount_wan,
           require_evidence_for_acceptance = excluded.require_evidence_for_acceptance,
           default_approve_note = excluded.default_approve_note,
           default_reject_note = excluded.default_reject_note,
           updated_at = excluded.updated_at`
      )
      .run(
        profile.userId,
        profile.enabled ? 1 : 0,
        profile.agentName,
        profile.autonomyMode,
        profile.plainLanguagePreferences,
        profile.fallbackDecision,
        profile.autoApproveMaxAmountWan,
        profile.requireEvidenceForAcceptance ? 1 : 0,
        profile.defaultApproveNote,
        profile.defaultRejectNote,
        updatedAt
      );
    return this.getPersonalApprovalProfile(profile.userId)!;
  }

  public getPersonalApprovalRules(userId: string): PersonalApprovalRule[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM personal_approval_rules
         WHERE user_id = ?
         ORDER BY priority ASC, created_at ASC, id ASC`
      )
      .all(userId) as Record<string, unknown>[];
    return rows.map((r) => this.mapPersonalApprovalRuleRow(r));
  }

  public getPersonalApprovalRuleById(id: string): PersonalApprovalRule | null {
    const r = this.db
      .prepare('SELECT * FROM personal_approval_rules WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return r ? this.mapPersonalApprovalRuleRow(r) : null;
  }

  private mapPersonalApprovalRuleRow(r: Record<string, unknown>): PersonalApprovalRule {
    let conditions: PersonalApprovalRuleConditions = {};
    try {
      const parsed = JSON.parse(String(r.conditions_json || '{}'));
      if (parsed && typeof parsed === 'object') {
        conditions = parsed as PersonalApprovalRuleConditions;
      }
    } catch {
      conditions = {};
    }
    const rawDecision = String(r.decision || 'must_review');
    const decision: PersonalApprovalDecision =
      rawDecision === 'suggest_approve' || rawDecision === 'suggest_reject'
        ? rawDecision
        : 'must_review';
    const rawOrigin = String(r.source_origin || 'manual');
    const sourceOrigin: PersonalApprovalRuleOrigin =
      rawOrigin === 'default_template' || rawOrigin === 'distilled' || rawOrigin === 'ai_compiled'
        ? rawOrigin
        : 'manual';
    return {
      id: String(r.id),
      userId: String(r.user_id),
      name: String(r.name || ''),
      description: String(r.description || ''),
      enabled: Number(r.enabled) !== 0,
      priority: Number(r.priority) || 50,
      decision,
      conditions,
      suggestedNote: String(r.suggested_note || ''),
      hitCount: Number(r.hit_count) || 0,
      lastHitAt: r.last_hit_at ? String(r.last_hit_at) : null,
      sourceOrigin,
      createdAt: String(r.created_at || nowTimestamp()),
      updatedAt: String(r.updated_at || nowTimestamp()),
    };
  }

  public upsertPersonalApprovalRule(rule: PersonalApprovalRule): PersonalApprovalRule {
    this.db
      .prepare(
        `INSERT INTO personal_approval_rules (
           id, user_id, name, description, enabled, priority, decision,
           conditions_json, suggested_note, hit_count, last_hit_at, source_origin,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           enabled = excluded.enabled,
           priority = excluded.priority,
           decision = excluded.decision,
           conditions_json = excluded.conditions_json,
           suggested_note = excluded.suggested_note,
           hit_count = excluded.hit_count,
           last_hit_at = excluded.last_hit_at,
           source_origin = excluded.source_origin,
           updated_at = excluded.updated_at`
      )
      .run(
        rule.id,
        rule.userId,
        rule.name,
        rule.description,
        rule.enabled ? 1 : 0,
        rule.priority,
        rule.decision,
        JSON.stringify(rule.conditions || {}),
        rule.suggestedNote,
        rule.hitCount,
        rule.lastHitAt,
        rule.sourceOrigin,
        rule.createdAt,
        rule.updatedAt
      );
    return this.getPersonalApprovalRuleById(rule.id)!;
  }

  public incrementPersonalApprovalRuleHit(ruleId: string, hitAt: string): void {
    this.db
      .prepare(
        `UPDATE personal_approval_rules
         SET hit_count = hit_count + 1, last_hit_at = ?
         WHERE id = ?`
      )
      .run(hitAt, ruleId);
  }

  public deletePersonalApprovalRule(id: string): boolean {
    const info = this.db.prepare('DELETE FROM personal_approval_rules WHERE id = ?').run(id);
    return Number(info.changes) > 0;
  }

  public savePersonalApprovalReviews(
    userId: string,
    reviews: Array<{
      targetKey: string;
      targetKind: string;
      targetId: string;
      decision: PersonalApprovalDecision;
      engineSource: 'rule' | 'llm_preference' | 'fallback';
      matchedRuleId: string | null;
      matchedRuleName: string | null;
      reason: string;
      suggestedNote: string;
      confidence: number;
      riskFlags: string[];
      extractedAmountWan: number | null;
      reviewedAt: string;
    }>
  ): void {
    const stmt = this.db.prepare(
      `INSERT INTO personal_approval_reviews (
         user_id, target_key, target_kind, target_id, decision, engine_source,
         matched_rule_id, matched_rule_name, reason, suggested_note, confidence,
         risk_flags_json, extracted_amount_wan, reviewed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, target_key) DO UPDATE SET
         target_kind = excluded.target_kind,
         target_id = excluded.target_id,
         decision = excluded.decision,
         engine_source = excluded.engine_source,
         matched_rule_id = excluded.matched_rule_id,
         matched_rule_name = excluded.matched_rule_name,
         reason = excluded.reason,
         suggested_note = excluded.suggested_note,
         confidence = excluded.confidence,
         risk_flags_json = excluded.risk_flags_json,
         extracted_amount_wan = excluded.extracted_amount_wan,
         reviewed_at = excluded.reviewed_at`
    );
    for (const rv of reviews) {
      stmt.run(
        userId,
        rv.targetKey,
        rv.targetKind,
        rv.targetId,
        rv.decision,
        rv.engineSource,
        rv.matchedRuleId,
        rv.matchedRuleName,
        rv.reason,
        rv.suggestedNote,
        rv.confidence,
        JSON.stringify(rv.riskFlags || []),
        rv.extractedAmountWan,
        rv.reviewedAt
      );
    }
  }

  public getPersonalApprovalReviews(userId: string): Map<
    string,
    {
      decision: PersonalApprovalDecision;
      engineSource: 'rule' | 'llm_preference' | 'fallback';
      matchedRuleId: string | null;
      matchedRuleName: string | null;
      reason: string;
      suggestedNote: string;
      confidence: number;
      riskFlags: string[];
      extractedAmountWan: number | null;
      reviewedAt: string;
    }
  > {
    const rows = this.db
      .prepare('SELECT * FROM personal_approval_reviews WHERE user_id = ?')
      .all(userId) as Record<string, unknown>[];
    const map = new Map<
      string,
      {
        decision: PersonalApprovalDecision;
        engineSource: 'rule' | 'llm_preference' | 'fallback';
        matchedRuleId: string | null;
        matchedRuleName: string | null;
        reason: string;
        suggestedNote: string;
        confidence: number;
        riskFlags: string[];
        extractedAmountWan: number | null;
        reviewedAt: string;
      }
    >();
    for (const r of rows) {
      const dec = String(r.decision || 'must_review');
      const src = String(r.engine_source || 'fallback');
      let riskFlags: string[] = [];
      try {
        const parsed = JSON.parse(String(r.risk_flags_json || '[]'));
        if (Array.isArray(parsed)) riskFlags = parsed.map((v) => String(v));
      } catch {
        riskFlags = [];
      }
      map.set(String(r.target_key), {
        decision:
          dec === 'suggest_approve' || dec === 'suggest_reject' ? dec : 'must_review',
        engineSource:
          src === 'rule' || src === 'llm_preference' ? src : 'fallback',
        matchedRuleId: r.matched_rule_id ? String(r.matched_rule_id) : null,
        matchedRuleName: r.matched_rule_name ? String(r.matched_rule_name) : null,
        reason: String(r.reason || ''),
        suggestedNote: String(r.suggested_note || ''),
        confidence: Number(r.confidence) || 0.85,
        riskFlags,
        extractedAmountWan:
          r.extracted_amount_wan !== null && r.extracted_amount_wan !== undefined
            ? Number(r.extracted_amount_wan)
            : null,
        reviewedAt: String(r.reviewed_at || ''),
      });
    }
    return map;
  }

  public getProjectMembers(projectId?: string): ProjectMember[] {
    const rows = projectId
      ? (this.db
          .prepare('SELECT * FROM project_members WHERE project_id = ? ORDER BY created_at ASC, id ASC')
          .all(projectId) as Record<string, unknown>[])
      : (this.db
          .prepare('SELECT * FROM project_members ORDER BY project_id ASC, created_at ASC')
          .all() as Record<string, unknown>[]);
    return rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      userId: String(r.user_id),
      projectRole: String(r.project_role) as ProjectMemberRole,
      grantedBy: String(r.granted_by),
      createdAt: String(r.created_at),
    }));
  }

  public getProjectMembership(projectId: string, userId: string): ProjectMember | null {
    const r = this.db
      .prepare('SELECT * FROM project_members WHERE project_id = ? AND user_id = ? LIMIT 1')
      .get(projectId, userId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      userId: String(r.user_id),
      projectRole: String(r.project_role) as ProjectMemberRole,
      grantedBy: String(r.granted_by),
      createdAt: String(r.created_at),
    };
  }

  public getUserProjectMemberships(userId: string): ProjectMember[] {
    const rows = this.db
      .prepare('SELECT * FROM project_members WHERE user_id = ? ORDER BY created_at ASC')
      .all(userId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      userId: String(r.user_id),
      projectRole: String(r.project_role) as ProjectMemberRole,
      grantedBy: String(r.granted_by),
      createdAt: String(r.created_at),
    }));
  }

  public upsertProjectMember(member: ProjectMember) {
    this.db
      .prepare(
        `INSERT INTO project_members (id, project_id, user_id, project_role, granted_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, user_id) DO UPDATE SET
           project_role = excluded.project_role,
           granted_by = excluded.granted_by,
           created_at = excluded.created_at`
      )
      .run(
        member.id,
        member.projectId,
        member.userId,
        member.projectRole,
        member.grantedBy,
        member.createdAt
      );
  }

  public deleteProjectMember(projectId: string, userId: string): boolean {
    const info = this.db
      .prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?')
      .run(projectId, userId);
    return Number(info.changes || 0) > 0;
  }

  public getUsers(): User[] {
    return (this.db.prepare('SELECT * FROM users ORDER BY id').all() as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      name: String(r.name),
      email: String(r.email),
      title: String(r.title),
      departmentId: String(r.department_id),
      roleId: String(r.role_id),
      initials: String(r.initials),
      avatarColor: String(r.avatar_color),
      weeklyCapacityPoints: Number(r.weekly_capacity_points),
      availableHoursPerWeek: Number(r.available_hours_per_week),
      skills: parseJson(r.skills_json, []),
      responsibilities: parseJson(r.responsibilities_json, []),
      historicalOnTimeRate: Number(r.historical_on_time_rate),
      historicalCompletedCount: Number(r.historical_completed_count),
      active: Boolean(r.active),
    }));
  }

  public getUserWithPasswordByIdOrEmail(identifier: string): (User & {
    passwordHash: string;
    isDemoAccount: boolean;
    mustChangePassword: boolean;
  }) | null {
    const r = this.db
      .prepare('SELECT * FROM users WHERE id = ? OR lower(email) = lower(?) LIMIT 1')
      .get(identifier, identifier) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      name: String(r.name),
      email: String(r.email),
      passwordHash: String(r.password_hash ?? ''),
      isDemoAccount: Boolean(r.is_demo_account),
      mustChangePassword: Boolean(r.must_change_password),
      title: String(r.title),
      departmentId: String(r.department_id),
      roleId: String(r.role_id),
      initials: String(r.initials),
      avatarColor: String(r.avatar_color),
      weeklyCapacityPoints: Number(r.weekly_capacity_points),
      availableHoursPerWeek: Number(r.available_hours_per_week),
      skills: parseJson(r.skills_json, []),
      responsibilities: parseJson(r.responsibilities_json, []),
      historicalOnTimeRate: Number(r.historical_on_time_rate),
      historicalCompletedCount: Number(r.historical_completed_count),
      active: Boolean(r.active),
    };
  }

  public updateUserPasswordHash(
    userId: string,
    passwordHash: string,
    opts?: { clearDemoFlags?: boolean }
  ) {
    if (opts?.clearDemoFlags) {
      this.db
        .prepare(
          'UPDATE users SET password_hash = ?, is_demo_account = 0, must_change_password = 0 WHERE id = ?'
        )
        .run(passwordHash, userId);
    } else {
      this.db
        .prepare('UPDATE users SET password_hash = ? WHERE id = ?')
        .run(passwordHash, userId);
    }
  }

  public getAgents(): Agent[] {
    return (this.db.prepare('SELECT * FROM agents ORDER BY tier DESC, code ASC').all() as Record<string, unknown>[]).map(
      (r) => ({
        id: String(r.id),
        name: String(r.name),
        code: String(r.code),
        role: r.role as Agent['role'],
        tier: (r.tier as Agent['tier']) || 'specialist',
        departmentId: String(r.department_id),
        responsibility: String(r.responsibility),
        capabilities: parseJson(r.capabilities_json, []),
        status: r.status as Agent['status'],
        currentWorkItemId: r.current_work_item_id ? String(r.current_work_item_id) : null,
        totalExecutions: Number(r.total_executions),
        successCount: Number(r.success_count),
        lastExecutedAt: String(r.last_executed_at),
        requiresApprovalForHighRisk: Boolean(r.requires_approval_for_high_risk),
        allowedActions: parseJson(r.allowed_actions_json, []),
        inputBoundary: String(r.input_boundary || ''),
        outputBoundary: String(r.output_boundary || ''),
      })
    );
  }

  private buildDefaultDomainSyncPolicies(
    code: string,
    intervalMinutes: number,
    supportsWriteback: boolean
  ): ConnectorDomainSyncPolicies {
    const c = code.toLowerCase();
    const isIm = c.includes('dingtalk') || c.includes('feishu') || c.includes('wecom');
    const isOa = c.includes('weaver') || c.includes('oa');
    const safeInterval = Math.max(5, Math.min(1440, intervalMinutes || 15));
    return {
      organization: {
        enabled: isIm || isOa,
        direction: 'inbound',
        intervalMinutes: isIm ? 60 : 120,
      },
      messaging: {
        enabled: true,
        direction: supportsWriteback ? 'bidirectional' : 'inbound',
        intervalMinutes: safeInterval,
      },
      approvals: {
        enabled: isIm || isOa || c.includes('sap') || c.includes('yonyou') || c.includes('kingdee'),
        direction: supportsWriteback ? 'bidirectional' : 'inbound',
        intervalMinutes: Math.max(5, safeInterval),
      },
    };
  }

  public getSources(): Source[] {
    return (this.db.prepare('SELECT * FROM sources ORDER BY id').all() as Record<string, unknown>[]).map((r) => {
      const reqEnv = parseJson<string[]>(r.required_env_vars_json, []);
      const envReady = reqEnv.length > 0 && reqEnv.every((k) => Boolean(process.env[k]));
      const supportsWriteback = Boolean(r.supports_writeback);
      const syncInterval = Number(r.sync_interval_minutes);
      const defaultPolicies = this.buildDefaultDomainSyncPolicies(String(r.code || r.id), syncInterval, supportsWriteback);
      const parsedPolicies = parseJson<Partial<ConnectorDomainSyncPolicies>>(r.domain_sync_json, {});
      const domainSyncPolicies: ConnectorDomainSyncPolicies = {
        organization: { ...defaultPolicies.organization, ...(parsedPolicies.organization || {}) },
        messaging: { ...defaultPolicies.messaging, ...(parsedPolicies.messaging || {}) },
        approvals: { ...defaultPolicies.approvals, ...(parsedPolicies.approvals || {}) },
      };
      return {
        id: String(r.id),
        code: String(r.code),
        name: String(r.name) as Source['name'],
        vendor: String(r.vendor),
        protocol: r.protocol as Source['protocol'],
        connectionStatus: r.connection_status as Source['connectionStatus'],
        externalEnvReady: envReady,
        requiredEnvVars: reqEnv,
        integrationMode: String(r.integration_mode),
        endpoint: String(r.endpoint),
        lastSyncAt: String(r.last_sync_at),
        syncSuccessRate: Number(r.sync_success_rate),
        avgLatencyMs: Number(r.avg_latency_ms),
        syncedEventCount: Number(r.synced_event_count),
        failedEventCount: Number(r.failed_event_count),
        syncIntervalMinutes: syncInterval,
        supportsWriteback,
        isCustom: Boolean(r.is_custom),
        domainSyncPolicies,
        fieldMappings: parseJson(r.field_mappings_json, []),
        recentSyncLogs: parseJson(r.recent_sync_logs_json, []),
      };
    });
  }

  public deleteSource(sourceId: string): boolean {
    const info = this.db.prepare('DELETE FROM sources WHERE id = ?').run(sourceId);
    return Number(info.changes || 0) > 0;
  }

  public getProjects(): Project[] {
    return (this.db.prepare('SELECT * FROM projects ORDER BY id DESC').all() as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      code: String(r.code),
      name: String(r.name),
      objective: String(r.objective),
      ownerId: String(r.owner_id),
      departmentId: String(r.department_id),
      memberIds: parseJson(r.member_ids_json, []),
      startDate: String(r.start_date),
      endDate: String(r.end_date),
      status: r.status as Project['status'],
      priority: r.priority as Project['priority'],
      strategicGoalId: String(r.strategic_goal_id),
      riskSummary: String(r.risk_summary),
      deliverables: parseJson(r.deliverables_json, []),
      originDiscoveryId: r.origin_discovery_id ? String(r.origin_discovery_id) : undefined,
      dataOrigin: (r.data_origin === 'seed_demo' ? 'seed_demo' : 'runtime_real') as Project['dataOrigin'],
    }));
  }

  public getSignals(): Signal[] {
    return (this.db.prepare('SELECT * FROM signals ORDER BY received_at DESC, id DESC').all() as Record<string, unknown>[]).map(
      (r) => ({
        id: String(r.id),
        sourceId: String(r.source_id),
        sourceSystem: r.source_system as Signal['sourceSystem'],
        sourceExternalId: String(r.source_external_id),
        title: String(r.title),
        rawContent: String(r.raw_content),
        summary: String(r.summary),
        receivedAt: String(r.received_at),
        relatedUserIds: parseJson(r.related_user_ids_json, []),
        status: r.status as Signal['status'],
        aiRecognizedIntent: String(r.ai_recognized_intent),
        aiConfidence: Number(r.ai_confidence),
        aiReasoning: String(r.ai_reasoning),
        aiSuggestedAction: r.ai_suggested_action as Signal['aiSuggestedAction'],
        suggestedTargetWorkItemId: r.suggested_target_work_item_id ? String(r.suggested_target_work_item_id) : undefined,
        suggestedTargetProjectId: r.suggested_target_project_id ? String(r.suggested_target_project_id) : undefined,
        duplicateOfSignalId: r.duplicate_of_signal_id ? String(r.duplicate_of_signal_id) : undefined,
        sevenElementsDraft: parseJson(r.seven_elements_draft_json, undefined),
        extractedDrafts: parseJson(r.extracted_drafts_json, undefined),
        convertedWorkItemId: r.converted_work_item_id ? String(r.converted_work_item_id) : undefined,
        linkedWorkItemId: r.linked_work_item_id ? String(r.linked_work_item_id) : undefined,
        linkedProjectId: r.linked_project_id ? String(r.linked_project_id) : undefined,
        mergedIntoSignalId: r.merged_into_signal_id ? String(r.merged_into_signal_id) : undefined,
        assignedReviewerId: r.assigned_reviewer_id ? String(r.assigned_reviewer_id) : undefined,
        failureReason: r.failure_reason ? String(r.failure_reason) : undefined,
        processingHistory: parseJson(r.processing_history_json, []),
        dataOrigin: (r.data_origin === 'seed_demo' ? 'seed_demo' : 'runtime_real') as Signal['dataOrigin'],
      })
    );
  }

  public getWorkItems(): WorkItem[] {
    return (this.db.prepare('SELECT * FROM work_items ORDER BY last_updated_at DESC, id DESC').all() as Record<string, unknown>[]).map(
      (r) => ({
        id: String(r.id),
        title: String(r.title),
        description: String(r.description),
        sourceSystem: r.source_system as WorkItem['sourceSystem'],
        sourceExternalId: String(r.source_external_id),
        sourceSignalId: r.source_signal_id ? String(r.source_signal_id) : undefined,
        objective: String(r.objective),
        ownerId: String(r.owner_id),
        assigneeType: r.assignee_type as WorkItem['assigneeType'],
        assigneeId: String(r.assignee_id),
        departmentId: String(r.department_id),
        startDate: String(r.start_date),
        dueDate: String(r.due_date),
        completedAt: r.completed_at ? String(r.completed_at) : undefined,
        priority: r.priority as WorkItem['priority'],
        acceptanceCriteria: String(r.acceptance_criteria),
        projectId: r.project_id ? String(r.project_id) : null,
        status: r.status as WorkItem['status'],
        complexity: r.complexity as WorkItem['complexity'],
        effortPoints: Number(r.effort_points),
        businessValueCategory: r.business_value_category as WorkItem['businessValueCategory'],
        requiredSkills: parseJson(r.required_skills_json, []),
        subtasks: parseJson(r.subtasks_json, []),
        comments: parseJson(r.comments_json, []),
        attachments: parseJson(r.attachments_json, []),
        evidenceIds: parseJson(r.evidence_ids_json, []),
        acceptanceNote: r.acceptance_note ? String(r.acceptance_note) : undefined,
        acceptedBy: r.accepted_by ? String(r.accepted_by) : undefined,
        acceptedAt: r.accepted_at ? String(r.accepted_at) : undefined,
        lastUpdatedAt: String(r.last_updated_at),
        dataOrigin: (r.data_origin === 'seed_demo' ? 'seed_demo' : 'runtime_real') as WorkItem['dataOrigin'],
      })
    );
  }

  public getDependencies(): TaskDependency[] {
    return (this.db.prepare('SELECT * FROM task_dependencies').all() as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      fromWorkItemId: String(r.from_work_item_id),
      toWorkItemId: String(r.to_work_item_id),
      type: r.type as TaskDependency['type'],
      note: r.note ? String(r.note) : undefined,
    }));
  }

  public getExecutions(): Execution[] {
    return (this.db.prepare('SELECT * FROM executions ORDER BY started_at DESC, id DESC').all() as Record<string, unknown>[]).map(
      (r) => ({
        id: String(r.id),
        workItemId: String(r.work_item_id),
        agentId: String(r.agent_id),
        status: r.status as Execution['status'],
        planSummary: String(r.plan_summary),
        proposedSubtasks: parseJson(r.proposed_subtasks_json, []),
        planNodes: parseJson(r.plan_nodes_json, []),
        highRiskWarning: r.high_risk_warning ? String(r.high_risk_warning) : undefined,
        approvedBy: r.approved_by ? String(r.approved_by) : undefined,
        approvedAt: r.approved_at ? String(r.approved_at) : undefined,
        startedAt: String(r.started_at),
        completedAt: r.completed_at ? String(r.completed_at) : undefined,
        progressPercent: Number(r.progress_percent),
        currentStepTitle: String(r.current_step_title),
        steps: parseJson(r.steps_json, []),
        resultSummary: r.result_summary ? String(r.result_summary) : undefined,
        deliverableArtifacts: parseJson(r.deliverable_artifacts_json, []),
        retryCount: Number(r.retry_count),
        replanCount: Number(r.replan_count || 0),
        failureReason: r.failure_reason ? String(r.failure_reason) : undefined,
        runtimeState: parseJson(r.runtime_state_json, {}),
        lastHeartbeatAt: r.last_heartbeat_at ? String(r.last_heartbeat_at) : undefined,
        recoveredCount: Number(r.recovered_count || 0),
        humanInterventions: parseJson(r.human_interventions_json, []),
        dataOrigin: (r.data_origin === 'seed_demo' ? 'seed_demo' : 'runtime_real') as Execution['dataOrigin'],
      })
    );
  }

  public getStepInvocations(executionId?: string, limit = 100): ExecutionStepInvocation[] {
    const rows = executionId
      ? (this.db
          .prepare(
            'SELECT * FROM execution_step_invocations WHERE execution_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?'
          )
          .all(executionId, limit) as Record<string, unknown>[])
      : (this.db
          .prepare('SELECT * FROM execution_step_invocations ORDER BY started_at DESC, rowid DESC LIMIT ?')
          .all(limit) as Record<string, unknown>[]);
    return rows.map((r) => ({
      id: String(r.id),
      executionId: String(r.execution_id),
      stepId: String(r.step_id),
      attemptNo: Number(r.attempt_no || 1),
      toolName: String(r.tool_name),
      toolInput: parseJson(r.tool_input_json, {}),
      status: r.status as ExecutionStepInvocation['status'],
      startedAt: String(r.started_at),
      completedAt: String(r.completed_at),
      durationMs: Number(r.duration_ms || 0),
      output: r.output_json ? parseJson(r.output_json, undefined) : undefined,
      evidenceId: r.evidence_id ? String(r.evidence_id) : undefined,
      errorCode: r.error_code ? String(r.error_code) : undefined,
      errorMessage: r.error_message ? String(r.error_message) : undefined,
      actorId: String(r.actor_id),
      actorName: String(r.actor_name),
    }));
  }

  public insertStepInvocation(inv: ExecutionStepInvocation) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO execution_step_invocations
        (id, execution_id, step_id, attempt_no, tool_name, tool_input_json, status, started_at, completed_at,
         duration_ms, output_json, evidence_id, error_code, error_message, actor_id, actor_name)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        inv.id,
        inv.executionId,
        inv.stepId,
        inv.attemptNo,
        inv.toolName,
        JSON.stringify(inv.toolInput ?? {}),
        inv.status,
        inv.startedAt,
        inv.completedAt,
        inv.durationMs,
        inv.output ? JSON.stringify(inv.output) : null,
        inv.evidenceId ?? null,
        inv.errorCode ?? null,
        inv.errorMessage ?? null,
        inv.actorId,
        inv.actorName
      );
  }

  public getEvidence(): Evidence[] {
    return (
      this.db
        .prepare(
          `SELECT e.*, m.file_name, m.file_size, m.extracted_text, m.structured_json
           FROM evidence e
           LEFT JOIN evidence_meta m ON m.evidence_id = e.id
           ORDER BY e.created_at DESC, e.id DESC`
        )
        .all() as Record<string, unknown>[]
    ).map((r) => ({
      id: String(r.id),
      type: r.type as Evidence['type'],
      title: String(r.title),
      summary: String(r.summary),
      sourceSystem: r.source_system as Evidence['sourceSystem'],
      sourceExternalId: String(r.source_external_id),
      createdAt: String(r.created_at),
      createdBy: String(r.created_by),
      relatedWorkItemId: r.related_work_item_id ? String(r.related_work_item_id) : undefined,
      relatedProjectId: r.related_project_id ? String(r.related_project_id) : undefined,
      relatedDiscoveryId: r.related_discovery_id ? String(r.related_discovery_id) : undefined,
      dataOrigin: (r.data_origin === 'seed_demo' ? 'seed_demo' : 'runtime_real') as Evidence['dataOrigin'],
      fileName: r.file_name ? String(r.file_name) : undefined,
      fileSize: r.file_size !== null && r.file_size !== undefined ? Number(r.file_size) : undefined,
      extractedText: r.extracted_text ? String(r.extracted_text) : undefined,
      reviewReport: r.structured_json
        ? parseJson<DeliverableReviewReport | undefined>(r.structured_json, undefined)
        : undefined,
    }));
  }

  public getApprovals(): Approval[] {
    return (this.db.prepare('SELECT * FROM approvals ORDER BY created_at DESC, id DESC').all() as Record<string, unknown>[]).map(
      (r) => ({
        id: String(r.id),
        targetType: r.target_type as Approval['targetType'],
        targetId: String(r.target_id),
        title: String(r.title),
        requesterType: r.requester_type as Approval['requesterType'],
        requesterId: String(r.requester_id),
        approverId: String(r.approver_id),
        status: r.status as Approval['status'],
        createdAt: String(r.created_at),
        decidedAt: r.decided_at ? String(r.decided_at) : undefined,
        comment: r.comment ? String(r.comment) : undefined,
      })
    );
  }

  public getDiscoveries(): WorkDiscovery[] {
    return (this.db.prepare('SELECT * FROM discoveries ORDER BY created_at DESC, id DESC').all() as Record<string, unknown>[]).map(
      (r) => ({
        id: String(r.id),
        category: r.category as WorkDiscovery['category'],
        title: String(r.title),
        problemSummary: String(r.problem_summary),
        relatedSignalIds: parseJson(r.related_signal_ids_json, []),
        relatedWorkItemIds: parseJson(r.related_work_item_ids_json, []),
        relatedDependencyIds: parseJson(r.related_dependency_ids_json, []),
        sourceSystems: parseJson(r.source_systems_json, []),
        evidenceChain: parseJson(r.evidence_chain_json, []),
        factVerification: parseJson(r.fact_verification_json, undefined),
        evidenceSummary: String(r.evidence_summary),
        aiReasoning: String(r.ai_reasoning),
        suggestedActionType: r.suggested_action_type as WorkDiscovery['suggestedActionType'],
        suggestedActionLabel: String(r.suggested_action_label),
        suggestedProjectDraft: parseJson(r.suggested_project_draft_json, undefined),
        suggestedWorkItemDraft: parseJson(r.suggested_work_item_draft_json, undefined),
        impactScope: String(r.impact_scope),
        priority: r.priority as WorkDiscovery['priority'],
        confidence: Number(r.confidence),
        hasCounterEvidence: Boolean(r.has_counter_evidence),
        counterEvidenceDetail: r.counter_evidence_detail ? String(r.counter_evidence_detail) : undefined,
        status: r.status as WorkDiscovery['status'],
        createdAt: String(r.created_at),
        createdProjectId: r.created_project_id ? String(r.created_project_id) : undefined,
        createdWorkItemId: r.created_work_item_id ? String(r.created_work_item_id) : undefined,
        linkedWorkItemId: r.linked_work_item_id ? String(r.linked_work_item_id) : undefined,
        decisionNote: r.decision_note ? String(r.decision_note) : undefined,
        dataOrigin: (r.data_origin === 'seed_demo' ? 'seed_demo' : 'runtime_real') as WorkDiscovery['dataOrigin'],
      })
    );
  }

  public getRiskAlerts(): RiskAlert[] {
    return (this.db.prepare('SELECT * FROM risk_alerts ORDER BY detected_at DESC, id DESC').all() as Record<string, unknown>[]).map(
      (r) => ({
        id: String(r.id),
        workItemId: String(r.work_item_id),
        executionId: r.execution_id ? String(r.execution_id) : undefined,
        riskType: r.risk_type as RiskAlert['riskType'],
        severity: r.severity as RiskAlert['severity'],
        title: String(r.title),
        reason: String(r.reason),
        aiSuggestion: String(r.ai_suggestion),
        detectedAt: String(r.detected_at),
        status: r.status as RiskAlert['status'],
        actionsTaken: parseJson(r.actions_taken_json, []),
        dataOrigin: (r.data_origin === 'seed_demo' ? 'seed_demo' : 'runtime_real') as RiskAlert['dataOrigin'],
      })
    );
  }

  public getRiskNotifications(riskId?: string, limit = 100): RiskNotificationRecord[] {
    const rows = riskId
      ? (this.db
          .prepare(
            'SELECT * FROM risk_notifications WHERE risk_id = ? ORDER BY sent_at_ms DESC, id DESC LIMIT ?'
          )
          .all(riskId, limit) as Record<string, unknown>[])
      : (this.db
          .prepare('SELECT * FROM risk_notifications ORDER BY sent_at_ms DESC, id DESC LIMIT ?')
          .all(limit) as Record<string, unknown>[]);
    return rows.map((r) => ({
      id: String(r.id),
      riskId: String(r.risk_id),
      workItemId: String(r.work_item_id),
      actionType: r.action_type as RiskNotificationRecord['actionType'],
      recipientId: String(r.recipient_id),
      recipientName: String(r.recipient_name),
      connectorId: String(r.connector_id),
      connectorName: String(r.connector_name),
      sentAt: String(r.sent_at),
      sentAtMs: Number(r.sent_at_ms),
      deliveryStatus: r.delivery_status as RiskNotificationRecord['deliveryStatus'],
      externalReceiptId: r.external_receipt_id ? String(r.external_receipt_id) : undefined,
      failureReason: r.failure_reason ? String(r.failure_reason) : undefined,
      idempotencyKey: String(r.idempotency_key),
    }));
  }

  public findRecentRiskNotification(params: {
    riskId: string;
    actionType: string;
    recipientId: string;
    sinceMs: number;
  }): RiskNotificationRecord | null {
    const r = this.db
      .prepare(
        `SELECT * FROM risk_notifications
         WHERE risk_id = ? AND action_type = ? AND recipient_id = ? AND sent_at_ms >= ?
           AND delivery_status IN ('发送成功', '待配置连接器')
         ORDER BY sent_at_ms DESC LIMIT 1`
      )
      .get(params.riskId, params.actionType, params.recipientId, params.sinceMs) as
      | Record<string, unknown>
      | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      riskId: String(r.risk_id),
      workItemId: String(r.work_item_id),
      actionType: r.action_type as RiskNotificationRecord['actionType'],
      recipientId: String(r.recipient_id),
      recipientName: String(r.recipient_name),
      connectorId: String(r.connector_id),
      connectorName: String(r.connector_name),
      sentAt: String(r.sent_at),
      sentAtMs: Number(r.sent_at_ms),
      deliveryStatus: r.delivery_status as RiskNotificationRecord['deliveryStatus'],
      externalReceiptId: r.external_receipt_id ? String(r.external_receipt_id) : undefined,
      failureReason: r.failure_reason ? String(r.failure_reason) : undefined,
      idempotencyKey: String(r.idempotency_key),
    };
  }

  public insertRiskNotification(rec: RiskNotificationRecord) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO risk_notifications
        (id, risk_id, work_item_id, action_type, recipient_id, recipient_name, connector_id, connector_name,
         sent_at, sent_at_ms, delivery_status, external_receipt_id, failure_reason, idempotency_key)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        rec.id,
        rec.riskId,
        rec.workItemId,
        rec.actionType,
        rec.recipientId,
        rec.recipientName,
        rec.connectorId,
        rec.connectorName,
        rec.sentAt,
        rec.sentAtMs,
        rec.deliveryStatus,
        rec.externalReceiptId ?? null,
        rec.failureReason ?? null,
        rec.idempotencyKey
      );
  }

  public getMetricDefinitions(): MetricDefinition[] {
    return (this.db.prepare('SELECT * FROM metric_definitions').all() as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      scope: r.scope as MetricDefinition['scope'],
      category: r.category as MetricDefinition['category'],
      name: String(r.name),
      formula: String(r.formula),
      unit: String(r.unit),
      caveat: String(r.caveat),
    }));
  }

  public getAuditLogCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM audit_logs').get() as { cnt: number };
    return Number(row?.cnt || 0);
  }

  public getAuditLogs(limit = 150, category?: string): AuditEvent[] {
    const rows = category
      ? (this.db
          .prepare('SELECT * FROM audit_logs WHERE category = ? ORDER BY timestamp DESC, rowid DESC LIMIT ?')
          .all(category, limit) as Record<string, unknown>[])
      : (this.db
          .prepare('SELECT * FROM audit_logs ORDER BY timestamp DESC, rowid DESC LIMIT ?')
          .all(limit) as Record<string, unknown>[]);
    return rows.map((r) => ({
      id: String(r.id),
      timestamp: String(r.timestamp),
      actorType: r.actor_type as AuditEvent['actorType'],
      actorId: String(r.actor_id),
      actorName: String(r.actor_name),
      category: r.category as AuditEvent['category'],
      entityType: r.entity_type as AuditEvent['entityType'],
      entityId: String(r.entity_id),
      action: String(r.action),
      result: r.result as AuditEvent['result'],
      detail: String(r.detail),
      sourceRef: r.source_ref ? String(r.source_ref) : undefined,
      prevHash: r.prev_hash ? String(r.prev_hash) : undefined,
      entryHash: r.entry_hash ? String(r.entry_hash) : undefined,
    }));
  }

  public verifyAuditLogIntegrity(options?: { forceRecompute?: boolean }): AuditIntegrityStatus {
    const dataVersionRow = this.db.prepare('PRAGMA data_version').get() as { data_version?: number } | undefined;
    const schemaVersionRow = this.db.prepare('PRAGMA schema_version').get() as { schema_version?: number } | undefined;
    const triggerRows = this.db
      .prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'audit_logs' ORDER BY name`)
      .all() as { name: string; sql: string | null }[];
    const triggers = triggerRows.map((r) => String(r.name));
    const triggerSig = triggerRows.map((r) => `${r.name}:${r.sql || ''}`).join('|');

    const statRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt, COALESCE(MAX(rowid), 0) AS maxRowId FROM audit_logs`
      )
      .get() as { cnt: number; maxRowId: number };
    const tailRow = this.db
      .prepare('SELECT id, entry_hash FROM audit_logs ORDER BY rowid DESC LIMIT 1')
      .get() as { id?: string; entry_hash?: string | null } | undefined;
    const cacheKey = `${dataVersionRow?.data_version ?? 0}:${schemaVersionRow?.schema_version ?? 0}:${statRow.cnt}:${statRow.maxRowId}:${tailRow?.id || ''}:${tailRow?.entry_hash || ''}:${triggerSig}:${
      isProductionRuntime() ? 'prod' : 'dev'
    }`;

    if (!options?.forceRecompute && this.auditIntegrityCache && this.auditIntegrityCache.key === cacheKey) {
      return {
        ...this.auditIntegrityCache.value,
        triggers: [...this.auditIntegrityCache.value.triggers],
        brokenIds: [...this.auditIntegrityCache.value.brokenIds],
      };
    }

    const hasNoUpdate = triggers.includes('trg_audit_logs_prevent_update');
    const hasNoDelete = triggers.includes('trg_audit_logs_prevent_delete');

    const rows = this.db
      .prepare('SELECT * FROM audit_logs ORDER BY rowid ASC')
      .all() as Record<string, unknown>[];

    let expectedPrevHash = 'GENESIS';
    let chainedCount = 0;
    const brokenIds: string[] = [];

    for (const r of rows) {
      const entryHash = r.entry_hash ? String(r.entry_hash) : '';
      const prevHash = r.prev_hash ? String(r.prev_hash) : '';
      if (!entryHash) {
        // Pre-migration legacy row (immutable via triggers, created before hash-chain column existed)
        continue;
      }
      chainedCount += 1;
      const ev: AuditEvent = {
        id: String(r.id),
        timestamp: String(r.timestamp),
        actorType: r.actor_type as AuditEvent['actorType'],
        actorId: String(r.actor_id),
        actorName: String(r.actor_name),
        category: r.category as AuditEvent['category'],
        entityType: r.entity_type as AuditEvent['entityType'],
        entityId: String(r.entity_id),
        action: String(r.action),
        result: r.result as AuditEvent['result'],
        detail: String(r.detail),
        sourceRef: r.source_ref ? String(r.source_ref) : undefined,
      };
      const recomputed = computeAuditEntryHash(ev, prevHash);
      if (prevHash !== expectedPrevHash || recomputed !== entryHash) {
        brokenIds.push(ev.id);
      }
      expectedPrevHash = entryHash;
    }

    const result: AuditIntegrityStatus = {
      appendOnlyProtected: hasNoUpdate && hasNoDelete,
      triggers,
      totalCount: rows.length,
      chainedCount,
      chainValid: brokenIds.length === 0,
      brokenIds,
      demoResetAllowed: !isProductionRuntime(),
    };
    this.auditIntegrityCache = {
      key: cacheKey,
      value: {
        ...result,
        triggers: [...result.triggers],
        brokenIds: [...result.brokenIds],
      },
    };
    return result;
  }

  public getWorkflows(): WorkflowDefinition[] {
    return (this.db.prepare('SELECT * FROM workflows ORDER BY updated_at DESC').all() as Record<string, unknown>[]).map(
      (r) => ({
        id: String(r.id),
        name: String(r.name),
        description: String(r.description),
        status: r.status as WorkflowDefinition['status'],
        triggerType: r.trigger_type as WorkflowDefinition['triggerType'],
        sourceConnectorId: String(r.source_connector_id),
        targetConnectorId: String(r.target_connector_id),
        nodes: parseJson(r.nodes_json, []),
        edges: parseJson(r.edges_json, []),
        version: Number(r.version),
        updatedAt: String(r.updated_at),
        createdBy: String(r.created_by),
      })
    );
  }

  public getWorkflowRuns(limit = 50): WorkflowRun[] {
    return (
      this.db
        .prepare('SELECT * FROM workflow_runs ORDER BY started_at DESC, id DESC LIMIT ?')
        .all(limit) as Record<string, unknown>[]
    ).map((r) => ({
      id: String(r.id),
      workflowId: String(r.workflow_id),
      workflowName: String(r.workflow_name),
      status: r.status as WorkflowRun['status'],
      startedAt: String(r.started_at),
      completedAt: String(r.completed_at),
      durationMs: Number(r.duration_ms),
      idempotencyKey: String(r.idempotency_key),
      inputPayload: parseJson(r.input_payload_json, {}),
      outputPayload: parseJson(r.output_payload_json, undefined),
      nodeLogs: parseJson(r.node_logs_json, []),
      pendingNodeId: r.pending_node_id ? String(r.pending_node_id) : undefined,
      pendingApprovalId: r.pending_approval_id ? String(r.pending_approval_id) : undefined,
      compensationSummary: r.compensation_summary ? String(r.compensation_summary) : undefined,
      errorMessage: r.error_message ? String(r.error_message) : undefined,
    }));
  }

  public getWorkflowRunContext(runId: string): Record<string, unknown> | null {
    const r = this.db.prepare('SELECT context_json FROM workflow_runs WHERE id = ?').get(runId) as
      | { context_json?: string | null }
      | undefined;
    if (!r?.context_json) return null;
    return parseJson<Record<string, unknown> | null>(r.context_json, null);
  }

  private mapTransactionRow(r: Record<string, unknown>): TransactionRecord {
    return {
      id: String(r.id),
      idempotencyKey: String(r.idempotency_key),
      operation: String(r.operation),
      sourceSystem: String(r.source_system),
      targetSystem: String(r.target_system),
      entityType: String(r.entity_type),
      entityId: String(r.entity_id),
      status: r.status as TransactionRecord['status'],
      retryCount: Number(r.retry_count),
      maxRetries: Number(r.max_retries),
      externalDelivered:
        r.external_delivered === null || r.external_delivered === undefined
          ? null
          : Number(r.external_delivered) === 1,
      externalMode: r.external_mode ? String(r.external_mode) : undefined,
      externalReceiptId: r.external_receipt_id ? String(r.external_receipt_id) : undefined,
      compensationStatus: (r.compensation_status as TransactionRecord['compensationStatus']) || '未触发',
      compensationVerified: Number(r.compensation_verified || 0) === 1,
      compensationAction: r.compensation_action ? String(r.compensation_action) : undefined,
      compensationError: r.compensation_error ? String(r.compensation_error) : undefined,
      compensationEvidence: r.compensation_evidence ? String(r.compensation_evidence) : undefined,
      backoffMsTotal: Number(r.backoff_ms_total || 0),
      leaseExpiresAt: r.lease_expires_at ? String(r.lease_expires_at) : undefined,
      errorDetail: r.error_detail ? String(r.error_detail) : undefined,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  public getTransactions(limit = 50): TransactionRecord[] {
    return (
      this.db
        .prepare('SELECT * FROM transaction_journal ORDER BY created_at DESC, id DESC LIMIT ?')
        .all(limit) as Record<string, unknown>[]
    ).map((r) => this.mapTransactionRow(r));
  }

  public getTransactionById(id: string): TransactionRecord | null {
    const r = this.db.prepare('SELECT * FROM transaction_journal WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return r ? this.mapTransactionRow(r) : null;
  }

  public getTransactionByIdempotencyKey(key: string): TransactionRecord | null {
    const r = this.db
      .prepare('SELECT * FROM transaction_journal WHERE idempotency_key = ? ORDER BY updated_at DESC, id DESC LIMIT 1')
      .get(key) as Record<string, unknown> | undefined;
    return r ? this.mapTransactionRow(r) : null;
  }

  // ---- Writers ----

  public upsertAgent(a: Agent) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO agents
        (id, name, code, role, tier, department_id, responsibility, capabilities_json, status, current_work_item_id,
         total_executions, success_count, last_executed_at, requires_approval_for_high_risk, allowed_actions_json,
         input_boundary, output_boundary)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        a.id,
        a.name,
        a.code,
        a.role,
        a.tier || 'specialist',
        a.departmentId,
        a.responsibility,
        JSON.stringify(a.capabilities),
        a.status,
        a.currentWorkItemId,
        a.totalExecutions,
        a.successCount,
        a.lastExecutedAt,
        a.requiresApprovalForHighRisk ? 1 : 0,
        JSON.stringify(a.allowedActions),
        a.inputBoundary || '',
        a.outputBoundary || ''
      );
  }

  public upsertSource(s: Source) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO sources
        (id, code, name, vendor, protocol, connection_status, required_env_vars_json, integration_mode, endpoint,
         last_sync_at, sync_success_rate, avg_latency_ms, synced_event_count, failed_event_count, sync_interval_minutes,
         supports_writeback, field_mappings_json, recent_sync_logs_json, domain_sync_json, is_custom)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        s.id,
        s.code || s.id,
        s.name,
        s.vendor,
        s.protocol || 'REST API',
        s.connectionStatus,
        JSON.stringify(s.requiredEnvVars ?? []),
        s.integrationMode,
        s.endpoint,
        s.lastSyncAt,
        s.syncSuccessRate,
        s.avgLatencyMs ?? 120,
        s.syncedEventCount,
        s.failedEventCount,
        s.syncIntervalMinutes,
        s.supportsWriteback === false ? 0 : 1,
        JSON.stringify(s.fieldMappings),
        JSON.stringify(s.recentSyncLogs),
        JSON.stringify(s.domainSyncPolicies ?? {}),
        s.isCustom ? 1 : 0
      );
  }

  public upsertProject(p: Project) {
    this.db
      .prepare(
        `INSERT INTO projects
        (id, code, name, objective, owner_id, department_id, member_ids_json, start_date, end_date,
         status, priority, strategic_goal_id, risk_summary, deliverables_json, origin_discovery_id, data_origin)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          code = excluded.code,
          name = excluded.name,
          objective = excluded.objective,
          owner_id = excluded.owner_id,
          department_id = excluded.department_id,
          member_ids_json = excluded.member_ids_json,
          start_date = excluded.start_date,
          end_date = excluded.end_date,
          status = excluded.status,
          priority = excluded.priority,
          strategic_goal_id = excluded.strategic_goal_id,
          risk_summary = excluded.risk_summary,
          deliverables_json = excluded.deliverables_json,
          origin_discovery_id = excluded.origin_discovery_id,
          data_origin = excluded.data_origin`
      )
      .run(
        p.id,
        p.code,
        p.name,
        p.objective,
        p.ownerId,
        p.departmentId,
        JSON.stringify(p.memberIds),
        p.startDate,
        p.endDate,
        p.status,
        p.priority,
        p.strategicGoalId,
        p.riskSummary,
        JSON.stringify(p.deliverables),
        p.originDiscoveryId ?? null,
        p.dataOrigin === 'seed_demo' ? 'seed_demo' : 'runtime_real'
      );
  }

  public upsertSignal(s: Signal) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO signals
        (id, source_id, source_system, source_external_id, title, raw_content, summary, received_at, related_user_ids_json,
         status, ai_recognized_intent, ai_confidence, ai_reasoning, ai_suggested_action, suggested_target_work_item_id,
         suggested_target_project_id, duplicate_of_signal_id, seven_elements_draft_json, extracted_drafts_json,
         converted_work_item_id, linked_work_item_id, linked_project_id, merged_into_signal_id, assigned_reviewer_id,
         failure_reason, processing_history_json, data_origin)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        s.id,
        s.sourceId,
        s.sourceSystem,
        s.sourceExternalId,
        s.title,
        s.rawContent,
        s.summary,
        s.receivedAt,
        JSON.stringify(s.relatedUserIds),
        s.status,
        s.aiRecognizedIntent,
        s.aiConfidence,
        s.aiReasoning,
        s.aiSuggestedAction,
        s.suggestedTargetWorkItemId ?? null,
        s.suggestedTargetProjectId ?? null,
        s.duplicateOfSignalId ?? null,
        s.sevenElementsDraft ? JSON.stringify(s.sevenElementsDraft) : null,
        s.extractedDrafts ? JSON.stringify(s.extractedDrafts) : null,
        s.convertedWorkItemId ?? null,
        s.linkedWorkItemId ?? null,
        s.linkedProjectId ?? null,
        s.mergedIntoSignalId ?? null,
        s.assignedReviewerId ?? null,
        s.failureReason ?? null,
        JSON.stringify(s.processingHistory),
        s.dataOrigin === 'seed_demo' ? 'seed_demo' : 'runtime_real'
      );
  }

  public upsertWorkItem(w: WorkItem) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO work_items
        (id, title, description, source_system, source_external_id, source_signal_id, objective, owner_id,
         assignee_type, assignee_id, department_id, start_date, due_date, completed_at, priority,
         acceptance_criteria, project_id, status, complexity, effort_points, business_value_category,
         required_skills_json, subtasks_json, comments_json, attachments_json, evidence_ids_json,
         acceptance_note, accepted_by, accepted_at, last_updated_at, data_origin)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        w.id,
        w.title,
        w.description,
        w.sourceSystem,
        w.sourceExternalId,
        w.sourceSignalId ?? null,
        w.objective,
        w.ownerId,
        w.assigneeType,
        w.assigneeId,
        w.departmentId,
        w.startDate,
        w.dueDate,
        w.completedAt ?? null,
        w.priority,
        w.acceptanceCriteria,
        w.projectId ?? null,
        w.status,
        w.complexity,
        w.effortPoints,
        w.businessValueCategory,
        JSON.stringify(w.requiredSkills ?? []),
        JSON.stringify(w.subtasks),
        JSON.stringify(w.comments),
        JSON.stringify(w.attachments),
        JSON.stringify(w.evidenceIds),
        w.acceptanceNote ?? null,
        w.acceptedBy ?? null,
        w.acceptedAt ?? null,
        w.lastUpdatedAt,
        w.dataOrigin === 'seed_demo' ? 'seed_demo' : 'runtime_real'
      );
  }

  public deleteWorkItem(id: string) {
    this.db.prepare('DELETE FROM work_items WHERE id = ?').run(id);
    this.db.prepare('DELETE FROM task_dependencies WHERE from_work_item_id = ? OR to_work_item_id = ?').run(id, id);
    this.db.prepare('DELETE FROM risk_alerts WHERE work_item_id = ?').run(id);
  }

  public upsertDependency(dep: TaskDependency) {
    this.db
      .prepare('INSERT OR REPLACE INTO task_dependencies (id, from_work_item_id, to_work_item_id, type, note) VALUES (?, ?, ?, ?, ?)')
      .run(dep.id, dep.fromWorkItemId, dep.toWorkItemId, dep.type, dep.note ?? null);
  }

  public deleteDependency(id: string) {
    this.db.prepare('DELETE FROM task_dependencies WHERE id = ?').run(id);
  }

  public upsertExecution(ex: Execution) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO executions
        (id, work_item_id, agent_id, status, plan_summary, proposed_subtasks_json, plan_nodes_json,
         high_risk_warning, approved_by, approved_at, started_at, completed_at, progress_percent,
         current_step_title, steps_json, result_summary, deliverable_artifacts_json, retry_count,
         replan_count, failure_reason, runtime_state_json, last_heartbeat_at, recovered_count, human_interventions_json, data_origin)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ex.id,
        ex.workItemId,
        ex.agentId,
        ex.status,
        ex.planSummary,
        JSON.stringify(ex.proposedSubtasks),
        JSON.stringify(ex.planNodes ?? []),
        ex.highRiskWarning ?? null,
        ex.approvedBy ?? null,
        ex.approvedAt ?? null,
        ex.startedAt,
        ex.completedAt ?? null,
        ex.progressPercent,
        ex.currentStepTitle,
        JSON.stringify(ex.steps),
        ex.resultSummary ?? null,
        JSON.stringify(ex.deliverableArtifacts ?? []),
        ex.retryCount,
        ex.replanCount ?? 0,
        ex.failureReason ?? null,
        JSON.stringify(ex.runtimeState ?? {}),
        ex.lastHeartbeatAt ?? null,
        ex.recoveredCount ?? 0,
        JSON.stringify(ex.humanInterventions),
        ex.dataOrigin === 'seed_demo' ? 'seed_demo' : 'runtime_real'
      );
  }

  public upsertEvidence(ev: Evidence) {
    this.db
      .prepare(
        `INSERT INTO evidence
        (id, type, title, summary, source_system, source_external_id, created_at, created_by,
         related_work_item_id, related_project_id, related_discovery_id, data_origin)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          type = excluded.type,
          title = excluded.title,
          summary = excluded.summary,
          source_system = excluded.source_system,
          source_external_id = excluded.source_external_id,
          created_at = excluded.created_at,
          created_by = excluded.created_by,
          related_work_item_id = excluded.related_work_item_id,
          related_project_id = excluded.related_project_id,
          related_discovery_id = excluded.related_discovery_id,
          data_origin = excluded.data_origin`
      )
      .run(
        ev.id,
        ev.type,
        ev.title,
        ev.summary,
        ev.sourceSystem,
        ev.sourceExternalId,
        ev.createdAt,
        ev.createdBy,
        ev.relatedWorkItemId ?? null,
        ev.relatedProjectId ?? null,
        ev.relatedDiscoveryId ?? null,
        ev.dataOrigin === 'seed_demo' ? 'seed_demo' : 'runtime_real'
      );

    if (ev.fileName || ev.fileSize !== undefined || ev.extractedText || ev.reviewReport) {
      this.db
        .prepare(
          `INSERT INTO evidence_meta (evidence_id, file_name, file_size, extracted_text, structured_json)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(evidence_id) DO UPDATE SET
             file_name = excluded.file_name,
             file_size = excluded.file_size,
             extracted_text = excluded.extracted_text,
             structured_json = excluded.structured_json`
        )
        .run(
          ev.id,
          ev.fileName ?? null,
          ev.fileSize ?? null,
          ev.extractedText ?? null,
          ev.reviewReport ? JSON.stringify(ev.reviewReport) : null
        );
    }
  }

  public upsertApproval(ap: Approval) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO approvals
        (id, target_type, target_id, title, requester_type, requester_id, approver_id, status, created_at, decided_at, comment)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ap.id,
        ap.targetType,
        ap.targetId,
        ap.title,
        ap.requesterType,
        ap.requesterId,
        ap.approverId,
        ap.status,
        ap.createdAt,
        ap.decidedAt ?? null,
        ap.comment ?? null
      );
  }

  public upsertDiscovery(d: WorkDiscovery) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO discoveries
        (id, category, title, problem_summary, related_signal_ids_json, related_work_item_ids_json,
         related_dependency_ids_json, source_systems_json, evidence_chain_json, fact_verification_json,
         evidence_summary, ai_reasoning, suggested_action_type, suggested_action_label,
         suggested_project_draft_json, suggested_work_item_draft_json, impact_scope, priority,
         confidence, has_counter_evidence, counter_evidence_detail, status, created_at,
         created_project_id, created_work_item_id, linked_work_item_id, decision_note, data_origin)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        d.id,
        d.category,
        d.title,
        d.problemSummary,
        JSON.stringify(d.relatedSignalIds),
        JSON.stringify(d.relatedWorkItemIds),
        JSON.stringify(d.relatedDependencyIds || []),
        JSON.stringify(d.sourceSystems || []),
        JSON.stringify(d.evidenceChain || []),
        d.factVerification ? JSON.stringify(d.factVerification) : null,
        d.evidenceSummary,
        d.aiReasoning,
        d.suggestedActionType,
        d.suggestedActionLabel,
        d.suggestedProjectDraft ? JSON.stringify(d.suggestedProjectDraft) : null,
        d.suggestedWorkItemDraft ? JSON.stringify(d.suggestedWorkItemDraft) : null,
        d.impactScope,
        d.priority,
        d.confidence,
        d.hasCounterEvidence ? 1 : 0,
        d.counterEvidenceDetail ?? null,
        d.status,
        d.createdAt,
        d.createdProjectId ?? null,
        d.createdWorkItemId ?? null,
        d.linkedWorkItemId ?? null,
        d.decisionNote ?? null,
        d.dataOrigin === 'seed_demo' ? 'seed_demo' : 'runtime_real'
      );
  }

  public upsertRiskAlert(r: RiskAlert) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO risk_alerts
        (id, work_item_id, execution_id, risk_type, severity, title, reason, ai_suggestion, detected_at, status, actions_taken_json, data_origin)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        r.id,
        r.workItemId,
        r.executionId ?? null,
        r.riskType,
        r.severity,
        r.title,
        r.reason,
        r.aiSuggestion,
        r.detectedAt,
        r.status,
        JSON.stringify(r.actionsTaken),
        r.dataOrigin === 'seed_demo' ? 'seed_demo' : 'runtime_real'
      );
  }

  public insertAuditLog(ev: AuditEvent, options?: { skipIfExists?: boolean }): AuditEvent {
    const id = String(ev.id || '').trim();
    const timestamp = String(ev.timestamp || '').trim();
    const actorId = String(ev.actorId || '').trim();
    const actorName = String(ev.actorName || '').trim();
    const entityId = String(ev.entityId || '').trim();
    const action = String(ev.action || '').trim();
    const detail = String(ev.detail || '').trim();
    const result: '成功' | '拒绝' | '失败' =
      ev.result === '拒绝' || ev.result === '失败' ? ev.result : '成功';
    const category = ev.category || '任务编辑';

    if (!id || !timestamp || !actorId || !actorName || !ev.entityType || !entityId || !action || !detail) {
      throw new Error('AUDIT_RECORD_INCOMPLETE: 审计日志缺少必要字段（操作者、时间、对象、动作、结果或详情）');
    }

    if (options?.skipIfExists) {
      const existing = this.db.prepare('SELECT id FROM audit_logs WHERE id = ?').get(id) as
        | { id: string }
        | undefined;
      if (existing) {
        return ev;
      }
    }

    const lastChained = this.db
      .prepare('SELECT entry_hash FROM audit_logs WHERE entry_hash IS NOT NULL ORDER BY rowid DESC LIMIT 1')
      .get() as { entry_hash: string } | undefined;
    const prevHash = lastChained?.entry_hash || 'GENESIS';

    const normalized: AuditEvent = {
      ...ev,
      id,
      timestamp,
      actorId,
      actorName,
      category,
      entityId,
      action,
      result,
      detail,
      prevHash,
    };
    const entryHash = computeAuditEntryHash(normalized, prevHash);
    normalized.entryHash = entryHash;

    this.db
      .prepare(
        `INSERT INTO audit_logs
        (id, timestamp, actor_type, actor_id, actor_name, category, entity_type, entity_id, action, result, detail, source_ref, prev_hash, entry_hash)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        normalized.id,
        normalized.timestamp,
        normalized.actorType,
        normalized.actorId,
        normalized.actorName,
        category,
        normalized.entityType,
        normalized.entityId,
        normalized.action,
        result,
        normalized.detail,
        normalized.sourceRef ?? null,
        prevHash,
        entryHash
      );

    this.auditIntegrityCache = null;
    return normalized;
  }

  public upsertWorkflow(wf: WorkflowDefinition) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO workflows
        (id, name, description, status, trigger_type, source_connector_id, target_connector_id, nodes_json, edges_json, version, updated_at, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        wf.id,
        wf.name,
        wf.description,
        wf.status,
        wf.triggerType,
        wf.sourceConnectorId,
        wf.targetConnectorId,
        JSON.stringify(wf.nodes),
        JSON.stringify(wf.edges || []),
        wf.version,
        wf.updatedAt,
        wf.createdBy
      );
  }

  public insertWorkflowRun(run: WorkflowRun, context?: Record<string, unknown>) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO workflow_runs
        (id, workflow_id, workflow_name, status, started_at, completed_at, duration_ms, idempotency_key,
         input_payload_json, output_payload_json, node_logs_json, pending_node_id, pending_approval_id,
         context_json, compensation_summary, error_message)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        run.id,
        run.workflowId,
        run.workflowName,
        run.status,
        run.startedAt,
        run.completedAt,
        run.durationMs,
        run.idempotencyKey,
        JSON.stringify(run.inputPayload),
        run.outputPayload ? JSON.stringify(run.outputPayload) : null,
        JSON.stringify(run.nodeLogs),
        run.pendingNodeId ?? null,
        run.pendingApprovalId ?? null,
        context ? JSON.stringify(context) : null,
        run.compensationSummary ?? null,
        run.errorMessage ?? null
      );
  }

  public upsertTransaction(tx: TransactionRecord) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO transaction_journal
        (id, idempotency_key, operation, source_system, target_system, entity_type, entity_id,
         status, retry_count, max_retries, external_delivered, external_mode, external_receipt_id,
         compensation_status, compensation_verified, compensation_action, compensation_error,
         compensation_evidence, backoff_ms_total, lease_expires_at, error_detail, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        tx.id,
        tx.idempotencyKey,
        tx.operation,
        tx.sourceSystem,
        tx.targetSystem,
        tx.entityType,
        tx.entityId,
        tx.status,
        tx.retryCount,
        tx.maxRetries,
        tx.externalDelivered === null || tx.externalDelivered === undefined
          ? null
          : tx.externalDelivered
            ? 1
            : 0,
        tx.externalMode ?? null,
        tx.externalReceiptId ?? null,
        tx.compensationStatus ?? '未触发',
        tx.compensationVerified ? 1 : 0,
        tx.compensationAction ?? null,
        tx.compensationError ?? null,
        tx.compensationEvidence ?? null,
        tx.backoffMsTotal ?? 0,
        tx.leaseExpiresAt ?? null,
        tx.errorDetail ?? null,
        tx.createdAt,
        tx.updatedAt
      );
  }

  public getIdempotencyRecord(key: string): { responseJson: string } | null {
    const r = this.db
      .prepare("SELECT response_json FROM idempotency_keys WHERE key = ? AND status = 'COMPLETED'")
      .get(key) as { response_json: string } | undefined;
    return r ? { responseJson: r.response_json } : null;
  }

  public getIdempotencyKeyEntry(key: string): {
    key: string;
    operation: string;
    responseJson: string;
    createdAt: string;
    status: 'IN_PROGRESS' | 'COMPLETED' | 'PENDING_CONFIG' | 'FAILED' | 'COMPENSATED' | 'COMPENSATION_FAILED';
    txId?: string;
    lockedAt?: string;
    leaseExpiresAt?: string;
    updatedAt?: string;
  } | null {
    const r = this.db.prepare('SELECT * FROM idempotency_keys WHERE key = ?').get(key) as
      | Record<string, unknown>
      | undefined;
    if (!r) return null;
    return {
      key: String(r.key),
      operation: String(r.operation),
      responseJson: String(r.response_json),
      createdAt: String(r.created_at),
      status: (String(r.status || 'COMPLETED') as
        | 'IN_PROGRESS'
        | 'COMPLETED'
        | 'PENDING_CONFIG'
        | 'FAILED'
        | 'COMPENSATED'
        | 'COMPENSATION_FAILED'),
      txId: r.tx_id ? String(r.tx_id) : undefined,
      lockedAt: r.locked_at ? String(r.locked_at) : undefined,
      leaseExpiresAt: r.lease_expires_at ? String(r.lease_expires_at) : undefined,
      updatedAt: r.updated_at ? String(r.updated_at) : undefined,
    };
  }

  public getAllIdempotencyKeys(limit = 300) {
    const rows = this.db
      .prepare('SELECT * FROM idempotency_keys ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      key: String(r.key),
      operation: String(r.operation),
      responseJson: String(r.response_json),
      createdAt: String(r.created_at),
      status: String(r.status || 'COMPLETED') as
        | 'IN_PROGRESS'
        | 'COMPLETED'
        | 'PENDING_CONFIG'
        | 'FAILED'
        | 'COMPENSATED'
        | 'COMPENSATION_FAILED',
      txId: r.tx_id ? String(r.tx_id) : undefined,
      lockedAt: r.locked_at ? String(r.locked_at) : undefined,
      leaseExpiresAt: r.lease_expires_at ? String(r.lease_expires_at) : undefined,
      updatedAt: r.updated_at ? String(r.updated_at) : undefined,
    }));
  }

  public tryClaimIdempotencyKey(params: {
    key: string;
    operation: string;
    txId: string;
    nowIso: string;
    leaseExpiresAt: string;
  }): {
    claimed: boolean;
    existing: ReturnType<HAFlowDatabase['getIdempotencyKeyEntry']>;
  } {
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO idempotency_keys
        (key, operation, response_json, created_at, status, tx_id, locked_at, lease_expires_at, updated_at)
        VALUES (?, ?, '{}', ?, 'IN_PROGRESS', ?, ?, ?, ?)`
      )
      .run(
        params.key,
        params.operation,
        params.nowIso,
        params.txId,
        params.nowIso,
        params.leaseExpiresAt,
        params.nowIso
      );
    if (Number(res.changes) === 1) {
      return { claimed: true, existing: null };
    }
    return { claimed: false, existing: this.getIdempotencyKeyEntry(params.key) };
  }

  public tryTakeoverIdempotencyKey(params: {
    key: string;
    operation: string;
    txId: string;
    nowIso: string;
    leaseExpiresAt: string;
  }): boolean {
    const res = this.db
      .prepare(
        `UPDATE idempotency_keys
         SET operation = ?, response_json = '{}', status = 'IN_PROGRESS', tx_id = ?,
             locked_at = ?, lease_expires_at = ?, updated_at = ?
         WHERE key = ?
           AND (
             (status = 'IN_PROGRESS' AND (lease_expires_at IS NULL OR lease_expires_at <= ?))
             OR status IN ('FAILED', 'COMPENSATED', 'COMPENSATION_FAILED', 'PENDING_CONFIG')
           )`
      )
      .run(
        params.operation,
        params.txId,
        params.nowIso,
        params.leaseExpiresAt,
        params.nowIso,
        params.key,
        params.nowIso
      );
    return Number(res.changes) === 1;
  }

  public extendIdempotencyLease(params: {
    key: string;
    txId: string;
    nowIso: string;
    leaseExpiresAt: string;
  }): boolean {
    const res = this.db
      .prepare(
        `UPDATE idempotency_keys
         SET lease_expires_at = ?, updated_at = ?
         WHERE key = ? AND tx_id = ? AND status = 'IN_PROGRESS'`
      )
      .run(params.leaseExpiresAt, params.nowIso, params.key, params.txId);
    return Number(res.changes) === 1;
  }

  public finalizeIdempotencyKey(params: {
    key: string;
    txId: string;
    status: 'COMPLETED' | 'PENDING_CONFIG' | 'FAILED' | 'COMPENSATED' | 'COMPENSATION_FAILED';
    response?: unknown;
    nowIso: string;
  }) {
    const serialized = params.response === undefined ? '{}' : JSON.stringify(params.response);
    this.db
      .prepare(
        `UPDATE idempotency_keys
         SET status = ?, response_json = ?, lease_expires_at = NULL, updated_at = ?
         WHERE key = ? AND tx_id = ?`
      )
      .run(params.status, serialized, params.nowIso, params.key, params.txId);
  }

  public releaseStaleIdempotencyKey(key: string, nowIso: string): boolean {
    const res = this.db
      .prepare(
        `UPDATE idempotency_keys
         SET status = 'FAILED', lease_expires_at = NULL, updated_at = ?
         WHERE key = ? AND status = 'IN_PROGRESS' AND (lease_expires_at IS NULL OR lease_expires_at <= ?)`
      )
      .run(nowIso, key, nowIso);
    return Number(res.changes) === 1;
  }

  public saveIdempotencyRecord(key: string, operation: string, response: unknown) {
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO idempotency_keys
        (key, operation, response_json, created_at, status, lease_expires_at, updated_at)
        VALUES (?, ?, ?, ?, 'COMPLETED', NULL, ?)`
      )
      .run(key, operation, JSON.stringify(response), nowIso, nowIso);
  }

  // ---- SQLite Persistence Diagnostics, Online Hot Backup (VACUUM INTO) & Verified Restore ----

  public getAppliedMigrations(): string[] {
    const rows = this.db
      .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
      .all() as { version: string }[];
    return rows.map((r) => r.version);
  }

  public getPersistenceDiagnostics(options?: { runIntegrityCheck?: boolean }): DatabasePersistenceDiagnostics {
    const checkedAt = nowTimestamp();
    if (this.closed) {
      return {
        ok: false,
        persistenceMode: this.dbPath === ':memory:' ? 'memory' : 'sqlite_file',
        dbFileName: this.dbPath === ':memory:' ? ':memory:' : path.basename(this.dbPath),
        journalMode: 'closed',
        foreignKeys: false,
        synchronousMode: 0,
        busyTimeoutMs: 0,
        appliedMigrationsCount: 0,
        latestMigration: null,
        appliedMigrations: [],
        dbSizeBytes: 0,
        walSizeBytes: 0,
        integrityOk: false,
        checkedAt,
        error: '数据库连接已关闭',
      };
    }

    try {
      this.db.prepare('SELECT 1 AS alive').get();
      const jm = this.db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined;
      const fk = this.db.prepare('PRAGMA foreign_keys').get() as { foreign_keys?: number } | undefined;
      const sync = this.db.prepare('PRAGMA synchronous').get() as { synchronous?: number } | undefined;
      const bt = this.db.prepare('PRAGMA busy_timeout').get() as { timeout?: number } | undefined;
      const appliedMigrations = this.getAppliedMigrations();

      let integrityOk: boolean | null = null;
      if (options?.runIntegrityCheck) {
        const qc = this.db.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined;
        integrityOk = qc?.quick_check === 'ok';
      }

      let dbSizeBytes = 0;
      let walSizeBytes = 0;
      if (this.dbPath !== ':memory:') {
        if (fs.existsSync(this.dbPath)) {
          dbSizeBytes = fs.statSync(this.dbPath).size;
        }
        const walPath = `${this.dbPath}-wal`;
        if (fs.existsSync(walPath)) {
          walSizeBytes = fs.statSync(walPath).size;
        }
      }

      return {
        ok: integrityOk !== false,
        persistenceMode: this.dbPath === ':memory:' ? 'memory' : 'sqlite_file',
        dbFileName: this.dbPath === ':memory:' ? ':memory:' : path.basename(this.dbPath),
        journalMode: String(jm?.journal_mode || 'unknown'),
        foreignKeys: Number(fk?.foreign_keys ?? 0) === 1,
        synchronousMode: Number(sync?.synchronous ?? 0),
        busyTimeoutMs: Number(bt?.timeout ?? 0),
        appliedMigrationsCount: appliedMigrations.length,
        latestMigration: appliedMigrations.length > 0 ? appliedMigrations[appliedMigrations.length - 1] : null,
        appliedMigrations,
        dbSizeBytes,
        walSizeBytes,
        integrityOk,
        checkedAt,
      };
    } catch (err) {
      return {
        ok: false,
        persistenceMode: this.dbPath === ':memory:' ? 'memory' : 'sqlite_file',
        dbFileName: this.dbPath === ':memory:' ? ':memory:' : path.basename(this.dbPath),
        journalMode: 'error',
        foreignKeys: false,
        synchronousMode: 0,
        busyTimeoutMs: 0,
        appliedMigrationsCount: 0,
        latestMigration: null,
        appliedMigrations: [],
        dbSizeBytes: 0,
        walSizeBytes: 0,
        integrityOk: false,
        checkedAt,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public createBackup(options?: {
    label?: string;
    backupDir?: string;
    retentionCount?: number;
  }): DatabaseBackupMetadata {
    if (this.closed) {
      throw new Error('数据库已关闭，无法执行热备份');
    }

    const baseDir = resolveBackupDir(this.dbPath, options?.backupDir);
    fs.mkdirSync(baseDir, { recursive: true });

    const safeLabel = (options?.label || 'manual')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 32) || 'manual';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const rand = crypto.randomBytes(3).toString('hex');
    const backupId = `bkp-${stamp}-${safeLabel}-${rand}`;
    const fileName = `${backupId}.sqlite`;
    const targetPath = confineBackupPath(baseDir, fileName);

    // SQLite VACUUM INTO creates an atomic, transactionally consistent standalone snapshot
    // safe during concurrent WAL writes without requiring external CLI binaries.
    const escapedTargetPath = targetPath.replace(/'/g, "''");
    if (/[\r\n\0]/.test(escapedTargetPath)) {
      throw new Error('备份目标路径包含非法控制字符');
    }
    this.db.exec(`VACUUM INTO '${escapedTargetPath}'`);

    const stat = fs.statSync(targetPath);
    const sha256 = sha256File(targetPath);
    const inspected = inspectSqliteFile(targetPath);
    if (!inspected.integrityOk || !inspected.requiredTablesPresent) {
      fs.rmSync(targetPath, { force: true });
      throw new Error('备份文件完整性校验失败，已自动清理受损快照');
    }

    const metadata: DatabaseBackupMetadata = {
      backupId,
      fileName,
      filePath: targetPath,
      createdAt: nowTimestamp(),
      label: safeLabel,
      sizeBytes: stat.size,
      sha256,
      appliedMigrationsCount: inspected.appliedMigrationsCount,
      latestMigration: inspected.latestMigration,
      auditLogCount: inspected.auditLogCount,
      workItemCount: inspected.workItemCount,
      integrityOk: true,
    };

    const metaPath = `${targetPath}.meta.json`;
    fs.writeFileSync(metaPath, JSON.stringify(metadata, null, 2), 'utf8');

    // Prune older snapshots beyond retention count (never prune pre-restore safety snapshots)
    const retention = resolveBackupRetentionCount(options?.retentionCount);
    const allBackups = this.listBackups(baseDir).filter((b) => !b.fileName.startsWith('pre-restore-'));
    if (allBackups.length > retention) {
      const toRemove = allBackups.slice(retention);
      for (const old of toRemove) {
        fs.rmSync(old.filePath, { force: true });
        fs.rmSync(`${old.filePath}.meta.json`, { force: true });
      }
    }

    return metadata;
  }

  public listBackups(backupDir?: string): DatabaseBackupMetadata[] {
    const baseDir = resolveBackupDir(this.dbPath, backupDir);
    if (!fs.existsSync(baseDir)) return [];

    const entries = fs
      .readdirSync(baseDir)
      .filter((f) => BACKUP_FILE_REGEX.test(f));

    const results: DatabaseBackupMetadata[] = [];
    for (const fileName of entries) {
      const filePath = confineBackupPath(baseDir, fileName);
      const metaPath = `${filePath}.meta.json`;
      if (fs.existsSync(metaPath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as DatabaseBackupMetadata;
          results.push({ ...parsed, fileName, filePath });
          continue;
        } catch {
          // Fall through to stat-based inspection
        }
      }
      const stat = fs.statSync(filePath);
      results.push({
        backupId: fileName.replace(/\.sqlite$/, ''),
        fileName,
        filePath,
        createdAt: stat.mtime.toISOString(),
        label: 'snapshot',
        sizeBytes: stat.size,
        sha256: sha256File(filePath),
        appliedMigrationsCount: 0,
        latestMigration: null,
        auditLogCount: 0,
        workItemCount: 0,
        integrityOk: true,
      });
    }

    return results.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public verifyBackup(fileName: string, backupDir?: string): DatabaseBackupVerificationResult {
    const baseDir = resolveBackupDir(this.dbPath, backupDir);
    const filePath = confineBackupPath(baseDir, fileName);
    const errors: string[] = [];

    if (!fs.existsSync(filePath)) {
      return {
        valid: false,
        fileName,
        filePath,
        sizeBytes: 0,
        sha256: '',
        checksumMatched: false,
        integrityOk: false,
        requiredTablesPresent: false,
        missingTables: [...REQUIRED_CORE_TABLES],
        appliedMigrationsCount: 0,
        latestMigration: null,
        auditLogCount: 0,
        workItemCount: 0,
        errors: [`备份文件不存在: ${fileName}`],
      };
    }

    const sizeBytes = fs.statSync(filePath).size;
    const sha256 = sha256File(filePath);
    let checksumMatched: boolean | null = null;
    const metaPath = `${filePath}.meta.json`;
    if (fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<DatabaseBackupMetadata>;
        if (meta.sha256) {
          checksumMatched = meta.sha256 === sha256;
          if (!checksumMatched) {
            errors.push('SHA-256 校验和不匹配：备份文件可能已被篡改或损坏');
          }
        }
      } catch {
        checksumMatched = false;
        errors.push('备份元数据文件 (.meta.json) 损坏，无法核验校验和');
      }
    }

    try {
      const inspected = inspectSqliteFile(filePath);
      if (!inspected.integrityOk) {
        errors.push('SQLite PRAGMA integrity_check 未通过');
      }
      if (!inspected.requiredTablesPresent) {
        errors.push(`缺少必要核心表: ${inspected.missingTables.join(', ')}`);
      }
      return {
        valid: errors.length === 0,
        fileName,
        filePath,
        sizeBytes,
        sha256,
        checksumMatched,
        integrityOk: inspected.integrityOk,
        requiredTablesPresent: inspected.requiredTablesPresent,
        missingTables: inspected.missingTables,
        appliedMigrationsCount: inspected.appliedMigrationsCount,
        latestMigration: inspected.latestMigration,
        auditLogCount: inspected.auditLogCount,
        workItemCount: inspected.workItemCount,
        errors,
      };
    } catch (err) {
      errors.push(`无法作为有效 SQLite 数据库打开: ${err instanceof Error ? err.message : String(err)}`);
      return {
        valid: false,
        fileName,
        filePath,
        sizeBytes,
        sha256,
        checksumMatched,
        integrityOk: false,
        requiredTablesPresent: false,
        missingTables: [...REQUIRED_CORE_TABLES],
        appliedMigrationsCount: 0,
        latestMigration: null,
        auditLogCount: 0,
        workItemCount: 0,
        errors,
      };
    }
  }

  public static restoreFromBackup(options: {
    backupFileName?: string;
    backupPath?: string;
    targetDbPath?: string;
    backupDir?: string;
  }): DatabaseRestoreResult {
    const resolvedTarget = resolveDbPath(options.targetDbPath);
    if (resolvedTarget === ':memory:') {
      throw new Error('无法将备份恢复到内存数据库 (:memory:)');
    }

    const baseBackupDir = resolveBackupDir(resolvedTarget, options.backupDir);
    let resolvedBackupPath: string;
    if (options.backupFileName) {
      resolvedBackupPath = confineBackupPath(baseBackupDir, options.backupFileName);
    } else if (options.backupPath) {
      const candidate = path.resolve(options.backupPath);
      if (!fs.existsSync(candidate)) {
        throw new Error(`备份文件不存在: ${candidate}`);
      }
      resolvedBackupPath = candidate;
    } else {
      throw new Error('必须指定 backupFileName 或 backupPath');
    }

    if (!fs.existsSync(resolvedBackupPath)) {
      throw new Error(`备份文件不存在: ${resolvedBackupPath}`);
    }

    // 1. Verify checksum (if sidecar exists) and SQLite integrity BEFORE touching target DB
    const metaPath = `${resolvedBackupPath}.meta.json`;
    if (fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<DatabaseBackupMetadata>;
      const actualSha = sha256File(resolvedBackupPath);
      if (meta.sha256 && meta.sha256 !== actualSha) {
        throw new Error('恢复已中止：备份文件 SHA-256 校验和不匹配，文件可能已损坏或被篡改');
      }
    }

    const preCheck = inspectSqliteFile(resolvedBackupPath);
    if (!preCheck.integrityOk) {
      throw new Error('恢复已中止：备份文件未通过 SQLite PRAGMA integrity_check 完整性校验');
    }
    if (!preCheck.requiredTablesPresent) {
      throw new Error(
        `恢复已中止：备份文件缺少核心表 (${preCheck.missingTables.join(', ')})`
      );
    }

    // 2. Create automatic pre-restore safety snapshot of existing DB if present
    fs.mkdirSync(path.dirname(resolvedTarget), { recursive: true });
    let preRestoreBackupPath: string | null = null;
    if (fs.existsSync(resolvedTarget)) {
      fs.mkdirSync(baseBackupDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const safetyFile = confineBackupPath(
        baseBackupDir,
        `pre-restore-${stamp}-${crypto.randomBytes(3).toString('hex')}.sqlite`
      );
      try {
        const currentDb = new DatabaseSync(resolvedTarget);
        try {
          const escapedSafety = safetyFile.replace(/'/g, "''");
          currentDb.exec(`VACUUM INTO '${escapedSafety}'`);
        } finally {
          currentDb.close();
        }
      } catch {
        fs.copyFileSync(resolvedTarget, safetyFile);
      }
      preRestoreBackupPath = safetyFile;
    }

    // 3. Stage copy into target directory, remove stale WAL/SHM sidecars, atomically rename
    const stagedPath = `${resolvedTarget}.restore-staging-${process.pid}-${Date.now()}`;
    fs.copyFileSync(resolvedBackupPath, stagedPath);
    try {
      fs.rmSync(`${resolvedTarget}-wal`, { force: true });
      fs.rmSync(`${resolvedTarget}-shm`, { force: true });
      fs.renameSync(stagedPath, resolvedTarget);
    } catch (err) {
      fs.rmSync(stagedPath, { force: true });
      throw err;
    }

    // 4. Re-open restored DB to verify integrity & schema post-restore
    const postCheck = inspectSqliteFile(resolvedTarget);
    if (!postCheck.integrityOk || !postCheck.requiredTablesPresent) {
      throw new Error('恢复后校验失败：请使用 pre-restore 安全快照回退');
    }

    return {
      ok: true,
      restoredFrom: resolvedBackupPath,
      targetDbPath: resolvedTarget,
      preRestoreBackupPath,
      appliedMigrationsCount: postCheck.appliedMigrationsCount,
      latestMigration: postCheck.latestMigration,
      auditLogCount: postCheck.auditLogCount,
      workItemCount: postCheck.workItemCount,
      integrityOk: true,
      restoredAt: nowTimestamp(),
    };
  }
}

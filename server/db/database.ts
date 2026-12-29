import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';

const READ_ONLY_SQL_RE = /^\s*(?:SELECT|PRAGMA|EXPLAIN|WITH)\b/i;
const TX_CONTROL_SQL_RE = /^\s*(?:BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|PRAGMA)\b/i;
const SESSION_HEARTBEAT_SQL_RE = /^\s*\/\*\s*haflow:heartbeat\s*\*\/\s*UPDATE\s+sessions\s+SET\s+last_active_at\s*=/i;
const RBAC_TABLE_SQL_RE = /\b(?:users|roles|role_policies|user_roles|departments|permission_delegations|delegated_sub_admins|resource_access_rules|abac_policies|project_members|sod_conflict_rules|rbac_governance_settings)\b/i;
const SESSION_TABLE_SQL_RE = /\bsessions\b/i;
const MAX_STMT_CACHE_SIZE = 512;
import {
  AbacPolicy, AbacPolicyConditions, AccessReviewCampaign, AccessReviewDecision, AccessReviewItem,
  AccessReviewItemType, AccessReviewScopeType, Agent, AgentDistilledRule, Approval, AuditEvent,
  AuditIntegrityStatus, ConfidentialityLevel, ConnectorDomainSyncPolicies, DelegatedSubAdmin,
  DelegationScopeType, DeliverableReviewReport, Department, DerivedAccessSummary, EmbedPreReviewFeedbackAction,
  EmbedPreReviewLedgerEntry, EmploymentType, Evidence, Execution, ExecutionStepInvocation,
  ExtensionConfigKey, JmlCleanupResult, MetricDefinition, Organization, PermissionChangeRequest, PermissionChangeRequestType,
  PermissionChangeRiskLevel, PermissionChangeStatus, PermissionDelegation, PersonalApprovalDecision,
  PersonalApprovalProfile, PersonalApprovalRule, PersonalApprovalRuleConditions, PersonalApprovalRuleOrigin,
  Project, ProjectMember, ProjectMemberRole, RbacGovernanceSettings, ResourceAccessRule,
  ResourceAclAccessLevel, ResourceAclEffect, ResourceAclResourceType, ResourceAclSubjectType, RiskAlert,
  RiskNotificationRecord, Role, RoleDataScope, Signal, SodConflictRule, SodRuleType, Source, TaskDependency, TencentMeetingConfig,
  TransactionRecord, User, UserRoleGrant, WeaverFieldMappingProfile, WeaverOaConfig, WeaverRsaEncoding,
  WeaverUserMapping, WorkDiscovery, WorkItem, WorkflowDefinition, WorkflowRun,
} from '../../src/types/domain';
import { buildRebasedSeedBundle, nowTimestamp } from './seedBootstrap';
import { isProductionMode, resolveBackupDir, resolveBackupRetentionCount, resolveDbPath } from '../security/runtimeConfig';

export class ProductionResetForbiddenError extends Error {
  constructor(message = '生产环境禁止执行演示数据库重置操作') {
    super(message);
    this.name = 'ProductionResetForbiddenError';
  }
}

export interface DatabasePersistenceDiagnostics {
  ok: boolean; persistenceMode: 'sqlite_file' | 'memory'; dbFileName: string; journalMode: string;
  foreignKeys: boolean; synchronousMode: number; busyTimeoutMs: number; appliedMigrationsCount: number;
  latestMigration: string | null; appliedMigrations: string[]; dbSizeBytes: number; walSizeBytes: number;
  integrityOk: boolean | null; checkedAt: string; error?: string;
}

export interface DatabaseBackupMetadata {
  backupId: string; fileName: string; filePath: string; createdAt: string; label: string; sizeBytes: number;
  sha256: string; appliedMigrationsCount: number; latestMigration: string | null; auditLogCount: number;
  workItemCount: number; integrityOk: boolean;
}

export interface DatabaseBackupVerificationResult {
  valid: boolean; fileName: string; filePath: string; sizeBytes: number; sha256: string;
  checksumMatched: boolean | null; integrityOk: boolean; requiredTablesPresent: boolean; missingTables: string[];
  appliedMigrationsCount: number; latestMigration: string | null; auditLogCount: number; workItemCount: number;
  errors: string[];
}

export interface DatabaseRestoreResult {
  ok: true; restoredFrom: string; targetDbPath: string; preRestoreBackupPath: string | null;
  appliedMigrationsCount: number; latestMigration: string | null; auditLogCount: number; workItemCount: number;
  integrityOk: true; restoredAt: string;
}

type SqlRow = Record<string, unknown>;
type SqlVal = string | number | null;
type IdempotencyStatus = 'IN_PROGRESS' | 'COMPLETED' | 'PENDING_CONFIG' | 'FAILED' | 'COMPENSATED' | 'COMPENSATION_FAILED';

const BACKUP_FILE_REGEX = /^[a-zA-Z0-9._-]+\.sqlite$/;
const REQUIRED_CORE_TABLES = ['schema_migrations', 'organizations', 'departments', 'roles', 'users', 'projects', 'work_items', 'audit_logs'];
const RESET_TABLES = [
  'access_review_items', 'access_review_campaigns', 'permission_change_requests', 'rbac_governance_settings',
  'abac_policies', 'resource_access_rules', 'delegated_sub_admins',
  'agent_distilled_rules', 'system_extension_configs', 'auth_login_attempts', 'workflow_runs', 'workflows',
  'idempotency_keys', 'transaction_journal', 'metric_definitions', 'risk_notifications', 'risk_alerts',
  'discoveries', 'approvals', 'evidence_meta', 'evidence', 'execution_step_invocations', 'executions',
  'task_dependencies', 'work_items', 'signals', 'project_members', 'projects', 'sources', 'agents',
  'permission_delegations', 'user_roles', 'users',
  'role_policies', 'roles', 'departments', 'organizations',
];
const BUILTIN_ROLE_DEFAULTS: Record<string, { dataScope: RoleDataScope; dataScopeLabel: string; maxConfidentialityLevel: ConfidentialityLevel }> = {
  EXECUTIVE: { dataScope: 'enterprise', dataScopeLabel: '全企业授权范围', maxConfidentialityLevel: 'top_secret' },
  DEPT_LEAD: { dataScope: 'department', dataScopeLabel: '仅授权所属部门范围', maxConfidentialityLevel: 'confidential' },
  INTEGRATION_ADMIN: { dataScope: 'integration', dataScopeLabel: '仅系统集成管理 + 本人任务协同', maxConfidentialityLevel: 'confidential' },
  MEMBER: { dataScope: 'self_department', dataScopeLabel: '仅本部门只读 + 本人任务执行（严禁跨部门读取）', maxConfidentialityLevel: 'public' },
};

const normalizeConfidentialityLevel = (v: unknown, fallback: ConfidentialityLevel = 'public'): ConfidentialityLevel =>
  v === 'top_secret' || v === 'confidential' || v === 'public' ? v : fallback;

const optStr = (v: unknown): string | undefined => (v ? String(v) : undefined);
const dataOrigin = (v: unknown): 'seed_demo' | 'runtime_real' => (v === 'seed_demo' ? 'seed_demo' : 'runtime_real');
const sha256File = (filePath: string) => crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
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

function inspectSqliteFile(filePath: string) {
  const roDb = new DatabaseSync(filePath, { readOnly: true });
  try {
    const integrityOk = (roDb.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined)?.integrity_check === 'ok';
    const tableSet = new Set((roDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name));
    const missingTables = REQUIRED_CORE_TABLES.filter((t) => !tableSet.has(t));
    const migs = tableSet.has('schema_migrations')
      ? (roDb.prepare('SELECT version FROM schema_migrations ORDER BY version ASC').all() as { version: string }[])
      : [];
    const countOf = (tbl: string) =>
      tableSet.has(tbl) ? Number((roDb.prepare(`SELECT COUNT(*) AS cnt FROM ${tbl}`).get() as { cnt: number }).cnt) : 0;
    return {
      integrityOk,
      requiredTablesPresent: missingTables.length === 0,
      missingTables,
      appliedMigrationsCount: migs.length,
      latestMigration: migs.length > 0 ? migs[migs.length - 1].version : null,
      auditLogCount: countOf('audit_logs'),
      workItemCount: countOf('work_items'),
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
    ev.id, ev.timestamp, ev.actorType, ev.actorId, ev.actorName, ev.category || '任务编辑',
    ev.entityType, ev.entityId, ev.action, ev.result || '成功', ev.detail, ev.sourceRef ?? '', prevHash,
  ].join('|');
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function isSqliteCorruptionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; errcode?: unknown; message?: unknown; errstr?: unknown };
  const msg = `${String(e.message ?? '')} ${String(e.errstr ?? '')}`.toLowerCase();
  return (
    msg.includes('database disk image is malformed') ||
    msg.includes('file is not a database') ||
    msg.includes('malformed') ||
    (e.code === 'ERR_SQLITE_ERROR' && (e.errcode === 11 || e.errcode === 26))
  );
}

function moveFileSafe(src: string, dest: string): void {
  try {
    fs.renameSync(src, dest);
  } catch (err) {
    if ((err as { code?: string } | null)?.code === 'EXDEV') {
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
  const quarantineDir = path.join(os.tmpdir(), 'haflow-db-quarantine', `corrupted-auto-${stamp}`);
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

const mapUserRow = (r: SqlRow): User => ({
  id: String(r.id), name: String(r.name), email: String(r.email), title: String(r.title),
  departmentId: String(r.department_id),
  secondaryDepartmentIds: parseJson<string[]>(r.secondary_department_ids_json, []),
  directManagerId: r.direct_manager_id ? String(r.direct_manager_id) : null,
  employmentType: r.employment_type === 'external' ? 'external' : 'internal',
  roleId: String(r.role_id), initials: String(r.initials),
  avatarColor: String(r.avatar_color), weeklyCapacityPoints: Number(r.weekly_capacity_points),
  availableHoursPerWeek: Number(r.available_hours_per_week), skills: parseJson(r.skills_json, []),
  responsibilities: parseJson(r.responsibilities_json, []), historicalOnTimeRate: Number(r.historical_on_time_rate),
  historicalCompletedCount: Number(r.historical_completed_count), active: Boolean(r.active),
});

const mapProjectMemberRow = (r: SqlRow): ProjectMember => ({
  id: String(r.id), projectId: String(r.project_id), userId: String(r.user_id),
  projectRole: String(r.project_role) as ProjectMemberRole, grantedBy: String(r.granted_by),
  createdAt: String(r.created_at),
});

const mapRiskNotificationRow = (r: SqlRow): RiskNotificationRecord => ({
  id: String(r.id), riskId: String(r.risk_id), workItemId: String(r.work_item_id),
  actionType: r.action_type as RiskNotificationRecord['actionType'], recipientId: String(r.recipient_id),
  recipientName: String(r.recipient_name), connectorId: String(r.connector_id), connectorName: String(r.connector_name),
  sentAt: String(r.sent_at), sentAtMs: Number(r.sent_at_ms),
  deliveryStatus: r.delivery_status as RiskNotificationRecord['deliveryStatus'],
  externalReceiptId: optStr(r.external_receipt_id), failureReason: optStr(r.failure_reason),
  idempotencyKey: String(r.idempotency_key),
});

const mapIdempotencyRow = (r: SqlRow) => ({
  key: String(r.key), operation: String(r.operation), responseJson: String(r.response_json),
  createdAt: String(r.created_at), status: String(r.status || 'COMPLETED') as IdempotencyStatus,
  txId: optStr(r.tx_id), lockedAt: optStr(r.locked_at), leaseExpiresAt: optStr(r.lease_expires_at),
  updatedAt: optStr(r.updated_at),
});

export class HAFlowDatabase {
  public db!: DatabaseSync;
  public readonly dbPath: string;
  public mutationVersion = 1;
  public rbacVersion = 1;
  public sessionVersion = 1;
  private closed = false;
  private txDepth = 0;
  private auditIntegrityCache: { key: string; value: AuditIntegrityStatus } | null = null;
  private stmtCache = new Map<string, StatementSync>();
  private readCache = new Map<string, unknown>();

  constructor(dbPath?: string) {
    this.dbPath = resolveDbPath(dbPath);
    if (this.dbPath !== ':memory:') fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.initializeDatabaseWithRecovery();
  }

  public bumpMutationVersions(opts?: { rbac?: boolean; session?: boolean }) {
    this.mutationVersion += 1;
    if (opts?.rbac) this.rbacVersion += 1;
    if (opts?.session) this.sessionVersion += 1;
    this.readCache.clear();
  }

  private installFastDbLayer(rawDb: DatabaseSync) {
    this.stmtCache.clear();
    this.readCache.clear();
    const origPrepare = rawDb.prepare.bind(rawDb);
    const origExec = rawDb.exec.bind(rawDb);

    rawDb.prepare = ((sql: string) => {
      const cached = this.stmtCache.get(sql);
      if (cached) return cached;
      const stmt = origPrepare(sql);
      const isReadOnly = READ_ONLY_SQL_RE.test(sql);
      if (!isReadOnly) {
        const isHeartbeatOnly = SESSION_HEARTBEAT_SQL_RE.test(sql);
        const touchesRbac = !isHeartbeatOnly && RBAC_TABLE_SQL_RE.test(sql);
        const touchesSession = !isHeartbeatOnly && SESSION_TABLE_SQL_RE.test(sql);
        const origRun = stmt.run.bind(stmt);
        stmt.run = ((...args: Parameters<StatementSync['run']>) => {
          const result = origRun(...args);
          if (!isHeartbeatOnly) {
            this.mutationVersion += 1;
            if (touchesRbac) this.rbacVersion += 1;
            if (touchesSession) this.sessionVersion += 1;
            this.readCache.clear();
          }
          return result;
        }) as StatementSync['run'];
      }
      if (this.stmtCache.size >= MAX_STMT_CACHE_SIZE) {
        this.stmtCache.clear();
      }
      this.stmtCache.set(sql, stmt);
      return stmt;
    }) as DatabaseSync['prepare'];

    rawDb.exec = ((sql: string) => {
      const result = origExec(sql);
      if (!TX_CONTROL_SQL_RE.test(sql)) {
        this.mutationVersion += 1;
        this.rbacVersion += 1;
        this.sessionVersion += 1;
        this.readCache.clear();
      }
      return result;
    }) as DatabaseSync['exec'];
  }

  private cachedRead<T>(key: string, loader: () => T): T {
    if (this.readCache.has(key)) return this.readCache.get(key) as T;
    const val = loader();
    this.readCache.set(key, val);
    return val;
  }

  private inTx<T>(fn: () => T): T {
    if (this.txDepth > 0) {
      return fn();
    }
    this.txDepth = 1;
    this.db.exec('BEGIN');
    try {
      const res = fn();
      this.db.exec('COMMIT');
      return res;
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore rollback error */ }
      throw err;
    } finally {
      this.txDepth = 0;
    }
  }

  public runInTransaction<T>(fn: () => T): T {
    return this.inTx(fn);
  }

  private replaceRow(table: string, cols: string[], vals: SqlVal[]) {
    const qs = cols.map(() => '?').join(', ');
    this.db.prepare(`INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${qs})`).run(...vals);
  }

  private upsertConflict(table: string, cols: string[], vals: SqlVal[], conflictCols: string, skipUpdate: string[] = []) {
    const skip = new Set([...conflictCols.split(',').map((s) => s.trim()), ...skipUpdate]);
    const updates = cols.filter((c) => !skip.has(c)).map((c) => `${c} = excluded.${c}`).join(', ');
    const qs = cols.map(() => '?').join(', ');
    this.db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${qs}) ON CONFLICT(${conflictCols}) DO UPDATE SET ${updates}`).run(...vals);
  }

  private openAndBootstrapDatabase() {
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(
      'PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL; PRAGMA wal_autocheckpoint = 1000; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -64000; PRAGMA mmap_size = 268435456;'
    );
    this.installFastDbLayer(this.db);
    if (this.dbPath !== ':memory:') {
      const checkRow = this.db.prepare('PRAGMA quick_check(1)').get() as { quick_check?: string } | undefined;
      if (checkRow?.quick_check !== 'ok') {
        const err = new Error(`database disk image is malformed (quick_check: ${checkRow?.quick_check ?? 'unknown'})`) as Error & {
          code?: string; errcode?: number;
        };
        err.code = 'ERR_SQLITE_ERROR';
        err.errcode = 11;
        throw err;
      }
    }
    this.runMigrations();
    this.ensureSeeded();
    if (this.dbPath !== ':memory:') this.checkpointWal();
  }

  private initializeDatabaseWithRecovery() {
    try {
      this.openAndBootstrapDatabase();
    } catch (err) {
      if (this.dbPath === ':memory:' || isProductionRuntime() || !isSqliteCorruptionError(err)) throw err;
      try { this.db?.close(); } catch { /* ignore */ }
      const quarantineDir = quarantineCorruptedSqliteFiles(this.dbPath);
      this.openAndBootstrapDatabase();
      console.info(
        `[HAFlow][DB][AutoRecovery] 检测到开发库 SQLite 异常（${err instanceof Error ? err.message : String(err)}），` +
          `已将原文件隔离至 ${quarantineDir ?? '(none)'} 并完成健康数据库重建。`
      );
    }
  }

  public isClosed(): boolean { return this.closed; }

  public checkpointWal(): { busy: number; log: number; checkpointed: number } | null {
    if (this.closed || this.dbPath === ':memory:') return null;
    try {
      const row = this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy?: number; log?: number; checkpointed?: number } | undefined;
      return { busy: Number(row?.busy ?? 0), log: Number(row?.log ?? 0), checkpointed: Number(row?.checkpointed ?? 0) };
    } catch { return null; }
  }

  public close() {
    if (this.closed) return;
    try {
      if (this.dbPath !== ':memory:') this.checkpointWal();
    } finally {
      this.closed = true;
      this.stmtCache.clear();
      this.readCache.clear();
      this.db.close();
    }
  }

  private runMigrations() {
    const migrationsDir = path.resolve(process.cwd(), 'db', 'migrations');
    if (!fs.existsSync(migrationsDir)) return;
    this.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);');
    const applied = new Set((this.db.prepare('SELECT version FROM schema_migrations').all() as { version: string }[]).map((r) => r.version));
    const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      this.inTx(() => {
        this.db.exec(sql);
        this.db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(file, nowTimestamp());
      });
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
        const seedLwr = buildRebasedSeedBundle().users.find((u) => u.id === 'usr-lwr');
        if (seedLwr) {
          this.db.prepare(
            `INSERT OR IGNORE INTO users (id, name, email, password_hash, title, department_id, role_id, initials, avatar_color,
              weekly_capacity_points, available_hours_per_week, skills_json, responsibilities_json,
              historical_on_time_rate, historical_completed_count, active, is_demo_account, must_change_password)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            seedLwr.id, seedLwr.name, seedLwr.email.toLowerCase(), seedLwr.passwordHash, seedLwr.title,
            seedLwr.departmentId, seedLwr.roleId, seedLwr.initials, seedLwr.avatarColor, seedLwr.weeklyCapacityPoints,
            seedLwr.availableHoursPerWeek ?? 36, JSON.stringify(seedLwr.skills ?? []), JSON.stringify(seedLwr.responsibilities ?? []),
            seedLwr.historicalOnTimeRate ?? 96, seedLwr.historicalCompletedCount ?? 28,
            seedLwr.active ? 1 : 0, seedLwr.isDemoAccount ? 1 : 0, seedLwr.mustChangePassword ? 1 : 0
          );
          this.db.prepare('INSERT OR IGNORE INTO user_roles (user_id, role_id, assigned_by, assigned_at) VALUES (?, ?, ?, ?)')
            .run(seedLwr.id, seedLwr.roleId, 'seed', nowTimestamp());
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
    // CRITICAL: 'audit_logs' MUST NEVER be deleted (append-only triggers).
    this.inTx(() => {
      for (const t of RESET_TABLES) this.db.exec(`DELETE FROM ${t}`);
      this.db.prepare('DELETE FROM sod_conflict_rules WHERE is_system = 0').run();
      this.db.prepare('UPDATE sod_conflict_rules SET enabled = 1 WHERE is_system = 1').run();
    });
    this.seedDatabase({ preserveExistingAudit: true });
    this.checkpointWal();
    return { preservedAuditCount };
  }

  private seedDatabase(options?: { preserveExistingAudit?: boolean }) {
    const bundle = buildRebasedSeedBundle();
    const ts = nowTimestamp();
    this.inTx(() => {
      this.db.prepare('INSERT INTO organizations (id, name, code, industry, strategic_goals_json) VALUES (?, ?, ?, ?, ?)').run(
        bundle.organization.id, bundle.organization.name, bundle.organization.code, bundle.organization.industry,
        JSON.stringify(bundle.organization.strategicGoals)
      );
      const insDept = this.db.prepare(
        'INSERT INTO departments (id, organization_id, parent_department_id, name, code, manager_id, description, capacity_hours_per_week) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      );
      for (const d of bundle.departments) {
        insDept.run(d.id, d.organizationId, d.parentDepartmentId ?? null, d.name, d.code, d.managerId, d.description, d.capacityHoursPerWeek);
      }

      const insRole = this.db.prepare(
        'INSERT INTO roles (id, name, code, permissions_json, can_approve_high_risk_agent, can_approve_discovery, description) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      for (const r of bundle.roles) {
        insRole.run(r.id, r.name, r.code, JSON.stringify(r.permissions), r.canApproveHighRiskAgent ? 1 : 0, r.canApproveDiscovery ? 1 : 0, r.description);
      }

      const insUser = this.db.prepare(
        `INSERT INTO users (id, name, email, password_hash, title, department_id, role_id, initials, avatar_color,
          weekly_capacity_points, available_hours_per_week, skills_json, responsibilities_json,
          historical_on_time_rate, historical_completed_count, active, is_demo_account, must_change_password)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const insUserRole = this.db.prepare(
        'INSERT OR IGNORE INTO user_roles (user_id, role_id, assigned_by, assigned_at) VALUES (?, ?, ?, ?)'
      );
      for (const u of bundle.users) {
        insUser.run(
          u.id, u.name, u.email, u.passwordHash, u.title, u.departmentId, u.roleId, u.initials, u.avatarColor,
          u.weeklyCapacityPoints, u.availableHoursPerWeek ?? 36, JSON.stringify(u.skills ?? []),
          JSON.stringify(u.responsibilities ?? []), u.historicalOnTimeRate ?? 92, u.historicalCompletedCount ?? 20,
          u.active ? 1 : 0, u.isDemoAccount ? 1 : 0, u.mustChangePassword ? 1 : 0
        );
        insUserRole.run(u.id, u.roleId, 'seed', ts);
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

      const insMetric = this.db.prepare('INSERT INTO metric_definitions (id, scope, category, name, formula, unit, caveat) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const m of bundle.metricDefinitions) insMetric.run(m.id, m.scope, m.category, m.name, m.formula, m.unit, m.caveat);
      for (const ev of bundle.events) this.insertAuditLog(ev, { skipIfExists: Boolean(options?.preserveExistingAudit) });
      for (const wf of bundle.workflows) this.upsertWorkflow(wf);

      const baselineRules: AgentDistilledRule[] = [
        {
          id: 'RULE-001', title: '性能与压测类交付物量化指标硬校验', targetAgent: '交付物 AI 验收辅审引擎',
          condition: '验收标准含「压测 / 并发 / 响应时间」',
          action: '缺少并发数、错误率或 P99 延迟任一指标时，结论强制降级为「需补充材料」',
          confidence: 96, hitCount: 19, status: '已发布生效', version: 'v1.2', sourceRef: 'BASELINE', createdBy: 'system', updatedAt: ts,
        },
        {
          id: 'RULE-002', title: '高风险写回 ERP 动作双人复核边界', targetAgent: '主控智能体 · 执行步骤调度器',
          condition: '执行步骤调用 SAP / 用友 / 金蝶 状态写回工具且涉及金额字段',
          action: '自动插入「人工审批卡点」节点，严禁 Agent 静默自动执行',
          confidence: 99, hitCount: 34, status: '已发布生效', version: 'v1.1', sourceRef: 'BASELINE', createdBy: 'system', updatedAt: ts,
        },
        {
          id: 'RULE-003', title: '跨部门依赖阻塞 24 小时自动升级策略', targetAgent: '风控巡检与自动催办 Agent',
          condition: 'P0/P1 任务处于「阻塞」状态超过 24 小时且催办未响应',
          action: '自动抄送关联部门负责人并生成风险升级简报',
          confidence: 91, hitCount: 12, status: '待人工审核', version: 'v1.3-rc', sourceRef: 'BASELINE', createdBy: 'system', updatedAt: ts,
        },
      ];
      for (const rule of baselineRules) this.upsertAgentDistilledRule(rule);
    });
  }

  // ---- Readers & Org/User/Config Writers ----

  public getOrganization(): Organization {
    return this.cachedRead('organization', () => {
      const r = this.db.prepare('SELECT * FROM organizations LIMIT 1').get() as SqlRow;
      return {
        id: String(r.id), name: String(r.name), code: String(r.code), industry: String(r.industry),
        strategicGoals: parseJson(r.strategic_goals_json, []),
      };
    });
  }

  public getDepartments(): Department[] {
    return this.cachedRead('departments', () =>
      (this.db.prepare('SELECT * FROM departments ORDER BY id').all() as SqlRow[]).map((r) => ({
        id: String(r.id),
        organizationId: String(r.organization_id),
        parentDepartmentId: r.parent_department_id ? String(r.parent_department_id) : null,
        name: String(r.name),
        code: String(r.code),
        managerId: String(r.manager_id),
        description: String(r.description),
        capacityHoursPerWeek: Number(r.capacity_hours_per_week),
      }))
    ).slice();
  }

  public getDepartmentDescendantIds(deptId: string): string[] {
    const descMap = this.cachedRead('dept_descendants_map', () => {
      const depts = this.getDepartments();
      const childrenByParent = new Map<string, string[]>();
      for (const d of depts) {
        if (d.parentDepartmentId) {
          const list = childrenByParent.get(d.parentDepartmentId) || [];
          list.push(d.id);
          childrenByParent.set(d.parentDepartmentId, list);
        }
      }
      const cache = new Map<string, string[]>();
      const compute = (root: string): string[] => {
        const visited = new Set<string>([root]);
        const queue = [root];
        while (queue.length > 0) {
          const curr = queue.shift()!;
          for (const childId of childrenByParent.get(curr) || []) {
            if (!visited.has(childId)) {
              visited.add(childId);
              queue.push(childId);
            }
          }
        }
        return Array.from(visited);
      };
      for (const d of depts) cache.set(d.id, compute(d.id));
      return cache;
    });
    return (descMap.get(deptId) || [deptId]).slice();
  }

  public wouldCreateDepartmentCycle(deptId: string, candidateParentId: string | null): boolean {
    if (!candidateParentId) return false;
    if (candidateParentId === deptId) return true;
    const descendants = new Set(this.getDepartmentDescendantIds(deptId));
    return descendants.has(candidateParentId);
  }

  public upsertDepartment(d: Department): Department {
    this.upsertConflict(
      'departments',
      ['id', 'organization_id', 'parent_department_id', 'name', 'code', 'manager_id', 'description', 'capacity_hours_per_week'],
      [d.id, d.organizationId, d.parentDepartmentId ?? null, d.name, d.code, d.managerId, d.description, d.capacityHoursPerWeek],
      'id'
    );
    return this.getDepartments().find((item) => item.id === d.id)!;
  }

  public deleteDepartment(deptId: string): boolean {
    return Number(this.db.prepare('DELETE FROM departments WHERE id = ?').run(deptId).changes || 0) > 0;
  }

  public getRoles(): Role[] {
    return this.cachedRead('roles', () => {
      const rows = this.db.prepare(
        `SELECT r.*, rp.data_scope AS policy_data_scope, rp.data_scope_label AS policy_data_scope_label,
                rp.custom_department_ids_json AS policy_custom_department_ids_json,
                rp.max_confidentiality_level AS policy_max_confidentiality_level,
                rp.is_system AS policy_is_system
         FROM roles r LEFT JOIN role_policies rp ON rp.role_id = r.id ORDER BY r.id`
      ).all() as SqlRow[];
      return rows.map((r) => {
        const code = String(r.code);
        const builtin = BUILTIN_ROLE_DEFAULTS[code];
        const customDeptIds = parseJson<string[]>(r.policy_custom_department_ids_json, []).filter((x) => typeof x === 'string' && x.trim().length > 0);
        return {
          id: String(r.id), name: String(r.name), code,
          permissions: parseJson(r.permissions_json, []),
          canApproveHighRiskAgent: Boolean(r.can_approve_high_risk_agent),
          canApproveDiscovery: Boolean(r.can_approve_discovery),
          description: String(r.description),
          dataScope: (r.policy_data_scope ? String(r.policy_data_scope) : builtin?.dataScope || 'self_department') as RoleDataScope,
          dataScopeLabel: r.policy_data_scope_label ? String(r.policy_data_scope_label) : builtin?.dataScopeLabel || '按角色数据范围授权',
          customDepartmentIds: customDeptIds,
          maxConfidentialityLevel: normalizeConfidentialityLevel(
            r.policy_max_confidentiality_level,
            builtin?.maxConfidentialityLevel || 'confidential'
          ),
          isSystem: r.policy_is_system !== null && r.policy_is_system !== undefined ? Boolean(r.policy_is_system) : Boolean(builtin),
        };
      });
    }).slice();
  }

  public upsertRole(role: Role) {
    const ts = nowTimestamp();
    const customDeptIds = Array.from(new Set((role.customDepartmentIds || []).map((id) => String(id).trim()).filter(Boolean)));
    const builtin = BUILTIN_ROLE_DEFAULTS[role.code];
    const maxClearance = normalizeConfidentialityLevel(
      role.maxConfidentialityLevel,
      builtin?.maxConfidentialityLevel || 'confidential'
    );
    this.inTx(() => {
      this.upsertConflict(
        'roles',
        ['id', 'name', 'code', 'permissions_json', 'can_approve_high_risk_agent', 'can_approve_discovery', 'description'],
        [role.id, role.name, role.code, JSON.stringify(role.permissions), role.canApproveHighRiskAgent ? 1 : 0, role.canApproveDiscovery ? 1 : 0, role.description],
        'id'
      );
      this.upsertConflict(
        'role_policies',
        ['role_id', 'data_scope', 'data_scope_label', 'custom_department_ids_json', 'max_confidentiality_level', 'is_system', 'updated_at'],
        [role.id, role.dataScope || 'self_department', role.dataScopeLabel || '自定义数据范围', JSON.stringify(customDeptIds), maxClearance, role.isSystem ? 1 : 0, ts],
        'role_id'
      );
    });
  }

  public deleteRole(roleId: string): boolean {
    return Number(this.db.prepare('DELETE FROM roles WHERE id = ?').run(roleId).changes || 0) > 0;
  }

  public getUserRoleGrantsMap(nowMs = Date.now()): Map<string, UserRoleGrant[]> {
    const rows = this.db.prepare(
      'SELECT user_id, role_id, assigned_by, assigned_at, expires_at, scope_department_ids_json FROM user_roles ORDER BY assigned_at ASC, role_id ASC'
    ).all() as SqlRow[];
    const map = new Map<string, UserRoleGrant[]>();
    for (const row of rows) {
      const uid = String(row.user_id);
      const rid = String(row.role_id);
      const expiresAt = row.expires_at ? String(row.expires_at) : null;
      const expMs = expiresAt ? Date.parse(expiresAt) : NaN;
      const expired = Boolean(expiresAt && Number.isFinite(expMs) && expMs <= nowMs);
      const scopeDepartmentIds = parseJson<string[]>(row.scope_department_ids_json, []).filter(Boolean);
      const list = map.get(uid) || [];
      if (!list.some((g) => g.roleId === rid)) {
        list.push({
          roleId: rid,
          assignedBy: row.assigned_by ? String(row.assigned_by) : 'system',
          assignedAt: row.assigned_at ? String(row.assigned_at) : undefined,
          expiresAt,
          expired,
          scopeDepartmentIds,
        });
      }
      map.set(uid, list);
    }
    return map;
  }

  public getUserRolesMap(): Map<string, string[]> {
    const grantsMap = this.getUserRoleGrantsMap();
    const map = new Map<string, string[]>();
    for (const [uid, grants] of grantsMap.entries()) {
      const activeIds = grants.filter((g) => !g.expired).map((g) => g.roleId);
      map.set(uid, activeIds.length > 0 ? activeIds : grants.map((g) => g.roleId));
    }
    return map;
  }

  public setUserRoles(
    userId: string,
    rolesOrGrants: Array<string | { roleId: string; expiresAt?: string | null; scopeDepartmentIds?: string[] }>,
    assignedBy = 'system'
  ): boolean {
    const normalized: Array<{ roleId: string; expiresAt: string | null; scopeDepartmentIds: string[] }> = [];
    const seen = new Set<string>();
    for (const item of rolesOrGrants) {
      const roleId = typeof item === 'string' ? item.trim() : String(item?.roleId || '').trim();
      if (!roleId || seen.has(roleId)) continue;
      seen.add(roleId);
      const rawExp = typeof item === 'string' ? null : (item?.expiresAt ? String(item.expiresAt).trim() : null);
      const rawScopes = typeof item === 'string' || !Array.isArray(item?.scopeDepartmentIds)
        ? []
        : Array.from(new Set(item.scopeDepartmentIds.map((x) => String(x || '').trim()).filter(Boolean)));
      normalized.push({ roleId, expiresAt: rawExp || null, scopeDepartmentIds: rawScopes });
    }
    if (normalized.length === 0) return false;
    const primaryRoleId = normalized.find((g) => !g.expiresAt)?.roleId || normalized[0].roleId;
    const ts = nowTimestamp();
    let changed = false;
    this.inTx(() => {
      const info = this.db.prepare('UPDATE users SET role_id = ? WHERE id = ?').run(primaryRoleId, userId);
      changed = Number(info.changes || 0) > 0;
      if (!changed) return;
      this.db.prepare('DELETE FROM user_roles WHERE user_id = ?').run(userId);
      const ins = this.db.prepare(
        'INSERT OR IGNORE INTO user_roles (user_id, role_id, assigned_by, assigned_at, expires_at, scope_department_ids_json) VALUES (?, ?, ?, ?, ?, ?)'
      );
      for (const g of normalized) {
        ins.run(userId, g.roleId, assignedBy, ts, g.expiresAt, JSON.stringify(g.scopeDepartmentIds));
      }
    });
    return changed;
  }

  public updateUserRole(userId: string, roleId: string, assignedBy = 'system'): boolean {
    return this.setUserRoles(userId, [roleId], assignedBy);
  }

  private getAllDelegationRowsCached(): Array<{
    base: PermissionDelegation;
    startMs: number;
    endMs: number;
  }> {
    return this.cachedRead('all_delegations_raw', () => {
      const rows = this.db.prepare('SELECT * FROM permission_delegations ORDER BY created_at DESC, id DESC').all() as SqlRow[];
      return rows.map((r) => {
        const startsAt = String(r.starts_at);
        const expiresAt = String(r.expires_at);
        return {
          base: {
            id: String(r.id),
            delegatorUserId: String(r.delegator_user_id),
            delegateUserId: String(r.delegate_user_id),
            scopeType: String(r.scope_type) as DelegationScopeType,
            roleId: r.role_id ? String(r.role_id) : null,
            reason: String(r.reason || ''),
            startsAt,
            expiresAt,
            status: String(r.status) as PermissionDelegation['status'],
            createdBy: String(r.created_by),
            createdAt: String(r.created_at),
            revokedBy: r.revoked_by ? String(r.revoked_by) : null,
            revokedAt: r.revoked_at ? String(r.revoked_at) : null,
          },
          startMs: Date.parse(startsAt),
          endMs: Date.parse(expiresAt),
        };
      });
    });
  }

  public getDelegations(opts?: { userId?: string; onlyActiveAtMs?: number }): PermissionDelegation[] {
    const all = this.getAllDelegationRowsCached();
    const nowMs = opts?.onlyActiveAtMs ?? Date.now();
    const out: PermissionDelegation[] = [];
    for (const item of all) {
      const b = item.base;
      if (opts?.userId && b.delegatorUserId !== opts.userId && b.delegateUserId !== opts.userId) continue;
      const effectiveStatus: PermissionDelegation['status'] =
        b.status === 'active' && Number.isFinite(item.endMs) && item.endMs <= nowMs ? 'expired' : b.status;
      if (opts?.onlyActiveAtMs !== undefined) {
        if (effectiveStatus !== 'active') continue;
        if (!Number.isFinite(item.startMs) || !Number.isFinite(item.endMs) || item.startMs > nowMs || item.endMs <= nowMs) continue;
      }
      out.push(effectiveStatus === b.status ? b : { ...b, status: effectiveStatus });
    }
    return out;
  }

  public getActiveDelegationsForDelegate(delegateUserId: string, nowMs = Date.now()): PermissionDelegation[] {
    const all = this.getAllDelegationRowsCached();
    if (all.length === 0) return [];
    const out: PermissionDelegation[] = [];
    for (const item of all) {
      const b = item.base;
      if (b.delegateUserId !== delegateUserId || b.status !== 'active') continue;
      if (Number.isFinite(item.startMs) && Number.isFinite(item.endMs) && item.startMs <= nowMs && item.endMs > nowMs) {
        out.push(b);
      }
    }
    return out;
  }

  public createDelegation(d: PermissionDelegation): PermissionDelegation {
    this.db.prepare(
      `INSERT INTO permission_delegations (
         id, delegator_user_id, delegate_user_id, scope_type, role_id, reason,
         starts_at, expires_at, status, created_by, created_at, revoked_by, revoked_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      d.id, d.delegatorUserId, d.delegateUserId, d.scopeType, d.roleId ?? null, d.reason,
      d.startsAt, d.expiresAt, d.status, d.createdBy, d.createdAt, d.revokedBy ?? null, d.revokedAt ?? null
    );
    return this.getDelegations().find((item) => item.id === d.id)!;
  }

  public revokeDelegation(id: string, revokedBy: string): PermissionDelegation | null {
    const revokedAt = new Date().toISOString();
    const info = this.db.prepare(
      "UPDATE permission_delegations SET status = 'revoked', revoked_by = ?, revoked_at = ? WHERE id = ? AND status = 'active'"
    ).run(revokedBy, revokedAt, id);
    if (Number(info.changes || 0) === 0) return null;
    return this.getDelegations().find((item) => item.id === id) || null;
  }

  // ---- Delegated Subsidiary / Scoped Sub-Admins ----
  public getSubAdmins(opts?: { userId?: string; onlyActive?: boolean }): DelegatedSubAdmin[] {
    const all = this.cachedRead('all_sub_admins', () => {
      const rows = this.db.prepare('SELECT * FROM delegated_sub_admins ORDER BY created_at DESC, id DESC').all() as SqlRow[];
      return rows.map((r): DelegatedSubAdmin => ({
        id: String(r.id),
        userId: String(r.user_id),
        scopeRootDepartmentIds: parseJson<string[]>(r.scope_root_department_ids_json, []),
        canManageDepartments: Boolean(r.can_manage_departments),
        canManageUsers: Boolean(r.can_manage_users),
        canAssignRoles: Boolean(r.can_assign_roles),
        allowedRoleIds: parseJson<string[]>(r.allowed_role_ids_json, []),
        maxAssignableClearance: r.max_assignable_clearance === 'public' ? 'public' : 'confidential',
        status: r.status === 'revoked' ? 'revoked' : 'active',
        notes: String(r.notes || ''),
        grantedBy: String(r.granted_by),
        createdAt: String(r.created_at),
        revokedBy: r.revoked_by ? String(r.revoked_by) : null,
        revokedAt: r.revoked_at ? String(r.revoked_at) : null,
      }));
    });
    if (!opts?.userId && !opts?.onlyActive) return all.slice();
    return all.filter((s) => (!opts.userId || s.userId === opts.userId) && (!opts.onlyActive || s.status === 'active'));
  }

  public getActiveSubAdminsForUser(userId: string): DelegatedSubAdmin[] {
    return this.getSubAdmins({ userId, onlyActive: true });
  }

  public createSubAdmin(s: DelegatedSubAdmin): DelegatedSubAdmin {
    this.db.prepare(
      `INSERT INTO delegated_sub_admins (
         id, user_id, scope_root_department_ids_json, can_manage_departments, can_manage_users, can_assign_roles,
         allowed_role_ids_json, max_assignable_clearance, status, notes, granted_by, created_at, revoked_by, revoked_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      s.id,
      s.userId,
      JSON.stringify(Array.from(new Set(s.scopeRootDepartmentIds))),
      s.canManageDepartments ? 1 : 0,
      s.canManageUsers ? 1 : 0,
      s.canAssignRoles ? 1 : 0,
      JSON.stringify(Array.from(new Set(s.allowedRoleIds))),
      s.maxAssignableClearance === 'public' ? 'public' : 'confidential',
      s.status,
      s.notes || '',
      s.grantedBy,
      s.createdAt,
      s.revokedBy ?? null,
      s.revokedAt ?? null
    );
    return this.getSubAdmins().find((item) => item.id === s.id)!;
  }

  public revokeSubAdmin(id: string, revokedBy: string): DelegatedSubAdmin | null {
    const revokedAt = new Date().toISOString();
    const info = this.db.prepare(
      "UPDATE delegated_sub_admins SET status = 'revoked', revoked_by = ?, revoked_at = ? WHERE id = ? AND status = 'active'"
    ).run(revokedBy, revokedAt, id);
    if (Number(info.changes || 0) === 0) return null;
    return this.getSubAdmins().find((item) => item.id === id) || null;
  }

  // ---- Resource-Level Allowlist / Denylist ACLs ----
  private getAllResourceAccessRulesCached(): {
    all: Array<{ rule: ResourceAccessRule; expMs: number }>;
    byResourceKey: Map<string, Array<{ rule: ResourceAccessRule; expMs: number }>>;
    earliestExpiryMs: number;
  } {
    return this.cachedRead('all_resource_acls_indexed', () => {
      const rows = this.db.prepare('SELECT * FROM resource_access_rules ORDER BY created_at DESC, id DESC').all() as SqlRow[];
      const all: Array<{ rule: ResourceAccessRule; expMs: number }> = [];
      const byResourceKey = new Map<string, Array<{ rule: ResourceAccessRule; expMs: number }>>();
      let earliestExpiryMs = Number.POSITIVE_INFINITY;
      for (const r of rows) {
        const expiresAt = r.expires_at ? String(r.expires_at) : null;
        const expMs = expiresAt ? Date.parse(expiresAt) : Number.POSITIVE_INFINITY;
        if (expiresAt && Number.isFinite(expMs) && expMs < earliestExpiryMs) earliestExpiryMs = expMs;
        const rule: ResourceAccessRule = {
          id: String(r.id),
          resourceType: String(r.resource_type) as ResourceAclResourceType,
          resourceId: String(r.resource_id),
          subjectType: String(r.subject_type) as ResourceAclSubjectType,
          subjectId: String(r.subject_id),
          effect: (String(r.effect) === 'deny' ? 'deny' : 'allow') as ResourceAclEffect,
          accessLevel: (String(r.access_level) === 'write' ? 'write' : 'read') as ResourceAclAccessLevel,
          reason: String(r.reason || ''),
          expiresAt,
          createdBy: String(r.created_by),
          createdAt: String(r.created_at),
        };
        const entry = { rule, expMs };
        all.push(entry);
        const key = `${rule.resourceType}:${rule.resourceId}`;
        const bucket = byResourceKey.get(key);
        if (bucket) bucket.push(entry);
        else byResourceKey.set(key, [entry]);
      }
      return { all, byResourceKey, earliestExpiryMs };
    });
  }

  public getResourceAccessRules(opts?: {
    resourceType?: ResourceAclResourceType;
    resourceId?: string;
    onlyActiveAtMs?: number;
  }): ResourceAccessRule[] {
    const idx = this.getAllResourceAccessRulesCached();
    if (idx.all.length === 0) return [];
    let source: Array<{ rule: ResourceAccessRule; expMs: number }>;
    if (opts?.resourceType && opts?.resourceId) {
      source = idx.byResourceKey.get(`${opts.resourceType}:${opts.resourceId}`) || [];
      if (source.length === 0) return [];
    } else if (opts?.resourceType) {
      source = idx.all.filter((e) => e.rule.resourceType === opts.resourceType);
    } else {
      source = idx.all;
    }
    if (opts?.onlyActiveAtMs !== undefined) {
      const nowMs = opts.onlyActiveAtMs;
      const out: ResourceAccessRule[] = [];
      for (const e of source) {
        if (!e.rule.expiresAt || (Number.isFinite(e.expMs) && e.expMs > nowMs)) out.push(e.rule);
      }
      return out;
    }
    return source.map((e) => e.rule);
  }

  public createResourceAccessRule(rule: ResourceAccessRule): ResourceAccessRule {
    this.db.prepare(
      `INSERT INTO resource_access_rules (
         id, resource_type, resource_id, subject_type, subject_id, effect, access_level, reason, expires_at, created_by, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      rule.id,
      rule.resourceType,
      rule.resourceId,
      rule.subjectType,
      rule.subjectId,
      rule.effect,
      rule.accessLevel,
      rule.reason || '',
      rule.expiresAt ?? null,
      rule.createdBy,
      rule.createdAt
    );
    return this.getResourceAccessRules({ resourceType: rule.resourceType, resourceId: rule.resourceId })
      .find((item) => item.id === rule.id)!;
  }

  public deleteResourceAccessRule(id: string): boolean {
    const info = this.db.prepare('DELETE FROM resource_access_rules WHERE id = ?').run(id);
    return Number(info.changes || 0) > 0;
  }

  // ---- Structured ABAC Policies ----
  public getAbacPolicies(opts?: { onlyEnabled?: boolean; resourceType?: ResourceAclResourceType | 'all' }): AbacPolicy[] {
    const all = this.cachedRead('all_abac_policies', () => {
      const rows = this.db.prepare('SELECT * FROM abac_policies ORDER BY priority ASC, created_at ASC, id ASC').all() as SqlRow[];
      return rows.map((r): AbacPolicy => ({
        id: String(r.id),
        name: String(r.name),
        description: String(r.description || ''),
        resourceType: String(r.resource_type) as ResourceAclResourceType | 'all',
        effect: (String(r.effect) === 'deny' ? 'deny' : 'allow') as ResourceAclEffect,
        priority: Number(r.priority ?? 100),
        enabled: Boolean(r.enabled),
        conditions: parseJson<AbacPolicyConditions>(r.conditions_json, {}),
        createdBy: String(r.created_by),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      }));
    });
    if (all.length === 0) return [];
    let mapped = opts?.onlyEnabled ? all.filter((p) => p.enabled) : all.slice();
    if (opts?.resourceType && opts.resourceType !== 'all') {
      mapped = mapped.filter((p) => p.resourceType === 'all' || p.resourceType === opts.resourceType);
    }
    return mapped;
  }

  public createAbacPolicy(policy: AbacPolicy): AbacPolicy {
    this.db.prepare(
      `INSERT INTO abac_policies (
         id, name, description, resource_type, effect, priority, enabled, conditions_json, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      policy.id,
      policy.name,
      policy.description || '',
      policy.resourceType,
      policy.effect,
      Math.round(policy.priority),
      policy.enabled ? 1 : 0,
      JSON.stringify(policy.conditions || {}),
      policy.createdBy,
      policy.createdAt,
      policy.updatedAt
    );
    return this.getAbacPolicies().find((p) => p.id === policy.id)!;
  }

  public updateAbacPolicy(
    id: string,
    patch: Partial<Pick<AbacPolicy, 'name' | 'description' | 'resourceType' | 'effect' | 'priority' | 'enabled' | 'conditions'>>
  ): AbacPolicy | null {
    const existing = this.getAbacPolicies().find((p) => p.id === id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db.prepare(
      `UPDATE abac_policies
       SET name = ?, description = ?, resource_type = ?, effect = ?, priority = ?, enabled = ?, conditions_json = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      patch.name ?? existing.name,
      patch.description ?? existing.description,
      patch.resourceType ?? existing.resourceType,
      patch.effect ?? existing.effect,
      patch.priority !== undefined ? Math.round(patch.priority) : existing.priority,
      patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : (existing.enabled ? 1 : 0),
      JSON.stringify(patch.conditions ?? existing.conditions),
      now,
      id
    );
    return this.getAbacPolicies().find((p) => p.id === id) || null;
  }

  public deleteAbacPolicy(id: string): boolean {
    const info = this.db.prepare('DELETE FROM abac_policies WHERE id = ?').run(id);
    return Number(info.changes || 0) > 0;
  }

  // ---- Separation of Duties (SoD) Mutual Exclusion Rules ----
  public getSodConflictRules(opts?: { onlyEnabled?: boolean }): SodConflictRule[] {
    const all = this.cachedRead('all_sod_rules', () => {
      const rows = this.db.prepare('SELECT * FROM sod_conflict_rules ORDER BY is_system DESC, created_at ASC, id ASC').all() as SqlRow[];
      return rows.map((r): SodConflictRule => ({
        id: String(r.id),
        name: String(r.name),
        description: String(r.description || ''),
        ruleType: (r.rule_type === 'role_pair' ? 'role_pair' : 'permission_pair') as SodRuleType,
        leftValue: String(r.left_value),
        rightValue: String(r.right_value),
        severity: 'hard_block',
        enabled: Boolean(r.enabled),
        isSystem: Boolean(r.is_system),
        createdBy: String(r.created_by || 'system'),
        createdAt: String(r.created_at),
      }));
    });
    return opts?.onlyEnabled ? all.filter((r) => r.enabled) : all.slice();
  }

  public createSodConflictRule(rule: SodConflictRule): SodConflictRule {
    this.db.prepare(
      `INSERT INTO sod_conflict_rules (id, name, description, rule_type, left_value, right_value, severity, enabled, is_system, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      rule.id, rule.name, rule.description, rule.ruleType, rule.leftValue, rule.rightValue,
      rule.severity, rule.enabled ? 1 : 0, rule.isSystem ? 1 : 0, rule.createdBy, rule.createdAt
    );
    return this.getSodConflictRules().find((r) => r.id === rule.id)!;
  }

  public updateSodConflictRule(
    id: string,
    patch: Partial<Pick<SodConflictRule, 'name' | 'description' | 'enabled'>>
  ): SodConflictRule | null {
    const existing = this.getSodConflictRules().find((r) => r.id === id);
    if (!existing) return null;
    this.db.prepare('UPDATE sod_conflict_rules SET name = ?, description = ?, enabled = ? WHERE id = ?').run(
      patch.name ?? existing.name,
      patch.description ?? existing.description,
      patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : (existing.enabled ? 1 : 0),
      id
    );
    return this.getSodConflictRules().find((r) => r.id === id) || null;
  }

  public deleteSodConflictRule(id: string): boolean {
    const info = this.db.prepare('DELETE FROM sod_conflict_rules WHERE id = ? AND is_system = 0').run(id);
    return Number(info.changes || 0) > 0;
  }

  // ---- JML (Joiner-Mover-Leaver) Derived Access Preview & Atomic Cleanup ----
  public getUserDerivedAccessSummary(userId: string): DerivedAccessSummary {
    const nowMs = Date.now();
    const subAdmins = this.getSubAdmins({ userId, onlyActive: true });
    const delegations = this.getDelegations({ userId, onlyActiveAtMs: nowMs });
    const allowlists = this.getResourceAccessRules({ onlyActiveAtMs: nowMs }).filter(
      (r) => r.effect === 'allow' && r.subjectType === 'user' && r.subjectId === userId
    );
    const grants = (this.getUserRoleGrantsMap(nowMs).get(userId) || []).filter(
      (g) => !g.expired && Array.isArray(g.scopeDepartmentIds) && g.scopeDepartmentIds.length > 0
    );
    return {
      userId,
      activeSubAdminCount: subAdmins.length,
      activeDelegationCount: delegations.length,
      activeResourceAllowlistCount: allowlists.length,
      scopedRoleGrantCount: grants.length,
      subAdminIds: subAdmins.map((s) => s.id),
      delegationIds: delegations.map((d) => d.id),
      resourceAllowlistIds: allowlists.map((a) => a.id),
      scopedRoleIds: grants.map((g) => g.roleId),
    };
  }

  public cleanupUserDerivedAccess(
    userId: string,
    actorId: string,
    opts: {
      revokeSubAdmins?: boolean;
      revokeDelegations?: boolean;
      deleteResourceAllowlists?: boolean;
      clearScopedRoles?: boolean;
    }
  ): JmlCleanupResult {
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    let revokedSubAdminCount = 0;
    let revokedDelegationCount = 0;
    let deletedResourceAllowlistCount = 0;
    let clearedScopedRoleCount = 0;

    this.inTx(() => {
      if (opts.revokeSubAdmins) {
        const info = this.db.prepare(
          `UPDATE delegated_sub_admins SET status = 'revoked', revoked_by = ?, revoked_at = ?
           WHERE user_id = ? AND status = 'active'`
        ).run(actorId, nowIso, userId);
        revokedSubAdminCount = Number(info.changes || 0);
      }
      if (opts.revokeDelegations) {
        const activeDels = this.getDelegations({ userId, onlyActiveAtMs: nowMs });
        for (const d of activeDels) {
          const info = this.db.prepare(
            `UPDATE permission_delegations SET status = 'revoked', revoked_by = ?, revoked_at = ?
             WHERE id = ? AND status = 'active'`
          ).run(actorId, nowIso, d.id);
          revokedDelegationCount += Number(info.changes || 0);
        }
      }
      if (opts.deleteResourceAllowlists) {
        const info = this.db.prepare(
          `DELETE FROM resource_access_rules WHERE subject_type = 'user' AND subject_id = ? AND effect = 'allow'`
        ).run(userId);
        deletedResourceAllowlistCount = Number(info.changes || 0);
      }
      if (opts.clearScopedRoles) {
        const info = this.db.prepare(
          `UPDATE user_roles SET scope_department_ids_json = '[]'
           WHERE user_id = ? AND scope_department_ids_json != '[]'`
        ).run(userId);
        clearedScopedRoleCount = Number(info.changes || 0);
      }
    });

    return {
      revokedSubAdminCount,
      revokedDelegationCount,
      deletedResourceAllowlistCount,
      clearedScopedRoleCount,
    };
  }

  // ---- RBAC Governance Settings (Dual-Control Toggle) ----
  public getRbacGovernanceSettings(): RbacGovernanceSettings {
    const row = this.db.prepare('SELECT setting_value_json, updated_by, updated_at FROM rbac_governance_settings WHERE setting_key = ?')
      .get('global_policy') as SqlRow | undefined;
    if (!row) {
      return { requireDualApprovalForHighRisk: false, quarterlyReviewReminderDays: 90 };
    }
    const parsed = parseJson<Partial<RbacGovernanceSettings>>(row.setting_value_json, {});
    return {
      requireDualApprovalForHighRisk: Boolean(parsed.requireDualApprovalForHighRisk),
      quarterlyReviewReminderDays: Number.isFinite(Number(parsed.quarterlyReviewReminderDays))
        ? Math.max(7, Math.min(365, Math.round(Number(parsed.quarterlyReviewReminderDays))))
        : 90,
      updatedBy: row.updated_by ? String(row.updated_by) : undefined,
      updatedAt: row.updated_at ? String(row.updated_at) : undefined,
    };
  }

  public updateRbacGovernanceSettings(
    patch: Partial<Pick<RbacGovernanceSettings, 'requireDualApprovalForHighRisk' | 'quarterlyReviewReminderDays'>>,
    updatedBy: string
  ): RbacGovernanceSettings {
    const current = this.getRbacGovernanceSettings();
    const next: RbacGovernanceSettings = {
      requireDualApprovalForHighRisk:
        patch.requireDualApprovalForHighRisk !== undefined
          ? Boolean(patch.requireDualApprovalForHighRisk)
          : current.requireDualApprovalForHighRisk,
      quarterlyReviewReminderDays:
        patch.quarterlyReviewReminderDays !== undefined
          ? Math.max(7, Math.min(365, Math.round(Number(patch.quarterlyReviewReminderDays))))
          : current.quarterlyReviewReminderDays,
    };
    const now = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO rbac_governance_settings (setting_key, setting_value_json, updated_by, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(setting_key) DO UPDATE SET
         setting_value_json = excluded.setting_value_json,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    ).run('global_policy', JSON.stringify(next), updatedBy, now);
    return this.getRbacGovernanceSettings();
  }

  // ---- Dual-Control Permission Change Requests ----
  public getPermissionChangeRequests(status?: PermissionChangeStatus): PermissionChangeRequest[] {
    const rows = (status
      ? this.db.prepare('SELECT * FROM permission_change_requests WHERE status = ? ORDER BY created_at DESC, id DESC').all(status)
      : this.db.prepare('SELECT * FROM permission_change_requests ORDER BY created_at DESC, id DESC').all()) as SqlRow[];
    return rows.map((r) => ({
      id: String(r.id),
      requestType: String(r.request_type) as PermissionChangeRequestType,
      targetUserId: r.target_user_id ? String(r.target_user_id) : null,
      targetRoleId: r.target_role_id ? String(r.target_role_id) : null,
      title: String(r.title),
      reason: String(r.reason),
      payload: parseJson<Record<string, unknown>>(r.payload_json, {}),
      riskLevel: (String(r.risk_level) as PermissionChangeRiskLevel) || 'medium',
      status: (String(r.status) as PermissionChangeStatus) || 'pending',
      requesterId: String(r.requester_id),
      requesterName: String(r.requester_name),
      reviewerId: r.reviewer_id ? String(r.reviewer_id) : null,
      reviewerName: r.reviewer_name ? String(r.reviewer_name) : null,
      reviewComment: r.review_comment ? String(r.review_comment) : null,
      createdAt: String(r.created_at),
      reviewedAt: r.reviewed_at ? String(r.reviewed_at) : null,
      executedAt: r.executed_at ? String(r.executed_at) : null,
    }));
  }

  public getPermissionChangeRequestById(id: string): PermissionChangeRequest | null {
    return this.getPermissionChangeRequests().find((r) => r.id === id) || null;
  }

  public createPermissionChangeRequest(req: PermissionChangeRequest): PermissionChangeRequest {
    this.db.prepare(
      `INSERT INTO permission_change_requests (
         id, request_type, target_user_id, target_role_id, title, reason, payload_json, risk_level,
         status, requester_id, requester_name, reviewer_id, reviewer_name, review_comment, created_at, reviewed_at, executed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      req.id,
      req.requestType,
      req.targetUserId ?? null,
      req.targetRoleId ?? null,
      req.title,
      req.reason,
      JSON.stringify(req.payload || {}),
      req.riskLevel,
      req.status,
      req.requesterId,
      req.requesterName,
      req.reviewerId ?? null,
      req.reviewerName ?? null,
      req.reviewComment ?? null,
      req.createdAt,
      req.reviewedAt ?? null,
      req.executedAt ?? null
    );
    return this.getPermissionChangeRequestById(req.id)!;
  }

  public updatePermissionChangeRequestDecision(
    id: string,
    patch: {
      status: Exclude<PermissionChangeStatus, 'pending'>;
      reviewerId: string;
      reviewerName: string;
      reviewComment: string;
      executedAt?: string | null;
    }
  ): PermissionChangeRequest | null {
    const reviewedAt = new Date().toISOString();
    const info = this.db.prepare(
      `UPDATE permission_change_requests
       SET status = ?, reviewer_id = ?, reviewer_name = ?, review_comment = ?, reviewed_at = ?, executed_at = ?
       WHERE id = ? AND status = 'pending'`
    ).run(patch.status, patch.reviewerId, patch.reviewerName, patch.reviewComment, reviewedAt, patch.executedAt ?? null, id);
    if (Number(info.changes || 0) === 0) return null;
    return this.getPermissionChangeRequestById(id);
  }

  // ---- Quarterly Access Recertification Campaigns & Items ----
  public getAccessReviewItems(campaignId: string): AccessReviewItem[] {
    const rows = this.db.prepare(
      'SELECT * FROM access_review_items WHERE campaign_id = ? ORDER BY decision ASC, user_name ASC, id ASC'
    ).all(campaignId) as SqlRow[];
    return rows.map((r) => ({
      id: String(r.id),
      campaignId: String(r.campaign_id),
      userId: String(r.user_id),
      userName: String(r.user_name),
      departmentId: String(r.department_id),
      departmentName: String(r.department_name),
      itemType: String(r.item_type) as AccessReviewItemType,
      targetRefId: String(r.target_ref_id),
      targetLabel: String(r.target_label),
      riskFlags: parseJson<string[]>(r.risk_flags_json, []),
      decision: (String(r.decision) as AccessReviewDecision) || 'pending',
      reviewerId: r.reviewer_id ? String(r.reviewer_id) : null,
      reviewerName: r.reviewer_name ? String(r.reviewer_name) : null,
      decisionComment: r.decision_comment ? String(r.decision_comment) : null,
      decidedAt: r.decided_at ? String(r.decided_at) : null,
      revokedExecuted: Boolean(r.revoked_executed),
    }));
  }

  public getAccessReviewItemById(itemId: string): AccessReviewItem | null {
    const r = this.db.prepare('SELECT * FROM access_review_items WHERE id = ?').get(itemId) as SqlRow | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      campaignId: String(r.campaign_id),
      userId: String(r.user_id),
      userName: String(r.user_name),
      departmentId: String(r.department_id),
      departmentName: String(r.department_name),
      itemType: String(r.item_type) as AccessReviewItemType,
      targetRefId: String(r.target_ref_id),
      targetLabel: String(r.target_label),
      riskFlags: parseJson<string[]>(r.risk_flags_json, []),
      decision: (String(r.decision) as AccessReviewDecision) || 'pending',
      reviewerId: r.reviewer_id ? String(r.reviewer_id) : null,
      reviewerName: r.reviewer_name ? String(r.reviewer_name) : null,
      decisionComment: r.decision_comment ? String(r.decision_comment) : null,
      decidedAt: r.decided_at ? String(r.decided_at) : null,
      revokedExecuted: Boolean(r.revoked_executed),
    };
  }

  public getAccessReviewCampaigns(): AccessReviewCampaign[] {
    const rows = this.db.prepare('SELECT * FROM access_review_campaigns ORDER BY created_at DESC, id DESC').all() as SqlRow[];
    return rows.map((r) => {
      const id = String(r.id);
      const items = this.getAccessReviewItems(id);
      return {
        id,
        title: String(r.title),
        quarter: String(r.quarter),
        scopeType: String(r.scope_type) as AccessReviewScopeType,
        departmentId: r.department_id ? String(r.department_id) : null,
        dueDate: String(r.due_date),
        status: (String(r.status) as AccessReviewCampaign['status']) || 'in_progress',
        createdBy: String(r.created_by),
        createdByName: String(r.created_by_name),
        createdAt: String(r.created_at),
        completedAt: r.completed_at ? String(r.completed_at) : null,
        stats: {
          total: items.length,
          pending: items.filter((i) => i.decision === 'pending').length,
          retained: items.filter((i) => i.decision === 'retained').length,
          revoked: items.filter((i) => i.decision === 'revoked').length,
          highRiskCount: items.filter((i) => i.riskFlags.length > 0).length,
        },
      };
    });
  }

  public getAccessReviewCampaignById(id: string): AccessReviewCampaign | null {
    return this.getAccessReviewCampaigns().find((c) => c.id === id) || null;
  }

  public createAccessReviewCampaign(
    campaign: Omit<AccessReviewCampaign, 'stats'>,
    items: AccessReviewItem[]
  ): AccessReviewCampaign {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(
        `INSERT INTO access_review_campaigns (
           id, title, quarter, scope_type, department_id, due_date, status, created_by, created_by_name, created_at, completed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        campaign.id,
        campaign.title,
        campaign.quarter,
        campaign.scopeType,
        campaign.departmentId ?? null,
        campaign.dueDate,
        campaign.status,
        campaign.createdBy,
        campaign.createdByName,
        campaign.createdAt,
        campaign.completedAt ?? null
      );
      const insItem = this.db.prepare(
        `INSERT INTO access_review_items (
           id, campaign_id, user_id, user_name, department_id, department_name, item_type,
           target_ref_id, target_label, risk_flags_json, decision, reviewer_id, reviewer_name,
           decision_comment, decided_at, revoked_executed
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const it of items) {
        insItem.run(
          it.id,
          campaign.id,
          it.userId,
          it.userName,
          it.departmentId,
          it.departmentName,
          it.itemType,
          it.targetRefId,
          it.targetLabel,
          JSON.stringify(it.riskFlags || []),
          it.decision,
          it.reviewerId ?? null,
          it.reviewerName ?? null,
          it.decisionComment ?? null,
          it.decidedAt ?? null,
          it.revokedExecuted ? 1 : 0
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return this.getAccessReviewCampaignById(campaign.id)!;
  }

  public decideAccessReviewItem(
    itemId: string,
    patch: {
      decision: 'retained' | 'revoked';
      reviewerId: string;
      reviewerName: string;
      decisionComment: string;
      revokedExecuted: boolean;
    }
  ): AccessReviewItem | null {
    const decidedAt = new Date().toISOString();
    const info = this.db.prepare(
      `UPDATE access_review_items
       SET decision = ?, reviewer_id = ?, reviewer_name = ?, decision_comment = ?, decided_at = ?, revoked_executed = ?
       WHERE id = ? AND decision = 'pending'`
    ).run(
      patch.decision,
      patch.reviewerId,
      patch.reviewerName,
      patch.decisionComment || '',
      decidedAt,
      patch.revokedExecuted ? 1 : 0,
      itemId
    );
    if (Number(info.changes || 0) === 0) return null;
    return this.getAccessReviewItemById(itemId);
  }

  public completeAccessReviewCampaign(campaignId: string): AccessReviewCampaign | null {
    const completedAt = new Date().toISOString();
    const info = this.db.prepare(
      "UPDATE access_review_campaigns SET status = 'completed', completed_at = ? WHERE id = ? AND status = 'in_progress'"
    ).run(completedAt, campaignId);
    if (Number(info.changes || 0) === 0) return null;
    return this.getAccessReviewCampaignById(campaignId);
  }

  public updateOrganizationStrategicGoals(orgId: string, strategicGoals: Organization['strategicGoals']): Organization {
    this.db.prepare('UPDATE organizations SET strategic_goals_json = ? WHERE id = ?').run(JSON.stringify(strategicGoals), orgId);
    return this.getOrganization();
  }

  public updateUserProfile(
    userId: string,
    patch: { title?: string; skills?: string[]; responsibilities?: string[]; weeklyCapacityPoints?: number; availableHoursPerWeek?: number }
  ): User | null {
    const existing = this.getUsers().find((u) => u.id === userId);
    if (!existing) return null;
    this.db.prepare(
      'UPDATE users SET title = ?, skills_json = ?, responsibilities_json = ?, weekly_capacity_points = ?, available_hours_per_week = ? WHERE id = ?'
    ).run(
      patch.title ?? existing.title,
      JSON.stringify(patch.skills ?? existing.skills ?? []),
      JSON.stringify(patch.responsibilities ?? existing.responsibilities ?? []),
      patch.weeklyCapacityPoints ?? existing.weeklyCapacityPoints,
      patch.availableHoursPerWeek ?? existing.availableHoursPerWeek ?? 36,
      userId
    );
    return this.getUsers().find((u) => u.id === userId) || null;
  }

  public createUser(params: {
    id: string; name: string; email: string; passwordHash: string; title: string; departmentId: string;
    secondaryDepartmentIds?: string[]; directManagerId?: string | null; employmentType?: EmploymentType;
    roleId: string; roleIds?: string[];
    initials: string; avatarColor: string; weeklyCapacityPoints: number; availableHoursPerWeek: number;
    skills: string[]; responsibilities: string[]; active?: boolean; mustChangePassword?: boolean;
  }): User {
    const roleIds = Array.from(new Set([params.roleId, ...(params.roleIds || [])].map((id) => String(id).trim()).filter(Boolean)));
    const primaryRoleId = roleIds[0] || params.roleId;
    const secondaryDeptIds = Array.from(
      new Set((params.secondaryDepartmentIds || []).map((id) => String(id).trim()).filter((id) => id && id !== params.departmentId))
    );
    const directManagerId = params.directManagerId ? String(params.directManagerId).trim() : null;
    const employmentType: EmploymentType = params.employmentType === 'external' ? 'external' : 'internal';
    const ts = nowTimestamp();
    this.inTx(() => {
      this.db.prepare(
        `INSERT INTO users (id, name, email, password_hash, title, department_id, secondary_department_ids_json, direct_manager_id, employment_type,
          role_id, initials, avatar_color,
          weekly_capacity_points, available_hours_per_week, skills_json, responsibilities_json,
          historical_on_time_rate, historical_completed_count, active, is_demo_account, must_change_password)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        params.id, params.name, params.email.toLowerCase(), params.passwordHash, params.title, params.departmentId,
        JSON.stringify(secondaryDeptIds), directManagerId, employmentType,
        primaryRoleId, params.initials, params.avatarColor, params.weeklyCapacityPoints, params.availableHoursPerWeek,
        JSON.stringify(params.skills), JSON.stringify(params.responsibilities), 95, 0,
        params.active === false ? 0 : 1, 0, params.mustChangePassword ? 1 : 0
      );
      const insRole = this.db.prepare('INSERT OR IGNORE INTO user_roles (user_id, role_id, assigned_by, assigned_at, scope_department_ids_json) VALUES (?, ?, ?, ?, ?)');
      for (const rid of roleIds) insRole.run(params.id, rid, 'user_create', ts, '[]');
    });
    return this.getUsers().find((u) => u.id === params.id)!;
  }

  public updateUserOrg(
    userId: string,
    patch: {
      name?: string; title?: string; departmentId?: string;
      secondaryDepartmentIds?: string[]; directManagerId?: string | null; employmentType?: EmploymentType;
      roleId?: string; roleIds?: string[]; active?: boolean;
    },
    assignedBy = 'system'
  ): User | null {
    const existing = this.getUsers().find((u) => u.id === userId);
    if (!existing) return null;
    const nextName = patch.name ?? existing.name;
    const nextDept = patch.departmentId ?? existing.departmentId;
    const nextSecondaryDeptIds = patch.secondaryDepartmentIds !== undefined
      ? Array.from(new Set(patch.secondaryDepartmentIds.map((id) => String(id).trim()).filter((id) => id && id !== nextDept)))
      : (existing.secondaryDepartmentIds || []).filter((id) => id !== nextDept);
    const nextDirectManagerId = patch.directManagerId !== undefined
      ? (patch.directManagerId ? String(patch.directManagerId).trim() : null)
      : (existing.directManagerId ?? null);
    const nextEmploymentType: EmploymentType = patch.employmentType !== undefined
      ? (patch.employmentType === 'external' ? 'external' : 'internal')
      : (existing.employmentType || 'internal');
    const nextRoleIds = patch.roleIds && patch.roleIds.length > 0
      ? Array.from(new Set(patch.roleIds.map((id) => String(id).trim()).filter(Boolean)))
      : patch.roleId
        ? [patch.roleId]
        : (existing.roleIds && existing.roleIds.length > 0 ? existing.roleIds : [existing.roleId]);
    const primaryRoleId = nextRoleIds[0] || existing.roleId;
    const existingGrantsMap = new Map((existing.roleGrants || []).map((g) => [g.roleId, g]));
    const ts = nowTimestamp();
    this.inTx(() => {
      this.db.prepare(
        `UPDATE users SET name = ?, initials = ?, title = ?, department_id = ?, secondary_department_ids_json = ?,
         direct_manager_id = ?, employment_type = ?, role_id = ?, active = ? WHERE id = ?`
      ).run(
        nextName, nextName.trim().slice(0, 1) || existing.initials, patch.title ?? existing.title,
        nextDept, JSON.stringify(nextSecondaryDeptIds), nextDirectManagerId, nextEmploymentType,
        primaryRoleId, (patch.active ?? existing.active) ? 1 : 0, userId
      );
      if (patch.roleIds !== undefined || patch.roleId !== undefined) {
        this.db.prepare('DELETE FROM user_roles WHERE user_id = ?').run(userId);
        const ins = this.db.prepare(
          'INSERT OR IGNORE INTO user_roles (user_id, role_id, assigned_by, assigned_at, expires_at, scope_department_ids_json) VALUES (?, ?, ?, ?, ?, ?)'
        );
        for (const rid of nextRoleIds) {
          const prev = existingGrantsMap.get(rid);
          ins.run(userId, rid, assignedBy, ts, prev?.expiresAt ?? null, JSON.stringify(prev?.scopeDepartmentIds || []));
        }
      }
    });
    return this.getUsers().find((u) => u.id === userId) || null;
  }

  public deleteUser(userId: string): boolean {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    this.db.prepare('DELETE FROM project_members WHERE user_id = ?').run(userId);
    this.db.prepare('DELETE FROM permission_delegations WHERE delegator_user_id = ? OR delegate_user_id = ?').run(userId, userId);
    this.db.prepare('DELETE FROM delegated_sub_admins WHERE user_id = ?').run(userId);
    this.db.prepare("DELETE FROM resource_access_rules WHERE subject_type = 'user' AND subject_id = ?").run(userId);
    this.db.prepare('UPDATE users SET direct_manager_id = NULL WHERE direct_manager_id = ?').run(userId);
    this.db.prepare('DELETE FROM user_roles WHERE user_id = ?').run(userId);
    return Number(this.db.prepare('DELETE FROM users WHERE id = ?').run(userId).changes || 0) > 0;
  }

  public getAgentDistilledRules(): AgentDistilledRule[] {
    return (this.db.prepare('SELECT * FROM agent_distilled_rules ORDER BY updated_at DESC, id ASC').all() as SqlRow[]).map((r) => ({
      id: String(r.id), title: String(r.title), targetAgent: String(r.target_agent), condition: String(r.condition_text),
      action: String(r.action_text), confidence: Number(r.confidence ?? 90), hitCount: Number(r.hit_count ?? 0),
      status: String(r.status) as AgentDistilledRule['status'], version: String(r.version ?? 'v1.0'),
      sourceRef: optStr(r.source_ref), sourceSampleId: optStr(r.source_sample_id),
      createdBy: r.created_by ? String(r.created_by) : 'system', updatedAt: optStr(r.updated_at),
    }));
  }

  public upsertAgentDistilledRule(rule: AgentDistilledRule): AgentDistilledRule {
    const updatedAt = rule.updatedAt || nowTimestamp();
    this.upsertConflict(
      'agent_distilled_rules',
      ['id', 'title', 'target_agent', 'condition_text', 'action_text', 'confidence', 'hit_count', 'status', 'version', 'source_ref', 'source_sample_id', 'created_by', 'updated_at'],
      [
        rule.id, rule.title, rule.targetAgent, rule.condition, rule.action,
        Math.max(0, Math.min(100, Math.round(Number(rule.confidence) || 90))),
        Math.max(0, Math.round(Number(rule.hitCount) || 0)),
        rule.status, rule.version || 'v1.0', rule.sourceRef ?? null, rule.sourceSampleId ?? null, rule.createdBy || 'system', updatedAt,
      ],
      'id'
    );
    return { ...rule, updatedAt };
  }

  public deleteAgentDistilledRule(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM agent_distilled_rules WHERE id = ?').run(id).changes || 0) > 0;
  }

  public getExtensionConfig(key: ExtensionConfigKey): { configKey: ExtensionConfigKey; config: Record<string, unknown>; updatedBy: string; updatedAt: string } | null {
    const r = this.db.prepare('SELECT config_key, config_json, updated_by, updated_at FROM system_extension_configs WHERE config_key = ?').get(key) as SqlRow | undefined;
    if (!r) return null;
    return {
      configKey: String(r.config_key) as ExtensionConfigKey,
      config: parseJson<Record<string, unknown>>(r.config_json, {}),
      updatedBy: String(r.updated_by), updatedAt: String(r.updated_at),
    };
  }

  public upsertExtensionConfig(key: ExtensionConfigKey, config: Record<string, unknown>, updatedBy: string) {
    const updatedAt = nowTimestamp();
    this.upsertConflict('system_extension_configs', ['config_key', 'config_json', 'updated_by', 'updated_at'], [key, JSON.stringify(config), updatedBy, updatedAt], 'config_key');
    return { configKey: key, config, updatedBy, updatedAt };
  }

  public getTencentMeetingConfig(): TencentMeetingConfig {
    const r = this.db.prepare(
      `SELECT enabled, api_base_url, app_id, sdk_id, default_operator_id, operator_id_type,
              default_lookback_days, auto_pull_on_webhook, auto_analyze_on_sync, updated_by, updated_at
       FROM tencent_meeting_configs WHERE id = 'default'`
    ).get() as SqlRow | undefined;
    if (!r) {
      return {
        enabled: true, apiBaseUrl: 'https://api.meeting.qq.com', appId: '', sdkId: '', defaultOperatorId: '',
        operatorIdType: 1, defaultLookbackDays: 14, autoPullOnWebhook: true, autoAnalyzeOnSync: true,
        updatedBy: 'system', updatedAt: nowTimestamp(),
      };
    }
    const opType = Number(r.operator_id_type);
    return {
      enabled: Number(r.enabled) !== 0, apiBaseUrl: String(r.api_base_url || 'https://api.meeting.qq.com'),
      appId: String(r.app_id || ''), sdkId: String(r.sdk_id || ''), defaultOperatorId: String(r.default_operator_id || ''),
      operatorIdType: opType === 2 ? 2 : opType === 3 ? 3 : 1,
      defaultLookbackDays: Math.min(31, Math.max(1, Number(r.default_lookback_days) || 14)),
      autoPullOnWebhook: Number(r.auto_pull_on_webhook) !== 0, autoAnalyzeOnSync: Number(r.auto_analyze_on_sync) !== 0,
      updatedBy: String(r.updated_by || 'system'), updatedAt: String(r.updated_at || nowTimestamp()),
    };
  }

  public upsertTencentMeetingConfig(input: Omit<TencentMeetingConfig, 'updatedBy' | 'updatedAt'>, updatedBy: string): TencentMeetingConfig {
    const updatedAt = nowTimestamp();
    const lookback = Math.min(31, Math.max(1, Math.round(Number(input.defaultLookbackDays) || 14)));
    const opType: 1 | 2 | 3 = input.operatorIdType === 2 ? 2 : input.operatorIdType === 3 ? 3 : 1;
    const apiBaseUrl = (input.apiBaseUrl || 'https://api.meeting.qq.com').trim().replace(/\/+$/, '');
    this.upsertConflict(
      'tencent_meeting_configs',
      ['id', 'enabled', 'api_base_url', 'app_id', 'sdk_id', 'default_operator_id', 'operator_id_type', 'default_lookback_days', 'auto_pull_on_webhook', 'auto_analyze_on_sync', 'updated_by', 'updated_at'],
      ['default', input.enabled ? 1 : 0, apiBaseUrl, input.appId.trim(), input.sdkId.trim(), input.defaultOperatorId.trim(), opType, lookback, input.autoPullOnWebhook ? 1 : 0, input.autoAnalyzeOnSync ? 1 : 0, updatedBy, updatedAt],
      'id'
    );
    return this.getTencentMeetingConfig();
  }

  public getWeaverOaConfig(): WeaverOaConfig {
    const r = this.db.prepare(
      `SELECT enabled, api_base_url, app_id, default_user_id, rsa_encoding, pa_service_body_format,
              token_ttl_seconds, skip_session, send_spk_header, strict_user_mapping,
              auto_ingest_todos, auto_analyze_on_sync, updated_by, updated_at
       FROM weaver_oa_configs WHERE id = 'default'`
    ).get() as SqlRow | undefined;
    if (!r) {
      return {
        enabled: true, apiBaseUrl: '', appId: '', defaultUserId: '1', rsaEncoding: 'hex',
        paServiceBodyFormat: 'form',
        tokenTtlSeconds: 1800, skipSession: true, sendSpkHeader: false, strictUserMapping: false,
        autoIngestTodos: false, autoAnalyzeOnSync: false,
        updatedBy: 'system', updatedAt: nowTimestamp(),
      };
    }
    const enc: WeaverRsaEncoding = String(r.rsa_encoding) === 'base64' ? 'base64' : 'hex';
    const bodyFmt = String(r.pa_service_body_format) === 'json' ? 'json' : 'form';
    return {
      enabled: Number(r.enabled) !== 0,
      apiBaseUrl: String(r.api_base_url || ''),
      appId: String(r.app_id || ''),
      defaultUserId: String(r.default_user_id || '1'),
      rsaEncoding: enc,
      paServiceBodyFormat: bodyFmt,
      tokenTtlSeconds: Math.min(86400, Math.max(300, Number(r.token_ttl_seconds) || 1800)),
      skipSession: Number(r.skip_session) !== 0,
      sendSpkHeader: Number(r.send_spk_header) !== 0,
      strictUserMapping: Number(r.strict_user_mapping) !== 0,
      autoIngestTodos: Number(r.auto_ingest_todos) !== 0,
      autoAnalyzeOnSync: Number(r.auto_analyze_on_sync) !== 0,
      updatedBy: String(r.updated_by || 'system'),
      updatedAt: String(r.updated_at || nowTimestamp()),
    };
  }

  public upsertWeaverOaConfig(input: Omit<WeaverOaConfig, 'updatedBy' | 'updatedAt'>, updatedBy: string): WeaverOaConfig {
    const updatedAt = nowTimestamp();
    const apiBaseUrl = (input.apiBaseUrl || '').trim().replace(/\/+$/, '');
    const enc: WeaverRsaEncoding = input.rsaEncoding === 'base64' ? 'base64' : 'hex';
    const bodyFmt = input.paServiceBodyFormat === 'json' ? 'json' : 'form';
    const ttl = Math.min(86400, Math.max(300, Math.round(Number(input.tokenTtlSeconds) || 1800)));
    this.upsertConflict(
      'weaver_oa_configs',
      [
        'id', 'enabled', 'api_base_url', 'app_id', 'default_user_id', 'rsa_encoding', 'pa_service_body_format',
        'token_ttl_seconds', 'skip_session', 'send_spk_header', 'strict_user_mapping',
        'auto_ingest_todos', 'auto_analyze_on_sync', 'updated_by', 'updated_at',
      ],
      [
        'default', input.enabled ? 1 : 0, apiBaseUrl, input.appId.trim(),
        (input.defaultUserId || '1').trim() || '1', enc, bodyFmt, ttl,
        input.skipSession ? 1 : 0, input.sendSpkHeader ? 1 : 0, input.strictUserMapping ? 1 : 0,
        input.autoIngestTodos ? 1 : 0, input.autoAnalyzeOnSync ? 1 : 0, updatedBy, updatedAt,
      ],
      'id'
    );
    return this.getWeaverOaConfig();
  }

  public getWeaverAuthState(cacheKey: string): {
    cacheKey: string;
    cpkPublicB64: string;
    spkEnc: string;
    secritEnc: string;
    tokenEnc: string;
    tokenExpiresAtMs: number;
    keyMode: 'env_key' | 'ephemeral_key';
    source: 'env_preregistered' | 'fresh_regist';
    updatedAt: string;
  } | null {
    const r = this.db.prepare(
      `SELECT cache_key, cpk_public_b64, spk_enc, secrit_enc, token_enc, token_expires_at_ms, key_mode, source, updated_at
       FROM weaver_oa_auth_state WHERE cache_key = ?`
    ).get(cacheKey) as SqlRow | undefined;
    if (!r) return null;
    return {
      cacheKey: String(r.cache_key),
      cpkPublicB64: String(r.cpk_public_b64 || ''),
      spkEnc: String(r.spk_enc || ''),
      secritEnc: String(r.secrit_enc || ''),
      tokenEnc: String(r.token_enc || ''),
      tokenExpiresAtMs: Number(r.token_expires_at_ms) || 0,
      keyMode: String(r.key_mode) === 'env_key' ? 'env_key' : 'ephemeral_key',
      source: String(r.source) === 'env_preregistered' ? 'env_preregistered' : 'fresh_regist',
      updatedAt: String(r.updated_at || nowTimestamp()),
    };
  }

  public upsertWeaverAuthState(state: {
    cacheKey: string;
    cpkPublicB64: string;
    spkEnc: string;
    secritEnc: string;
    tokenEnc: string;
    tokenExpiresAtMs: number;
    keyMode: 'env_key' | 'ephemeral_key';
    source: 'env_preregistered' | 'fresh_regist';
  }): void {
    this.upsertConflict(
      'weaver_oa_auth_state',
      ['cache_key', 'cpk_public_b64', 'spk_enc', 'secrit_enc', 'token_enc', 'token_expires_at_ms', 'key_mode', 'source', 'updated_at'],
      [state.cacheKey, state.cpkPublicB64, state.spkEnc, state.secritEnc, state.tokenEnc, Math.round(state.tokenExpiresAtMs), state.keyMode, state.source, nowTimestamp()],
      'cache_key'
    );
  }

  public deleteWeaverAuthState(cacheKey?: string): void {
    if (cacheKey) {
      this.db.prepare('DELETE FROM weaver_oa_auth_state WHERE cache_key = ?').run(cacheKey);
    } else {
      this.db.prepare('DELETE FROM weaver_oa_auth_state').run();
    }
  }

  private mapWeaverUserMappingRow(r: SqlRow): WeaverUserMapping {
    return {
      haflowUserId: String(r.haflow_user_id),
      e9UserId: String(r.e9_user_id),
      e9Workcode: String(r.e9_workcode || ''),
      e9LoginId: String(r.e9_login_id || ''),
      e9UserName: String(r.e9_user_name || ''),
      departmentName: String(r.department_name || ''),
      active: Number(r.active) !== 0,
      updatedBy: String(r.updated_by || 'system'),
      updatedAt: String(r.updated_at || nowTimestamp()),
    };
  }

  public listWeaverUserMappings(): WeaverUserMapping[] {
    const rows = this.db.prepare('SELECT * FROM weaver_oa_user_mappings ORDER BY updated_at DESC').all() as SqlRow[];
    return rows.map((r) => this.mapWeaverUserMappingRow(r));
  }

  public findWeaverUserMappingByHaflowUserId(haflowUserId: string): WeaverUserMapping | null {
    const r = this.db.prepare(
      'SELECT * FROM weaver_oa_user_mappings WHERE haflow_user_id = ? AND active = 1'
    ).get(haflowUserId) as SqlRow | undefined;
    return r ? this.mapWeaverUserMappingRow(r) : null;
  }

  public findWeaverUserMappingByE9Identity(q: {
    e9UserId?: string;
    workcode?: string;
    loginId?: string;
  }): WeaverUserMapping | null {
    if (q.e9UserId) {
      const r = this.db.prepare('SELECT * FROM weaver_oa_user_mappings WHERE e9_user_id = ? AND active = 1 LIMIT 1').get(q.e9UserId) as SqlRow | undefined;
      if (r) return this.mapWeaverUserMappingRow(r);
    }
    if (q.workcode) {
      const r = this.db.prepare('SELECT * FROM weaver_oa_user_mappings WHERE e9_workcode = ? AND active = 1 LIMIT 1').get(q.workcode) as SqlRow | undefined;
      if (r) return this.mapWeaverUserMappingRow(r);
    }
    if (q.loginId) {
      const r = this.db.prepare('SELECT * FROM weaver_oa_user_mappings WHERE lower(e9_login_id) = lower(?) AND active = 1 LIMIT 1').get(q.loginId) as SqlRow | undefined;
      if (r) return this.mapWeaverUserMappingRow(r);
    }
    return null;
  }

  public upsertWeaverUserMapping(
    input: Omit<WeaverUserMapping, 'updatedBy' | 'updatedAt'>,
    updatedBy: string
  ): WeaverUserMapping {
    const updatedAt = nowTimestamp();
    this.upsertConflict(
      'weaver_oa_user_mappings',
      ['haflow_user_id', 'e9_user_id', 'e9_workcode', 'e9_login_id', 'e9_user_name', 'department_name', 'active', 'updated_by', 'updated_at'],
      [
        input.haflowUserId.trim(),
        input.e9UserId.trim(),
        (input.e9Workcode || '').trim(),
        (input.e9LoginId || '').trim(),
        (input.e9UserName || '').trim(),
        (input.departmentName || '').trim(),
        input.active ? 1 : 0,
        updatedBy,
        updatedAt,
      ],
      'haflow_user_id'
    );
    const saved = this.db.prepare('SELECT * FROM weaver_oa_user_mappings WHERE haflow_user_id = ?').get(input.haflowUserId.trim()) as SqlRow;
    return this.mapWeaverUserMappingRow(saved);
  }

  public deleteWeaverUserMapping(haflowUserId: string): boolean {
    const info = this.db.prepare('DELETE FROM weaver_oa_user_mappings WHERE haflow_user_id = ?').run(haflowUserId.trim());
    return Number(info.changes || 0) > 0;
  }

  private mapWeaverFieldMappingRow(r: SqlRow): WeaverFieldMappingProfile {
    const safeJson = <T>(raw: unknown, fallback: T): T => {
      try {
        return JSON.parse(String(raw || '')) as T;
      } catch {
        return fallback;
      }
    };
    const fk = String(r.form_kind || 'generic');
    const formKind: WeaverFieldMappingProfile['formKind'] =
      fk === 'employee_expense' || fk === 'expense_payment' ? fk : 'generic';
    return {
      workflowId: String(r.workflow_id),
      workflowName: String(r.workflow_name || ''),
      processCode: String(r.process_code || ''),
      formKind,
      fieldMap: safeJson<Record<string, string>>(r.field_map_json, {}),
      detailTables: safeJson<Record<string, string>>(r.detail_tables_json, {}),
      attachmentFieldIds: safeJson<string[]>(r.attachment_field_ids_json, []),
      remarkFieldId: String(r.remark_field_id || 'remark'),
      formId: String(r.form_id || ''),
      isBill: String(r.is_bill || ''),
      clonedFromWorkflowId: String(r.cloned_from_workflow_id || ''),
      updatedBy: String(r.updated_by || 'system'),
      updatedAt: String(r.updated_at || nowTimestamp()),
    };
  }

  public listWeaverFieldMappings(): WeaverFieldMappingProfile[] {
    const rows = this.db.prepare('SELECT * FROM weaver_oa_field_mappings ORDER BY updated_at DESC').all() as SqlRow[];
    return rows.map((r) => this.mapWeaverFieldMappingRow(r));
  }

  public getWeaverFieldMapping(workflowId: string): WeaverFieldMappingProfile | null {
    const r = this.db.prepare('SELECT * FROM weaver_oa_field_mappings WHERE workflow_id = ?').get(workflowId.trim()) as SqlRow | undefined;
    return r ? this.mapWeaverFieldMappingRow(r) : null;
  }

  public findWeaverFieldMappingByFormId(formId: string, isBill?: string): WeaverFieldMappingProfile | null {
    const cleanFormId = String(formId || '').trim();
    if (!cleanFormId) return null;
    const cleanIsBill = String(isBill ?? '').trim();
    if (cleanIsBill) {
      const exact = this.db
        .prepare(
          'SELECT * FROM weaver_oa_field_mappings WHERE form_id = ? AND (is_bill = ? OR is_bill = \'\') ORDER BY CASE WHEN is_bill = ? THEN 0 ELSE 1 END, updated_at DESC LIMIT 1'
        )
        .get(cleanFormId, cleanIsBill, cleanIsBill) as SqlRow | undefined;
      if (exact) return this.mapWeaverFieldMappingRow(exact);
    }
    const row = this.db
      .prepare('SELECT * FROM weaver_oa_field_mappings WHERE form_id = ? ORDER BY updated_at DESC LIMIT 1')
      .get(cleanFormId) as SqlRow | undefined;
    return row ? this.mapWeaverFieldMappingRow(row) : null;
  }

  public upsertWeaverFieldMapping(
    input: Omit<WeaverFieldMappingProfile, 'updatedBy' | 'updatedAt'>,
    updatedBy: string
  ): WeaverFieldMappingProfile {
    const updatedAt = nowTimestamp();
    this.upsertConflict(
      'weaver_oa_field_mappings',
      [
        'workflow_id',
        'workflow_name',
        'process_code',
        'form_kind',
        'field_map_json',
        'detail_tables_json',
        'attachment_field_ids_json',
        'remark_field_id',
        'form_id',
        'is_bill',
        'cloned_from_workflow_id',
        'updated_by',
        'updated_at',
      ],
      [
        input.workflowId.trim(),
        (input.workflowName || '').trim(),
        (input.processCode || '').trim(),
        input.formKind,
        JSON.stringify(input.fieldMap || {}),
        JSON.stringify(input.detailTables || {}),
        JSON.stringify(Array.isArray(input.attachmentFieldIds) ? input.attachmentFieldIds : []),
        (input.remarkFieldId || 'remark').trim() || 'remark',
        (input.formId || '').trim(),
        (input.isBill || '').trim(),
        (input.clonedFromWorkflowId || '').trim(),
        updatedBy,
        updatedAt,
      ],
      'workflow_id'
    );
    return this.getWeaverFieldMapping(input.workflowId.trim())!;
  }

  public deleteWeaverFieldMapping(workflowId: string): boolean {
    const info = this.db.prepare('DELETE FROM weaver_oa_field_mappings WHERE workflow_id = ?').run(workflowId.trim());
    return Number(info.changes || 0) > 0;
  }

  /**
   * Atomically records a webhook/SSO replay nonce. Returns false if the nonce was already seen and unexpired.
   */
  public consumeWeaverWebhookNonce(nonceHash: string, sourceCode = 'weaver-oa', ttlMs = 10 * 60 * 1000): boolean {
    const nowMs = Date.now();
    this.db.prepare('DELETE FROM weaver_webhook_nonces WHERE expires_at_ms <= ?').run(nowMs);
    const info = this.db.prepare(
      'INSERT OR IGNORE INTO weaver_webhook_nonces (nonce_hash, source_code, expires_at_ms, created_at) VALUES (?, ?, ?, ?)'
    ).run(nonceHash, sourceCode, nowMs + Math.max(60_000, ttlMs), nowTimestamp());
    return Number(info.changes || 0) > 0;
  }

  // ---- Leader Personal Approval Agent Persistence ----

  public getPersonalApprovalProfile(userId: string): PersonalApprovalProfile | null {
    return this.cachedRead(`personal_approval_profile:${userId}`, () => {
      const r = this.db.prepare('SELECT * FROM personal_approval_profiles WHERE user_id = ?').get(userId) as SqlRow | undefined;
      if (!r) return null;
      const mode = String(r.autonomy_mode || 'batch_confirm');
      const fallback = String(r.fallback_decision || 'must_review');
      return {
        userId: String(r.user_id), enabled: Number(r.enabled) !== 0, agentName: String(r.agent_name || '我的审批代理'),
        autonomyMode:
          mode === 'suggest_only' || mode === 'delegated_auto'
            ? mode
            : 'batch_confirm',
        plainLanguagePreferences: String(r.plain_language_preferences || ''),
        fallbackDecision: fallback === 'suggest_approve' || fallback === 'suggest_reject' ? fallback : 'must_review',
        autoApproveMaxAmountWan: Number.isFinite(Number(r.auto_approve_max_amount_wan)) ? Number(r.auto_approve_max_amount_wan) : 5,
        requireEvidenceForAcceptance: Number(r.require_evidence_for_acceptance) !== 0,
        defaultApproveNote: String(r.default_approve_note || '已按个人审批标准复核通过'),
        defaultRejectNote: String(r.default_reject_note || '暂不符合审批要求，请补充材料后重新提交'),
        updatedAt: String(r.updated_at || nowTimestamp()),
      };
    });
  }

  public upsertPersonalApprovalProfile(profile: PersonalApprovalProfile): PersonalApprovalProfile {
    this.upsertConflict(
      'personal_approval_profiles',
      ['user_id', 'enabled', 'agent_name', 'autonomy_mode', 'plain_language_preferences', 'fallback_decision', 'auto_approve_max_amount_wan', 'require_evidence_for_acceptance', 'default_approve_note', 'default_reject_note', 'updated_at'],
      [profile.userId, profile.enabled ? 1 : 0, profile.agentName, profile.autonomyMode, profile.plainLanguagePreferences, profile.fallbackDecision, profile.autoApproveMaxAmountWan, profile.requireEvidenceForAcceptance ? 1 : 0, profile.defaultApproveNote, profile.defaultRejectNote, profile.updatedAt || nowTimestamp()],
      'user_id'
    );
    return this.getPersonalApprovalProfile(profile.userId)!;
  }

  public getPersonalApprovalRules(userId: string): PersonalApprovalRule[] {
    return this.cachedRead(`personal_approval_rules:${userId}`, () =>
      (this.db.prepare('SELECT * FROM personal_approval_rules WHERE user_id = ? ORDER BY priority ASC, created_at ASC, id ASC').all(userId) as SqlRow[]).map((r) => this.mapPersonalApprovalRuleRow(r))
    ).slice();
  }

  public getPersonalApprovalRuleById(id: string): PersonalApprovalRule | null {
    const r = this.db.prepare('SELECT * FROM personal_approval_rules WHERE id = ?').get(id) as SqlRow | undefined;
    return r ? this.mapPersonalApprovalRuleRow(r) : null;
  }

  private mapPersonalApprovalRuleRow(r: SqlRow): PersonalApprovalRule {
    const parsed = parseJson<unknown>(r.conditions_json, {});
    const conditions: PersonalApprovalRuleConditions = parsed && typeof parsed === 'object' ? (parsed as PersonalApprovalRuleConditions) : {};
    const dec = String(r.decision || 'must_review');
    const rawOrigin = String(r.source_origin || 'manual');
    return {
      id: String(r.id), userId: String(r.user_id), name: String(r.name || ''), description: String(r.description || ''),
      enabled: Number(r.enabled) !== 0, priority: Number(r.priority) || 50,
      decision: (dec === 'suggest_approve' || dec === 'suggest_reject' ? dec : 'must_review') as PersonalApprovalDecision,
      conditions, suggestedNote: String(r.suggested_note || ''), hitCount: Number(r.hit_count) || 0,
      lastHitAt: r.last_hit_at ? String(r.last_hit_at) : null,
      sourceOrigin: (rawOrigin === 'default_template' || rawOrigin === 'distilled' || rawOrigin === 'ai_compiled' ? rawOrigin : 'manual') as PersonalApprovalRuleOrigin,
      createdAt: String(r.created_at || nowTimestamp()), updatedAt: String(r.updated_at || nowTimestamp()),
    };
  }

  public upsertPersonalApprovalRule(rule: PersonalApprovalRule): PersonalApprovalRule {
    this.upsertConflict(
      'personal_approval_rules',
      ['id', 'user_id', 'name', 'description', 'enabled', 'priority', 'decision', 'conditions_json', 'suggested_note', 'hit_count', 'last_hit_at', 'source_origin', 'created_at', 'updated_at'],
      [rule.id, rule.userId, rule.name, rule.description, rule.enabled ? 1 : 0, rule.priority, rule.decision, JSON.stringify(rule.conditions || {}), rule.suggestedNote, rule.hitCount, rule.lastHitAt, rule.sourceOrigin, rule.createdAt, rule.updatedAt],
      'id',
      ['user_id', 'created_at']
    );
    return this.getPersonalApprovalRuleById(rule.id)!;
  }

  public incrementPersonalApprovalRuleHit(ruleId: string, hitAt: string): void {
    this.db.prepare('UPDATE personal_approval_rules SET hit_count = hit_count + 1, last_hit_at = ? WHERE id = ?').run(hitAt, ruleId);
  }

  public batchIncrementPersonalApprovalRuleHits(countsByRuleId: Map<string, number>, hitAt: string): void {
    if (countsByRuleId.size === 0) return;
    this.inTx(() => {
      const stmt = this.db.prepare('UPDATE personal_approval_rules SET hit_count = hit_count + ?, last_hit_at = ? WHERE id = ?');
      for (const [ruleId, delta] of countsByRuleId.entries()) {
        if (delta > 0) stmt.run(delta, hitAt, ruleId);
      }
    });
  }

  public deletePersonalApprovalRule(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM personal_approval_rules WHERE id = ?').run(id).changes) > 0;
  }

  public savePersonalApprovalReviews(
    userId: string,
    reviews: Array<{
      targetKey: string; targetKind: string; targetId: string; decision: PersonalApprovalDecision;
      engineSource: 'rule' | 'llm_preference' | 'fallback'; matchedRuleId: string | null; matchedRuleName: string | null;
      reason: string; suggestedNote: string; confidence: number; riskFlags: string[];
      extractedAmountWan: number | null; reviewedAt: string;
    }>
  ): void {
    if (reviews.length === 0) return;
    this.inTx(() => {
      const stmt = this.db.prepare(
        `INSERT INTO personal_approval_reviews (
           user_id, target_key, target_kind, target_id, decision, engine_source,
           matched_rule_id, matched_rule_name, reason, suggested_note, confidence,
           risk_flags_json, extracted_amount_wan, reviewed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, target_key) DO UPDATE SET
           target_kind = excluded.target_kind, target_id = excluded.target_id, decision = excluded.decision,
           engine_source = excluded.engine_source, matched_rule_id = excluded.matched_rule_id,
           matched_rule_name = excluded.matched_rule_name, reason = excluded.reason,
           suggested_note = excluded.suggested_note, confidence = excluded.confidence,
           risk_flags_json = excluded.risk_flags_json, extracted_amount_wan = excluded.extracted_amount_wan,
           reviewed_at = excluded.reviewed_at`
      );
      for (const rv of reviews) {
        stmt.run(
          userId, rv.targetKey, rv.targetKind, rv.targetId, rv.decision, rv.engineSource, rv.matchedRuleId,
          rv.matchedRuleName, rv.reason, rv.suggestedNote, rv.confidence, JSON.stringify(rv.riskFlags || []),
          rv.extractedAmountWan, rv.reviewedAt
        );
      }
    });
  }

  public getPersonalApprovalReviews(userId: string) {
    type ReviewVal = {
      decision: PersonalApprovalDecision; engineSource: 'rule' | 'llm_preference' | 'fallback';
      matchedRuleId: string | null; matchedRuleName: string | null; reason: string; suggestedNote: string;
      confidence: number; riskFlags: string[]; extractedAmountWan: number | null; reviewedAt: string;
    };
    const map = new Map<string, ReviewVal>();
    for (const r of this.db.prepare('SELECT * FROM personal_approval_reviews WHERE user_id = ?').all(userId) as SqlRow[]) {
      const dec = String(r.decision || 'must_review');
      const src = String(r.engine_source || 'fallback');
      const parsedFlags = parseJson<unknown>(r.risk_flags_json, []);
      map.set(String(r.target_key), {
        decision: dec === 'suggest_approve' || dec === 'suggest_reject' ? dec : 'must_review',
        engineSource: src === 'rule' || src === 'llm_preference' ? src : 'fallback',
        matchedRuleId: r.matched_rule_id ? String(r.matched_rule_id) : null,
        matchedRuleName: r.matched_rule_name ? String(r.matched_rule_name) : null,
        reason: String(r.reason || ''), suggestedNote: String(r.suggested_note || ''),
        confidence: Number(r.confidence) || 0.85,
        riskFlags: Array.isArray(parsedFlags) ? parsedFlags.map(String) : [],
        extractedAmountWan: r.extracted_amount_wan !== null && r.extracted_amount_wan !== undefined ? Number(r.extracted_amount_wan) : null,
        reviewedAt: String(r.reviewed_at || ''),
      });
    }
    return map;
  }

  // ---- Embed Pre-Review Ledger & Feedback ----

  private mapEmbedPreReviewLedgerRow(r: SqlRow): EmbedPreReviewLedgerEntry {
    const rawDecision = String(r.decision || 'must_review');
    const decision: PersonalApprovalDecision =
      rawDecision === 'suggest_approve' || rawDecision === 'suggest_reject' ? rawDecision : 'must_review';
    const rawAction = r.feedback_action ? String(r.feedback_action) : '';
    const feedbackAction: EmbedPreReviewFeedbackAction | null =
      rawAction === 'adopted_direct' || rawAction === 'adopted_edited' || rawAction === 'ignored'
        ? rawAction
        : null;
    const parsedFlags = parseJson<unknown>(r.risk_flags_json, []);
    const parsedRules = parseJson<unknown>(r.matched_rule_ids_json, []);
    return {
      id: String(r.id),
      userId: String(r.user_id),
      sourceSystem: String(r.source_system || '泛微OA'),
      externalId: String(r.external_id || ''),
      title: String(r.title || ''),
      processType: String(r.process_type || ''),
      amountWan: r.amount !== null && r.amount !== undefined ? Number(r.amount) : null,
      decision,
      confidence: Number(r.confidence) || 0,
      riskFlags: Array.isArray(parsedFlags) ? parsedFlags.map(String) : [],
      matchedRuleIds: Array.isArray(parsedRules) ? parsedRules.map(String) : [],
      knowledgeRefsCount: Number(r.knowledge_refs_count) || 0,
      suggestedNote: String(r.suggested_note || ''),
      reason: String(r.reason || ''),
      feedbackAction,
      finalOpinion: r.final_opinion !== null && r.final_opinion !== undefined ? String(r.final_opinion) : null,
      feedbackAt: r.feedback_at ? String(r.feedback_at) : null,
      distilledRuleId: r.distilled_rule_id ? String(r.distilled_rule_id) : null,
      snapshotHash: r.snapshot_hash ? String(r.snapshot_hash) : '',
      snapshotVersion: r.snapshot_version ? String(r.snapshot_version) : '',
      snapshotPayloadJson: r.snapshot_payload_json ? String(r.snapshot_payload_json) : '',
      adoptedAttemptId: r.adopted_attempt_id ? String(r.adopted_attempt_id) : null,
      adoptedOpinionHash: r.adopted_opinion_hash ? String(r.adopted_opinion_hash) : null,
      adoptedRevision: Number.isFinite(Number(r.adopted_revision)) ? Number(r.adopted_revision) : 0,
      adoptedSeq: Number.isFinite(Number(r.adopted_seq)) ? Number(r.adopted_seq) : 0,
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }

  private resolveEmbedLedgerTable(kind: 'official' | 'demo' = 'official'): 'embed_prereview_ledger' | 'e9_demo_prereview_ledger' {
    return kind === 'demo' ? 'e9_demo_prereview_ledger' : 'embed_prereview_ledger';
  }

  public insertEmbedPreReviewLedger(
    entry: EmbedPreReviewLedgerEntry,
    tableKind: 'official' | 'demo' = 'official'
  ): EmbedPreReviewLedgerEntry {
    const table = this.resolveEmbedLedgerTable(tableKind);
    this.db
      .prepare(
        `INSERT INTO ${table} (
           id, user_id, source_system, external_id, title, process_type, amount,
           decision, confidence, risk_flags_json, matched_rule_ids_json, knowledge_refs_count,
           suggested_note, reason, feedback_action, final_opinion, feedback_at, distilled_rule_id,
           snapshot_hash, snapshot_version, snapshot_payload_json, adopted_attempt_id, adopted_opinion_hash,
           adopted_revision, adopted_seq, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.id,
        entry.userId,
        entry.sourceSystem,
        entry.externalId,
        entry.title,
        entry.processType,
        entry.amountWan,
        entry.decision,
        entry.confidence,
        JSON.stringify(entry.riskFlags || []),
        JSON.stringify(entry.matchedRuleIds || []),
        entry.knowledgeRefsCount,
        entry.suggestedNote,
        entry.reason,
        entry.feedbackAction,
        entry.finalOpinion,
        entry.feedbackAt,
        entry.distilledRuleId,
        entry.snapshotHash || '',
        entry.snapshotVersion || '',
        entry.snapshotPayloadJson || '',
        entry.adoptedAttemptId ?? null,
        entry.adoptedOpinionHash ?? null,
        entry.adoptedRevision ?? 0,
        entry.adoptedSeq ?? 0,
        entry.createdAt,
        entry.updatedAt
      );
    return entry;
  }

  public getEmbedPreReviewLedgerById(
    id: string,
    tableKind: 'official' | 'demo' = 'official'
  ): EmbedPreReviewLedgerEntry | null {
    const table = this.resolveEmbedLedgerTable(tableKind);
    const row = this.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as SqlRow | undefined;
    return row ? this.mapEmbedPreReviewLedgerRow(row) : null;
  }

  public updateEmbedPreReviewFeedback(params: {
    id: string;
    feedbackAction: EmbedPreReviewFeedbackAction;
    finalOpinion: string | null;
    feedbackAt: string;
    updatedAt: string;
    adoptedAttemptId?: string | null;
    adoptedOpinionHash?: string | null;
    adoptedRevision?: number;
    adoptedSeq?: number;
    tableKind?: 'official' | 'demo';
  }): EmbedPreReviewLedgerEntry | null {
    const tableKind = params.tableKind ?? 'official';
    const table = this.resolveEmbedLedgerTable(tableKind);
    this.db
      .prepare(
        `UPDATE ${table}
         SET feedback_action = ?, final_opinion = ?, feedback_at = ?, updated_at = ?,
             adopted_attempt_id = COALESCE(?, adopted_attempt_id),
             adopted_opinion_hash = COALESCE(?, adopted_opinion_hash),
             adopted_revision = COALESCE(?, adopted_revision),
             adopted_seq = COALESCE(?, adopted_seq)
         WHERE id = ?`
      )
      .run(
        params.feedbackAction,
        params.finalOpinion,
        params.feedbackAt,
        params.updatedAt,
        params.adoptedAttemptId ?? null,
        params.adoptedOpinionHash ?? null,
        params.adoptedRevision ?? null,
        params.adoptedSeq ?? null,
        params.id
      );
    return this.getEmbedPreReviewLedgerById(params.id, tableKind);
  }

  /**
   * Atomically updates embed_prereview_ledger feedback with SQLite-level optimistic/monotonic sequence guard.
   * Separates latest processed operation sequence (`adopted_seq`) from business content revision count (`adopted_revision`)
   * so reverting to an earlier opinion still advances `adopted_seq` and blocks delayed out-of-order requests.
   */
  public updateEmbedPreReviewFeedbackAtomic(params: {
    id: string;
    userId: string;
    feedbackAction: EmbedPreReviewFeedbackAction;
    finalOpinion: string | null;
    feedbackAt: string;
    updatedAt: string;
    adoptedAttemptId?: string | null;
    adoptedOpinionHash?: string | null;
    mode: 'monotonic_revision' | 'monotonic_seq_only' | 'first_adoption' | 'cas_increment' | 'ignore_if_unadopted';
    nextSeq?: number;
    expectedRevision?: number;
    tableKind?: 'official' | 'demo';
  }): { updated: boolean; entry: EmbedPreReviewLedgerEntry | null } {
    const tableKind = params.tableKind ?? 'official';
    const table = this.resolveEmbedLedgerTable(tableKind);
    let changes = 0;
    if (params.mode === 'monotonic_revision') {
      const nextSeq = Math.floor(Number(params.nextSeq ?? 0));
      const res = this.db
        .prepare(
          `UPDATE ${table}
           SET feedback_action = ?, final_opinion = ?, feedback_at = ?, updated_at = ?,
               adopted_attempt_id = COALESCE(?, adopted_attempt_id),
               adopted_opinion_hash = COALESCE(?, adopted_opinion_hash),
               adopted_revision = adopted_revision + 1,
               adopted_seq = ?
           WHERE id = ? AND user_id = ? AND adopted_seq < ?`
        )
        .run(
          params.feedbackAction,
          params.finalOpinion,
          params.feedbackAt,
          params.updatedAt,
          params.adoptedAttemptId ?? null,
          params.adoptedOpinionHash ?? null,
          nextSeq,
          params.id,
          params.userId,
          nextSeq
        );
      changes = Number(res.changes || 0);
    } else if (params.mode === 'monotonic_seq_only') {
      const nextSeq = Math.floor(Number(params.nextSeq ?? 0));
      const res = this.db
        .prepare(
          `UPDATE ${table}
           SET adopted_seq = ?,
               adopted_attempt_id = COALESCE(?, adopted_attempt_id),
               feedback_action = COALESCE(?, feedback_action),
               feedback_at = ?,
               updated_at = ?
           WHERE id = ? AND user_id = ? AND adopted_seq < ?`
        )
        .run(
          nextSeq,
          params.adoptedAttemptId ?? null,
          params.feedbackAction ?? null,
          params.feedbackAt,
          params.updatedAt,
          params.id,
          params.userId,
          nextSeq
        );
      changes = Number(res.changes || 0);
    } else if (params.mode === 'first_adoption') {
      const res = this.db
        .prepare(
          `UPDATE ${table}
           SET feedback_action = ?, final_opinion = ?, feedback_at = ?, updated_at = ?,
               adopted_attempt_id = COALESCE(?, adopted_attempt_id),
               adopted_opinion_hash = COALESCE(?, adopted_opinion_hash),
               adopted_revision = 1,
               adopted_seq = CASE WHEN adopted_seq < 1 THEN 1 ELSE adopted_seq END
           WHERE id = ? AND user_id = ?
             AND adopted_revision = 0
             AND adopted_seq = 0
             AND (feedback_action IS NULL OR feedback_action = 'ignored')`
        )
        .run(
          params.feedbackAction,
          params.finalOpinion,
          params.feedbackAt,
          params.updatedAt,
          params.adoptedAttemptId ?? null,
          params.adoptedOpinionHash ?? null,
          params.id,
          params.userId
        );
      changes = Number(res.changes || 0);
    } else if (params.mode === 'cas_increment') {
      const expectedRev = Math.floor(Number(params.expectedRevision ?? 0));
      const res = this.db
        .prepare(
          `UPDATE ${table}
           SET feedback_action = ?, final_opinion = ?, feedback_at = ?, updated_at = ?,
               adopted_attempt_id = COALESCE(?, adopted_attempt_id),
               adopted_opinion_hash = COALESCE(?, adopted_opinion_hash),
               adopted_revision = adopted_revision + 1,
               adopted_seq = adopted_seq + 1
           WHERE id = ? AND user_id = ? AND adopted_revision = ?`
        )
        .run(
          params.feedbackAction,
          params.finalOpinion,
          params.feedbackAt,
          params.updatedAt,
          params.adoptedAttemptId ?? null,
          params.adoptedOpinionHash ?? null,
          params.id,
          params.userId,
          expectedRev
        );
      changes = Number(res.changes || 0);
    } else {
      const res = this.db
        .prepare(
          `UPDATE ${table}
           SET feedback_action = ?, final_opinion = ?, feedback_at = ?, updated_at = ?
           WHERE id = ? AND user_id = ?
             AND adopted_revision = 0
             AND adopted_seq = 0
             AND (feedback_action IS NULL OR feedback_action = 'ignored')`
        )
        .run(
          params.feedbackAction,
          params.finalOpinion,
          params.feedbackAt,
          params.updatedAt,
          params.id,
          params.userId
        );
      changes = Number(res.changes || 0);
    }
    return {
      updated: changes > 0,
      entry: this.getEmbedPreReviewLedgerById(params.id, tableKind),
    };
  }

  public markEmbedPreReviewDistilled(params: {
    id: string;
    ruleId: string;
    updatedAt: string;
  }): EmbedPreReviewLedgerEntry | null {
    this.db
      .prepare(
        `UPDATE embed_prereview_ledger
         SET distilled_rule_id = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(params.ruleId, params.updatedAt, params.id);
    return this.getEmbedPreReviewLedgerById(params.id);
  }

  public listEmbedPreReviewLedger(opts: {
    userId?: string;
    decision?: PersonalApprovalDecision;
    feedbackAction?: EmbedPreReviewFeedbackAction | 'pending';
    limit?: number;
    tableKind?: 'official' | 'demo';
  } = {}): EmbedPreReviewLedgerEntry[] {
    const table = this.resolveEmbedLedgerTable(opts.tableKind ?? 'official');
    const clauses: string[] = [];
    const args: SqlVal[] = [];
    if (opts.userId) {
      clauses.push('user_id = ?');
      args.push(opts.userId);
    }
    if (opts.decision) {
      clauses.push('decision = ?');
      args.push(opts.decision);
    }
    if (opts.feedbackAction === 'pending') {
      clauses.push('feedback_action IS NULL');
    } else if (opts.feedbackAction) {
      clauses.push('feedback_action = ?');
      args.push(opts.feedbackAction);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(2000, Math.max(1, Math.floor(opts.limit ?? 200)));
    args.push(limit);
    const rows = this.db
      .prepare(`SELECT * FROM ${table} ${whereSql} ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(...args) as SqlRow[];
    return rows.map((r) => this.mapEmbedPreReviewLedgerRow(r));
  }

  // ---- Project Members & Users ----

  private getProjectMembersIndexCached(): {
    all: ProjectMember[];
    byProject: Map<string, ProjectMember[]>;
    byUser: Map<string, ProjectMember[]>;
    byPair: Map<string, ProjectMember>;
  } {
    return this.cachedRead('project_members_index', () => {
      const rows = this.db.prepare('SELECT * FROM project_members ORDER BY project_id ASC, created_at ASC, id ASC').all() as SqlRow[];
      const all = rows.map(mapProjectMemberRow);
      const byProject = new Map<string, ProjectMember[]>();
      const byUser = new Map<string, ProjectMember[]>();
      const byPair = new Map<string, ProjectMember>();
      for (const m of all) {
        byPair.set(`${m.projectId}:${m.userId}`, m);
        const pList = byProject.get(m.projectId);
        if (pList) pList.push(m); else byProject.set(m.projectId, [m]);
        const uList = byUser.get(m.userId);
        if (uList) uList.push(m); else byUser.set(m.userId, [m]);
      }
      return { all, byProject, byUser, byPair };
    });
  }

  public getProjectMembers(projectId?: string): ProjectMember[] {
    const idx = this.getProjectMembersIndexCached();
    return projectId ? (idx.byProject.get(projectId) || []).slice() : idx.all.slice();
  }

  public getProjectMembership(projectId: string, userId: string): ProjectMember | null {
    return this.getProjectMembersIndexCached().byPair.get(`${projectId}:${userId}`) || null;
  }

  public getUserProjectMemberships(userId: string): ProjectMember[] {
    return (this.getProjectMembersIndexCached().byUser.get(userId) || []).slice();
  }

  public upsertProjectMember(member: ProjectMember) {
    this.upsertConflict(
      'project_members',
      ['id', 'project_id', 'user_id', 'project_role', 'granted_by', 'created_at'],
      [member.id, member.projectId, member.userId, member.projectRole, member.grantedBy, member.createdAt],
      'project_id, user_id',
      ['id']
    );
  }

  public deleteProjectMember(projectId: string, userId: string): boolean {
    return Number(this.db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?').run(projectId, userId).changes || 0) > 0;
  }

  public getUsers(): User[] {
    const cached = this.cachedRead('users_snapshot', () => {
      const nowMs = Date.now();
      const grantsMap = this.getUserRoleGrantsMap(nowMs);
      let earliestExpiryMs = Number.POSITIVE_INFINITY;
      for (const grants of grantsMap.values()) {
        for (const g of grants) {
          if (g.expiresAt) {
            const expMs = Date.parse(g.expiresAt);
            if (Number.isFinite(expMs) && expMs > nowMs && expMs < earliestExpiryMs) {
              earliestExpiryMs = expMs;
            }
          }
        }
      }
      const list = (this.db.prepare('SELECT * FROM users ORDER BY id').all() as SqlRow[]).map((r) => {
        const user = mapUserRow(r);
        const grants = grantsMap.get(user.id) || [];
        const activeGrantIds = grants.filter((g) => !g.expired).map((g) => g.roleId);
        const merged = activeGrantIds.length > 0
          ? Array.from(new Set(activeGrantIds))
          : Array.from(new Set([user.roleId, ...grants.map((g) => g.roleId)].filter(Boolean)));
        return {
          ...user,
          roleIds: merged,
          roleGrants: grants.length > 0 ? grants : [{ roleId: user.roleId, expiresAt: null, expired: false }],
        };
      });
      return { list, earliestExpiryMs };
    });
    if (Date.now() < cached.earliestExpiryMs) return cached.list.slice();
    // An expiring temporary role grant crossed its expiry timestamp: recompute fresh
    this.readCache.delete('users_snapshot');
    return this.getUsers();
  }

  public getUserWithPasswordByIdOrEmail(identifier: string): (User & {
    passwordHash: string; isDemoAccount: boolean; mustChangePassword: boolean;
  }) | null {
    const r = this.db.prepare('SELECT * FROM users WHERE id = ? OR lower(email) = lower(?) LIMIT 1').get(identifier, identifier) as SqlRow | undefined;
    if (!r) return null;
    const user = mapUserRow(r);
    const grants = this.getUserRoleGrantsMap().get(user.id) || [];
    const activeGrantIds = grants.filter((g) => !g.expired).map((g) => g.roleId);
    const merged = activeGrantIds.length > 0
      ? Array.from(new Set(activeGrantIds))
      : Array.from(new Set([user.roleId, ...grants.map((g) => g.roleId)].filter(Boolean)));
    return {
      ...user,
      roleIds: merged,
      roleGrants: grants.length > 0 ? grants : [{ roleId: user.roleId, expiresAt: null, expired: false }],
      passwordHash: String(r.password_hash ?? ''),
      isDemoAccount: Boolean(r.is_demo_account),
      mustChangePassword: Boolean(r.must_change_password),
    };
  }

  public updateUserPasswordHash(userId: string, passwordHash: string, opts?: { clearDemoFlags?: boolean }) {
    const sql = opts?.clearDemoFlags
      ? 'UPDATE users SET password_hash = ?, is_demo_account = 0, must_change_password = 0 WHERE id = ?'
      : 'UPDATE users SET password_hash = ? WHERE id = ?';
    this.db.prepare(sql).run(passwordHash, userId);
  }

  public getAgents(): Agent[] {
    return this.cachedRead('agents', () =>
      (this.db.prepare('SELECT * FROM agents ORDER BY tier DESC, code ASC').all() as SqlRow[]).map((r) => ({
        id: String(r.id), name: String(r.name), code: String(r.code), role: r.role as Agent['role'],
        tier: (r.tier as Agent['tier']) || 'specialist', departmentId: String(r.department_id),
        responsibility: String(r.responsibility), capabilities: parseJson(r.capabilities_json, []),
        status: r.status as Agent['status'], currentWorkItemId: r.current_work_item_id ? String(r.current_work_item_id) : null,
        totalExecutions: Number(r.total_executions), successCount: Number(r.success_count),
        lastExecutedAt: String(r.last_executed_at), requiresApprovalForHighRisk: Boolean(r.requires_approval_for_high_risk),
        allowedActions: parseJson(r.allowed_actions_json, []),
        inputBoundary: String(r.input_boundary || ''), outputBoundary: String(r.output_boundary || ''),
        maxConfidentialityLevel: normalizeConfidentialityLevel(r.max_confidentiality_level, 'confidential'),
        enforceCallerObo: r.enforce_caller_obo === undefined || r.enforce_caller_obo === null ? true : Boolean(r.enforce_caller_obo),
      }))
    ).slice();
  }

  public updateAgentSecurityPolicy(
    agentId: string,
    patch: { maxConfidentialityLevel?: ConfidentialityLevel; enforceCallerObo?: boolean }
  ): Agent | null {
    const existing = this.getAgents().find((a) => a.id === agentId);
    if (!existing) return null;
    const nextLevel = patch.maxConfidentialityLevel
      ? normalizeConfidentialityLevel(patch.maxConfidentialityLevel, existing.maxConfidentialityLevel || 'confidential')
      : existing.maxConfidentialityLevel || 'confidential';
    const nextObo = patch.enforceCallerObo !== undefined ? Boolean(patch.enforceCallerObo) : existing.enforceCallerObo !== false;
    this.db.prepare('UPDATE agents SET max_confidentiality_level = ?, enforce_caller_obo = ? WHERE id = ?')
      .run(nextLevel, nextObo ? 1 : 0, agentId);
    return this.getAgents().find((a) => a.id === agentId) || null;
  }

  private buildDefaultDomainSyncPolicies(code: string, intervalMinutes: number, supportsWriteback: boolean): ConnectorDomainSyncPolicies {
    const c = code.toLowerCase();
    const isIm = c.includes('dingtalk') || c.includes('feishu') || c.includes('wecom');
    const isOa = c.includes('weaver') || c.includes('oa');
    const safeInterval = Math.max(5, Math.min(1440, intervalMinutes || 15));
    return {
      organization: { enabled: isIm || isOa, direction: 'inbound', intervalMinutes: isIm ? 60 : 120 },
      messaging: { enabled: true, direction: supportsWriteback ? 'bidirectional' : 'inbound', intervalMinutes: safeInterval },
      approvals: {
        enabled: isIm || isOa || c.includes('sap') || c.includes('yonyou') || c.includes('kingdee'),
        direction: supportsWriteback ? 'bidirectional' : 'inbound', intervalMinutes: Math.max(5, safeInterval),
      },
    };
  }

  public getSources(): Source[] {
    const base = this.cachedRead('sources_base', () =>
      (this.db.prepare('SELECT * FROM sources ORDER BY id').all() as SqlRow[]).map((r) => {
        const reqEnv = parseJson<string[]>(r.required_env_vars_json, []);
        const supportsWriteback = Boolean(r.supports_writeback);
        const syncInterval = Number(r.sync_interval_minutes);
        const defaults = this.buildDefaultDomainSyncPolicies(String(r.code || r.id), syncInterval, supportsWriteback);
        const parsed = parseJson<Partial<ConnectorDomainSyncPolicies>>(r.domain_sync_json, {});
        return {
          id: String(r.id), code: String(r.code), name: String(r.name) as Source['name'], vendor: String(r.vendor),
          protocol: r.protocol as Source['protocol'], connectionStatus: r.connection_status as Source['connectionStatus'],
          externalEnvReady: false,
          requiredEnvVars: reqEnv, integrationMode: String(r.integration_mode), endpoint: String(r.endpoint),
          lastSyncAt: String(r.last_sync_at), syncSuccessRate: Number(r.sync_success_rate),
          avgLatencyMs: Number(r.avg_latency_ms), syncedEventCount: Number(r.synced_event_count),
          failedEventCount: Number(r.failed_event_count), syncIntervalMinutes: syncInterval, supportsWriteback,
          isCustom: Boolean(r.is_custom),
          domainSyncPolicies: {
            organization: { ...defaults.organization, ...(parsed.organization || {}) },
            messaging: { ...defaults.messaging, ...(parsed.messaging || {}) },
            approvals: { ...defaults.approvals, ...(parsed.approvals || {}) },
          },
          fieldMappings: parseJson(r.field_mappings_json, []),
          recentSyncLogs: parseJson(r.recent_sync_logs_json, []),
        };
      })
    );
    return base.map((s) => ({
      ...s,
      externalEnvReady: s.requiredEnvVars.length > 0 && s.requiredEnvVars.every((k) => Boolean(process.env[k])),
    }));
  }

  public deleteSource(sourceId: string): boolean {
    return Number(this.db.prepare('DELETE FROM sources WHERE id = ?').run(sourceId).changes || 0) > 0;
  }

  public getProjects(): Project[] {
    return this.cachedRead('projects', () =>
      (this.db.prepare('SELECT * FROM projects ORDER BY id DESC').all() as SqlRow[]).map((r) => ({
        id: String(r.id), code: String(r.code), name: String(r.name), objective: String(r.objective),
        ownerId: String(r.owner_id), departmentId: String(r.department_id), memberIds: parseJson(r.member_ids_json, []),
        startDate: String(r.start_date), endDate: String(r.end_date), status: r.status as Project['status'],
        priority: r.priority as Project['priority'],
        confidentialityLevel: normalizeConfidentialityLevel(r.confidentiality_level, 'public'),
        strategicGoalId: String(r.strategic_goal_id),
        riskSummary: String(r.risk_summary), deliverables: parseJson(r.deliverables_json, []),
        originDiscoveryId: optStr(r.origin_discovery_id), dataOrigin: dataOrigin(r.data_origin),
      }))
    ).slice();
  }

  public getSignals(): Signal[] {
    return this.cachedRead('signals', () =>
      (this.db.prepare('SELECT * FROM signals ORDER BY received_at DESC, id DESC').all() as SqlRow[]).map((r) => ({
        id: String(r.id), sourceId: String(r.source_id), sourceSystem: r.source_system as Signal['sourceSystem'],
        sourceExternalId: String(r.source_external_id), title: String(r.title), rawContent: String(r.raw_content),
        summary: String(r.summary), receivedAt: String(r.received_at), relatedUserIds: parseJson(r.related_user_ids_json, []),
        status: r.status as Signal['status'], aiRecognizedIntent: String(r.ai_recognized_intent),
        aiConfidence: Number(r.ai_confidence), aiReasoning: String(r.ai_reasoning),
        aiSuggestedAction: r.ai_suggested_action as Signal['aiSuggestedAction'],
        suggestedTargetWorkItemId: optStr(r.suggested_target_work_item_id), suggestedTargetProjectId: optStr(r.suggested_target_project_id),
        duplicateOfSignalId: optStr(r.duplicate_of_signal_id), sevenElementsDraft: parseJson(r.seven_elements_draft_json, undefined),
        extractedDrafts: parseJson(r.extracted_drafts_json, undefined), convertedWorkItemId: optStr(r.converted_work_item_id),
        linkedWorkItemId: optStr(r.linked_work_item_id), linkedProjectId: optStr(r.linked_project_id),
        mergedIntoSignalId: optStr(r.merged_into_signal_id), assignedReviewerId: optStr(r.assigned_reviewer_id),
        failureReason: optStr(r.failure_reason), processingHistory: parseJson(r.processing_history_json, []),
        dataOrigin: dataOrigin(r.data_origin),
      }))
    ).slice();
  }

  private mapWorkItemRow(r: SqlRow): WorkItem {
    return {
      id: String(r.id), title: String(r.title), description: String(r.description),
      sourceSystem: r.source_system as WorkItem['sourceSystem'], sourceExternalId: String(r.source_external_id),
      sourceSignalId: optStr(r.source_signal_id), objective: String(r.objective), ownerId: String(r.owner_id),
      assigneeType: r.assignee_type as WorkItem['assigneeType'], assigneeId: String(r.assignee_id),
      departmentId: String(r.department_id), startDate: String(r.start_date), dueDate: String(r.due_date),
      completedAt: optStr(r.completed_at), priority: r.priority as WorkItem['priority'],
      confidentialityLevel: normalizeConfidentialityLevel(r.confidentiality_level, 'public'),
      acceptanceCriteria: String(r.acceptance_criteria), projectId: r.project_id ? String(r.project_id) : null,
      status: r.status as WorkItem['status'], complexity: r.complexity as WorkItem['complexity'],
      effortPoints: Number(r.effort_points), businessValueCategory: r.business_value_category as WorkItem['businessValueCategory'],
      requiredSkills: parseJson(r.required_skills_json, []), subtasks: parseJson(r.subtasks_json, []),
      comments: parseJson(r.comments_json, []), attachments: parseJson(r.attachments_json, []),
      evidenceIds: parseJson(r.evidence_ids_json, []), acceptanceNote: optStr(r.acceptance_note),
      acceptedBy: optStr(r.accepted_by), acceptedAt: optStr(r.accepted_at), lastUpdatedAt: String(r.last_updated_at),
      dataOrigin: dataOrigin(r.data_origin),
    };
  }

  private getWorkItemsCachedBundle(): { list: WorkItem[]; byId: Map<string, WorkItem> } {
    return this.cachedRead('work_items_bundle', () => {
      const list = (this.db.prepare('SELECT * FROM work_items ORDER BY last_updated_at DESC, id DESC').all() as SqlRow[]).map((r) => this.mapWorkItemRow(r));
      const byId = new Map<string, WorkItem>();
      for (const w of list) byId.set(w.id, w);
      return { list, byId };
    });
  }

  public getWorkItems(): WorkItem[] {
    return this.getWorkItemsCachedBundle().list.slice();
  }

  public getWorkItemById(id: string): WorkItem | null {
    const cached = this.readCache.get('work_items_bundle') as { list: WorkItem[]; byId: Map<string, WorkItem> } | undefined;
    if (cached) return cached.byId.get(id) ?? null;
    const row = this.db.prepare('SELECT * FROM work_items WHERE id = ?').get(id) as SqlRow | undefined;
    return row ? this.mapWorkItemRow(row) : null;
  }

  public getDependencies(): TaskDependency[] {
    return this.cachedRead('dependencies', () =>
      (this.db.prepare('SELECT * FROM task_dependencies').all() as SqlRow[]).map((r) => ({
        id: String(r.id), fromWorkItemId: String(r.from_work_item_id), toWorkItemId: String(r.to_work_item_id),
        type: r.type as TaskDependency['type'], note: optStr(r.note),
      }))
    ).slice();
  }

  public getExecutions(): Execution[] {
    return this.cachedRead('executions', () =>
      (this.db.prepare('SELECT * FROM executions ORDER BY started_at DESC, id DESC').all() as SqlRow[]).map((r) => ({
        id: String(r.id), workItemId: String(r.work_item_id), agentId: String(r.agent_id),
        status: r.status as Execution['status'], planSummary: String(r.plan_summary),
        proposedSubtasks: parseJson(r.proposed_subtasks_json, []), planNodes: parseJson(r.plan_nodes_json, []),
        highRiskWarning: optStr(r.high_risk_warning), approvedBy: optStr(r.approved_by), approvedAt: optStr(r.approved_at),
        startedAt: String(r.started_at), completedAt: optStr(r.completed_at), progressPercent: Number(r.progress_percent),
        currentStepTitle: String(r.current_step_title), steps: parseJson(r.steps_json, []),
        resultSummary: optStr(r.result_summary), deliverableArtifacts: parseJson(r.deliverable_artifacts_json, []),
        retryCount: Number(r.retry_count), replanCount: Number(r.replan_count || 0), failureReason: optStr(r.failure_reason),
        runtimeState: parseJson(r.runtime_state_json, {}), lastHeartbeatAt: optStr(r.last_heartbeat_at),
        recoveredCount: Number(r.recovered_count || 0), humanInterventions: parseJson(r.human_interventions_json, []),
        dataOrigin: dataOrigin(r.data_origin),
      }))
    ).slice();
  }

  public getStepInvocations(executionId?: string, limit = 100): ExecutionStepInvocation[] {
    const rows = (executionId
      ? this.db.prepare('SELECT * FROM execution_step_invocations WHERE execution_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?').all(executionId, limit)
      : this.db.prepare('SELECT * FROM execution_step_invocations ORDER BY started_at DESC, rowid DESC LIMIT ?').all(limit)) as SqlRow[];
    return rows.map((r) => ({
      id: String(r.id), executionId: String(r.execution_id), stepId: String(r.step_id), attemptNo: Number(r.attempt_no || 1),
      toolName: String(r.tool_name), toolInput: parseJson(r.tool_input_json, {}),
      status: r.status as ExecutionStepInvocation['status'], startedAt: String(r.started_at), completedAt: String(r.completed_at),
      durationMs: Number(r.duration_ms || 0), output: r.output_json ? parseJson(r.output_json, undefined) : undefined,
      evidenceId: optStr(r.evidence_id), errorCode: optStr(r.error_code), errorMessage: optStr(r.error_message),
      actorId: String(r.actor_id), actorName: String(r.actor_name),
    }));
  }

  public insertStepInvocation(inv: ExecutionStepInvocation) {
    this.replaceRow(
      'execution_step_invocations',
      ['id', 'execution_id', 'step_id', 'attempt_no', 'tool_name', 'tool_input_json', 'status', 'started_at', 'completed_at', 'duration_ms', 'output_json', 'evidence_id', 'error_code', 'error_message', 'actor_id', 'actor_name'],
      [inv.id, inv.executionId, inv.stepId, inv.attemptNo, inv.toolName, JSON.stringify(inv.toolInput ?? {}), inv.status, inv.startedAt, inv.completedAt, inv.durationMs, inv.output ? JSON.stringify(inv.output) : null, inv.evidenceId ?? null, inv.errorCode ?? null, inv.errorMessage ?? null, inv.actorId, inv.actorName]
    );
  }

  public getEvidence(): Evidence[] {
    return this.cachedRead('evidence', () => {
      const rows = this.db.prepare(
        `SELECT e.*, m.file_name, m.file_size, m.extracted_text, m.structured_json
         FROM evidence e LEFT JOIN evidence_meta m ON m.evidence_id = e.id
         ORDER BY e.created_at DESC, e.id DESC`
      ).all() as SqlRow[];
      return rows.map((r) => ({
        id: String(r.id), type: r.type as Evidence['type'], title: String(r.title), summary: String(r.summary),
        sourceSystem: r.source_system as Evidence['sourceSystem'], sourceExternalId: String(r.source_external_id),
        createdAt: String(r.created_at), createdBy: String(r.created_by), relatedWorkItemId: optStr(r.related_work_item_id),
        relatedProjectId: optStr(r.related_project_id), relatedDiscoveryId: optStr(r.related_discovery_id),
        dataOrigin: dataOrigin(r.data_origin), fileName: optStr(r.file_name),
        fileSize: r.file_size !== null && r.file_size !== undefined ? Number(r.file_size) : undefined,
        extractedText: optStr(r.extracted_text),
        reviewReport: r.structured_json ? parseJson<DeliverableReviewReport | undefined>(r.structured_json, undefined) : undefined,
      }));
    }).slice();
  }

  public getApprovals(): Approval[] {
    return this.cachedRead('approvals', () =>
      (this.db.prepare('SELECT * FROM approvals ORDER BY created_at DESC, id DESC').all() as SqlRow[]).map((r) => ({
        id: String(r.id), targetType: r.target_type as Approval['targetType'], targetId: String(r.target_id),
        title: String(r.title), requesterType: r.requester_type as Approval['requesterType'],
        requesterId: String(r.requester_id), approverId: String(r.approver_id), status: r.status as Approval['status'],
        createdAt: String(r.created_at), decidedAt: optStr(r.decided_at), comment: optStr(r.comment),
      }))
    ).slice();
  }

  public getDiscoveries(): WorkDiscovery[] {
    return this.cachedRead('discoveries', () =>
      (this.db.prepare('SELECT * FROM discoveries ORDER BY created_at DESC, id DESC').all() as SqlRow[]).map((r) => ({
        id: String(r.id), category: r.category as WorkDiscovery['category'], title: String(r.title),
        problemSummary: String(r.problem_summary), relatedSignalIds: parseJson(r.related_signal_ids_json, []),
        relatedWorkItemIds: parseJson(r.related_work_item_ids_json, []), relatedDependencyIds: parseJson(r.related_dependency_ids_json, []),
        sourceSystems: parseJson(r.source_systems_json, []), evidenceChain: parseJson(r.evidence_chain_json, []),
        factVerification: parseJson(r.fact_verification_json, undefined), evidenceSummary: String(r.evidence_summary),
        aiReasoning: String(r.ai_reasoning), suggestedActionType: r.suggested_action_type as WorkDiscovery['suggestedActionType'],
        suggestedActionLabel: String(r.suggested_action_label), suggestedProjectDraft: parseJson(r.suggested_project_draft_json, undefined),
        suggestedWorkItemDraft: parseJson(r.suggested_work_item_draft_json, undefined), impactScope: String(r.impact_scope),
        priority: r.priority as WorkDiscovery['priority'], confidence: Number(r.confidence),
        hasCounterEvidence: Boolean(r.has_counter_evidence), counterEvidenceDetail: optStr(r.counter_evidence_detail),
        status: r.status as WorkDiscovery['status'], createdAt: String(r.created_at), createdProjectId: optStr(r.created_project_id),
        createdWorkItemId: optStr(r.created_work_item_id), linkedWorkItemId: optStr(r.linked_work_item_id),
        decisionNote: optStr(r.decision_note), dataOrigin: dataOrigin(r.data_origin),
      }))
    ).slice();
  }

  public getRiskAlerts(): RiskAlert[] {
    return this.cachedRead('risk_alerts', () =>
      (this.db.prepare('SELECT * FROM risk_alerts ORDER BY detected_at DESC, id DESC').all() as SqlRow[]).map((r) => ({
        id: String(r.id), workItemId: String(r.work_item_id), executionId: optStr(r.execution_id),
        riskType: r.risk_type as RiskAlert['riskType'], severity: r.severity as RiskAlert['severity'],
        title: String(r.title), reason: String(r.reason), aiSuggestion: String(r.ai_suggestion),
        detectedAt: String(r.detected_at), status: r.status as RiskAlert['status'],
        actionsTaken: parseJson(r.actions_taken_json, []), dataOrigin: dataOrigin(r.data_origin),
      }))
    ).slice();
  }

  public getRiskNotifications(riskId?: string, limit = 100): RiskNotificationRecord[] {
    const rows = (riskId
      ? this.db.prepare('SELECT * FROM risk_notifications WHERE risk_id = ? ORDER BY sent_at_ms DESC, id DESC LIMIT ?').all(riskId, limit)
      : this.db.prepare('SELECT * FROM risk_notifications ORDER BY sent_at_ms DESC, id DESC LIMIT ?').all(limit)) as SqlRow[];
    return rows.map(mapRiskNotificationRow);
  }

  public findRecentRiskNotification(params: { riskId: string; actionType: string; recipientId: string; sinceMs: number }): RiskNotificationRecord | null {
    const r = this.db.prepare(
      `SELECT * FROM risk_notifications
       WHERE risk_id = ? AND action_type = ? AND recipient_id = ? AND sent_at_ms >= ?
         AND delivery_status IN ('发送成功', '待配置连接器')
       ORDER BY sent_at_ms DESC LIMIT 1`
    ).get(params.riskId, params.actionType, params.recipientId, params.sinceMs) as SqlRow | undefined;
    return r ? mapRiskNotificationRow(r) : null;
  }

  public insertRiskNotification(rec: RiskNotificationRecord) {
    this.replaceRow(
      'risk_notifications',
      ['id', 'risk_id', 'work_item_id', 'action_type', 'recipient_id', 'recipient_name', 'connector_id', 'connector_name', 'sent_at', 'sent_at_ms', 'delivery_status', 'external_receipt_id', 'failure_reason', 'idempotency_key'],
      [rec.id, rec.riskId, rec.workItemId, rec.actionType, rec.recipientId, rec.recipientName, rec.connectorId, rec.connectorName, rec.sentAt, rec.sentAtMs, rec.deliveryStatus, rec.externalReceiptId ?? null, rec.failureReason ?? null, rec.idempotencyKey]
    );
  }

  public getMetricDefinitions(): MetricDefinition[] {
    return this.cachedRead('metric_definitions', () =>
      (this.db.prepare('SELECT * FROM metric_definitions').all() as SqlRow[]).map((r) => ({
        id: String(r.id), scope: r.scope as MetricDefinition['scope'], category: r.category as MetricDefinition['category'],
        name: String(r.name), formula: String(r.formula), unit: String(r.unit), caveat: String(r.caveat),
      }))
    ).slice();
  }

  public getAuditLogCount(): number {
    return Number((this.db.prepare('SELECT COUNT(*) as cnt FROM audit_logs').get() as { cnt: number })?.cnt || 0);
  }

  public getAuditLogs(limit = 150, category?: string): AuditEvent[] {
    const rows = (category
      ? this.db.prepare('SELECT * FROM audit_logs WHERE category = ? ORDER BY timestamp DESC, rowid DESC LIMIT ?').all(category, limit)
      : this.db.prepare('SELECT * FROM audit_logs ORDER BY timestamp DESC, rowid DESC LIMIT ?').all(limit)) as SqlRow[];
    return rows.map((r) => ({
      id: String(r.id), timestamp: String(r.timestamp), actorType: r.actor_type as AuditEvent['actorType'],
      actorId: String(r.actor_id), actorName: String(r.actor_name), category: r.category as AuditEvent['category'],
      entityType: r.entity_type as AuditEvent['entityType'], entityId: String(r.entity_id), action: String(r.action),
      result: r.result as AuditEvent['result'], detail: String(r.detail), sourceRef: optStr(r.source_ref),
      prevHash: optStr(r.prev_hash), entryHash: optStr(r.entry_hash),
    }));
  }

  public verifyAuditLogIntegrity(options?: { forceRecompute?: boolean }): AuditIntegrityStatus {
    const dv = (this.db.prepare('PRAGMA data_version').get() as { data_version?: number } | undefined)?.data_version ?? 0;
    const sv = (this.db.prepare('PRAGMA schema_version').get() as { schema_version?: number } | undefined)?.schema_version ?? 0;
    const triggerRows = this.db
      .prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'audit_logs' ORDER BY name`)
      .all() as { name: string; sql: string | null }[];
    const triggers = triggerRows.map((r) => String(r.name));
    const triggerSig = triggerRows.map((r) => `${r.name}:${r.sql || ''}`).join('|');
    const statRow = this.db.prepare('SELECT COUNT(*) AS cnt, COALESCE(MAX(rowid), 0) AS maxRowId FROM audit_logs').get() as { cnt: number; maxRowId: number };
    const tailRow = this.db.prepare('SELECT id, entry_hash FROM audit_logs ORDER BY rowid DESC LIMIT 1').get() as { id?: string; entry_hash?: string | null } | undefined;
    const cacheKey = `${dv}:${sv}:${statRow.cnt}:${statRow.maxRowId}:${tailRow?.id || ''}:${tailRow?.entry_hash || ''}:${triggerSig}:${isProductionRuntime() ? 'prod' : 'dev'}`;

    if (!options?.forceRecompute && this.auditIntegrityCache?.key === cacheKey) {
      return { ...this.auditIntegrityCache.value, triggers: [...this.auditIntegrityCache.value.triggers], brokenIds: [...this.auditIntegrityCache.value.brokenIds] };
    }

    const rows = this.db.prepare('SELECT * FROM audit_logs ORDER BY rowid ASC').all() as SqlRow[];
    let expectedPrevHash = 'GENESIS';
    let chainedCount = 0;
    const brokenIds: string[] = [];

    for (const r of rows) {
      const entryHash = r.entry_hash ? String(r.entry_hash) : '';
      const prevHash = r.prev_hash ? String(r.prev_hash) : '';
      if (!entryHash) continue;
      chainedCount += 1;
      const ev: AuditEvent = {
        id: String(r.id), timestamp: String(r.timestamp), actorType: r.actor_type as AuditEvent['actorType'],
        actorId: String(r.actor_id), actorName: String(r.actor_name), category: r.category as AuditEvent['category'],
        entityType: r.entity_type as AuditEvent['entityType'], entityId: String(r.entity_id), action: String(r.action),
        result: r.result as AuditEvent['result'], detail: String(r.detail), sourceRef: optStr(r.source_ref),
      };
      if (prevHash !== expectedPrevHash || computeAuditEntryHash(ev, prevHash) !== entryHash) brokenIds.push(ev.id);
      expectedPrevHash = entryHash;
    }

    const result: AuditIntegrityStatus = {
      appendOnlyProtected: triggers.includes('trg_audit_logs_prevent_update') && triggers.includes('trg_audit_logs_prevent_delete'),
      triggers, totalCount: rows.length, chainedCount, chainValid: brokenIds.length === 0, brokenIds,
      demoResetAllowed: !isProductionRuntime(),
    };
    this.auditIntegrityCache = { key: cacheKey, value: { ...result, triggers: [...result.triggers], brokenIds: [...result.brokenIds] } };
    return result;
  }

  public getWorkflows(): WorkflowDefinition[] {
    return this.cachedRead('workflows', () =>
      (this.db.prepare('SELECT * FROM workflows ORDER BY updated_at DESC').all() as SqlRow[]).map((r) => ({
        id: String(r.id), name: String(r.name), description: String(r.description), status: r.status as WorkflowDefinition['status'],
        triggerType: r.trigger_type as WorkflowDefinition['triggerType'], sourceConnectorId: String(r.source_connector_id),
        targetConnectorId: String(r.target_connector_id), nodes: parseJson(r.nodes_json, []), edges: parseJson(r.edges_json, []),
        version: Number(r.version), updatedAt: String(r.updated_at), createdBy: String(r.created_by),
      }))
    ).slice();
  }

  public getWorkflowRuns(limit = 50): WorkflowRun[] {
    const cached = this.cachedRead(`workflow_runs:${limit}`, () =>
      (this.db.prepare('SELECT * FROM workflow_runs ORDER BY started_at DESC, id DESC LIMIT ?').all(limit) as SqlRow[]).map((r) => ({
        id: String(r.id), workflowId: String(r.workflow_id), workflowName: String(r.workflow_name),
        status: r.status as WorkflowRun['status'], startedAt: String(r.started_at), completedAt: String(r.completed_at),
        durationMs: Number(r.duration_ms), idempotencyKey: String(r.idempotency_key),
        inputPayload: parseJson(r.input_payload_json, {}), outputPayload: parseJson(r.output_payload_json, undefined),
        nodeLogs: parseJson(r.node_logs_json, []), pendingNodeId: optStr(r.pending_node_id),
        pendingApprovalId: optStr(r.pending_approval_id), compensationSummary: optStr(r.compensation_summary),
        errorMessage: optStr(r.error_message),
      }))
    );
    return cached.map((run) => ({ ...run, nodeLogs: run.nodeLogs.slice() }));
  }

  public getWorkflowRunContext(runId: string): Record<string, unknown> | null {
    const r = this.db.prepare('SELECT context_json FROM workflow_runs WHERE id = ?').get(runId) as { context_json?: string | null } | undefined;
    return r?.context_json ? parseJson<Record<string, unknown> | null>(r.context_json, null) : null;
  }

  private mapTransactionRow(r: SqlRow): TransactionRecord {
    return {
      id: String(r.id), idempotencyKey: String(r.idempotency_key), operation: String(r.operation),
      sourceSystem: String(r.source_system), targetSystem: String(r.target_system), entityType: String(r.entity_type),
      entityId: String(r.entity_id), status: r.status as TransactionRecord['status'],
      retryCount: Number(r.retry_count), maxRetries: Number(r.max_retries),
      externalDelivered: r.external_delivered === null || r.external_delivered === undefined ? null : Number(r.external_delivered) === 1,
      externalMode: optStr(r.external_mode), externalReceiptId: optStr(r.external_receipt_id),
      compensationStatus: (r.compensation_status as TransactionRecord['compensationStatus']) || '未触发',
      compensationVerified: Number(r.compensation_verified || 0) === 1, compensationAction: optStr(r.compensation_action),
      compensationError: optStr(r.compensation_error), compensationEvidence: optStr(r.compensation_evidence),
      backoffMsTotal: Number(r.backoff_ms_total || 0), leaseExpiresAt: optStr(r.lease_expires_at),
      errorDetail: optStr(r.error_detail), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
    };
  }

  public getTransactions(limit = 50): TransactionRecord[] {
    return (this.db.prepare('SELECT * FROM transaction_journal ORDER BY created_at DESC, id DESC LIMIT ?').all(limit) as SqlRow[]).map((r) => this.mapTransactionRow(r));
  }

  public getTransactionById(id: string): TransactionRecord | null {
    const r = this.db.prepare('SELECT * FROM transaction_journal WHERE id = ?').get(id) as SqlRow | undefined;
    return r ? this.mapTransactionRow(r) : null;
  }

  public getTransactionByIdempotencyKey(key: string): TransactionRecord | null {
    const r = this.db.prepare('SELECT * FROM transaction_journal WHERE idempotency_key = ? ORDER BY updated_at DESC, id DESC LIMIT 1').get(key) as SqlRow | undefined;
    return r ? this.mapTransactionRow(r) : null;
  }

  // ---- Domain Entity Writers ----

  public upsertAgent(a: Agent) {
    this.replaceRow(
      'agents',
      ['id', 'name', 'code', 'role', 'tier', 'department_id', 'responsibility', 'capabilities_json', 'status', 'current_work_item_id', 'total_executions', 'success_count', 'last_executed_at', 'requires_approval_for_high_risk', 'allowed_actions_json', 'input_boundary', 'output_boundary', 'max_confidentiality_level', 'enforce_caller_obo'],
      [a.id, a.name, a.code, a.role, a.tier || 'specialist', a.departmentId, a.responsibility, JSON.stringify(a.capabilities), a.status, a.currentWorkItemId, a.totalExecutions, a.successCount, a.lastExecutedAt, a.requiresApprovalForHighRisk ? 1 : 0, JSON.stringify(a.allowedActions), a.inputBoundary || '', a.outputBoundary || '', normalizeConfidentialityLevel(a.maxConfidentialityLevel, 'confidential'), a.enforceCallerObo === false ? 0 : 1]
    );
  }

  public upsertSource(s: Source) {
    this.replaceRow(
      'sources',
      ['id', 'code', 'name', 'vendor', 'protocol', 'connection_status', 'required_env_vars_json', 'integration_mode', 'endpoint', 'last_sync_at', 'sync_success_rate', 'avg_latency_ms', 'synced_event_count', 'failed_event_count', 'sync_interval_minutes', 'supports_writeback', 'field_mappings_json', 'recent_sync_logs_json', 'domain_sync_json', 'is_custom'],
      [s.id, s.code || s.id, s.name, s.vendor, s.protocol || 'REST API', s.connectionStatus, JSON.stringify(s.requiredEnvVars ?? []), s.integrationMode, s.endpoint, s.lastSyncAt, s.syncSuccessRate, s.avgLatencyMs ?? 120, s.syncedEventCount, s.failedEventCount, s.syncIntervalMinutes, s.supportsWriteback === false ? 0 : 1, JSON.stringify(s.fieldMappings), JSON.stringify(s.recentSyncLogs), JSON.stringify(s.domainSyncPolicies ?? {}), s.isCustom ? 1 : 0]
    );
  }

  public upsertProject(p: Project) {
    this.upsertConflict(
      'projects',
      ['id', 'code', 'name', 'objective', 'owner_id', 'department_id', 'member_ids_json', 'start_date', 'end_date', 'status', 'priority', 'confidentiality_level', 'strategic_goal_id', 'risk_summary', 'deliverables_json', 'origin_discovery_id', 'data_origin'],
      [p.id, p.code, p.name, p.objective, p.ownerId, p.departmentId, JSON.stringify(p.memberIds), p.startDate, p.endDate, p.status, p.priority, normalizeConfidentialityLevel(p.confidentialityLevel, 'public'), p.strategicGoalId, p.riskSummary, JSON.stringify(p.deliverables), p.originDiscoveryId ?? null, dataOrigin(p.dataOrigin)],
      'id'
    );
  }

  public upsertSignal(s: Signal) {
    this.replaceRow(
      'signals',
      ['id', 'source_id', 'source_system', 'source_external_id', 'title', 'raw_content', 'summary', 'received_at', 'related_user_ids_json', 'status', 'ai_recognized_intent', 'ai_confidence', 'ai_reasoning', 'ai_suggested_action', 'suggested_target_work_item_id', 'suggested_target_project_id', 'duplicate_of_signal_id', 'seven_elements_draft_json', 'extracted_drafts_json', 'converted_work_item_id', 'linked_work_item_id', 'linked_project_id', 'merged_into_signal_id', 'assigned_reviewer_id', 'failure_reason', 'processing_history_json', 'data_origin'],
      [s.id, s.sourceId, s.sourceSystem, s.sourceExternalId, s.title, s.rawContent, s.summary, s.receivedAt, JSON.stringify(s.relatedUserIds), s.status, s.aiRecognizedIntent, s.aiConfidence, s.aiReasoning, s.aiSuggestedAction, s.suggestedTargetWorkItemId ?? null, s.suggestedTargetProjectId ?? null, s.duplicateOfSignalId ?? null, s.sevenElementsDraft ? JSON.stringify(s.sevenElementsDraft) : null, s.extractedDrafts ? JSON.stringify(s.extractedDrafts) : null, s.convertedWorkItemId ?? null, s.linkedWorkItemId ?? null, s.linkedProjectId ?? null, s.mergedIntoSignalId ?? null, s.assignedReviewerId ?? null, s.failureReason ?? null, JSON.stringify(s.processingHistory), dataOrigin(s.dataOrigin)]
    );
  }

  public upsertWorkItem(w: WorkItem) {
    this.replaceRow(
      'work_items',
      ['id', 'title', 'description', 'source_system', 'source_external_id', 'source_signal_id', 'objective', 'owner_id', 'assignee_type', 'assignee_id', 'department_id', 'start_date', 'due_date', 'completed_at', 'priority', 'confidentiality_level', 'acceptance_criteria', 'project_id', 'status', 'complexity', 'effort_points', 'business_value_category', 'required_skills_json', 'subtasks_json', 'comments_json', 'attachments_json', 'evidence_ids_json', 'acceptance_note', 'accepted_by', 'accepted_at', 'last_updated_at', 'data_origin'],
      [w.id, w.title, w.description, w.sourceSystem, w.sourceExternalId, w.sourceSignalId ?? null, w.objective, w.ownerId, w.assigneeType, w.assigneeId, w.departmentId, w.startDate, w.dueDate, w.completedAt ?? null, w.priority, normalizeConfidentialityLevel(w.confidentialityLevel, 'public'), w.acceptanceCriteria, w.projectId ?? null, w.status, w.complexity, w.effortPoints, w.businessValueCategory, JSON.stringify(w.requiredSkills ?? []), JSON.stringify(w.subtasks), JSON.stringify(w.comments), JSON.stringify(w.attachments), JSON.stringify(w.evidenceIds), w.acceptanceNote ?? null, w.acceptedBy ?? null, w.acceptedAt ?? null, w.lastUpdatedAt, dataOrigin(w.dataOrigin)]
    );
  }

  public appendWorkItemEvidenceAndAttachment(params: {
    workItemId: string;
    evidence: Evidence;
    attachment?: WorkItem['attachments'][number];
    lastUpdatedAt: string;
  }): WorkItem | null {
    return this.inTx(() => {
      const current = this.db
        .prepare('SELECT attachments_json, evidence_ids_json FROM work_items WHERE id = ?')
        .get(params.workItemId) as { attachments_json?: unknown; evidence_ids_json?: unknown } | undefined;
      if (!current) return null;

      this.upsertEvidence(params.evidence);

      const currentAttachments = parseJson<WorkItem['attachments']>(current.attachments_json, []);
      const nextAttachments = params.attachment
        ? [...currentAttachments.filter((a) => a.name !== params.attachment!.name), params.attachment]
        : currentAttachments;

      const currentEvidenceIds = parseJson<string[]>(current.evidence_ids_json, []);
      const nextEvidenceIds = currentEvidenceIds.includes(params.evidence.id)
        ? currentEvidenceIds
        : [...currentEvidenceIds, params.evidence.id];

      this.db
        .prepare('UPDATE work_items SET attachments_json = ?, evidence_ids_json = ?, last_updated_at = ? WHERE id = ?')
        .run(JSON.stringify(nextAttachments), JSON.stringify(nextEvidenceIds), params.lastUpdatedAt, params.workItemId);

      return this.getWorkItemById(params.workItemId);
    });
  }

  public deleteWorkItem(id: string) {
    this.inTx(() => {
      this.db.prepare('DELETE FROM work_items WHERE id = ?').run(id);
      this.db.prepare('DELETE FROM task_dependencies WHERE from_work_item_id = ? OR to_work_item_id = ?').run(id, id);
      this.db.prepare('DELETE FROM risk_alerts WHERE work_item_id = ?').run(id);
    });
  }

  public upsertDependency(dep: TaskDependency) {
    this.replaceRow('task_dependencies', ['id', 'from_work_item_id', 'to_work_item_id', 'type', 'note'], [dep.id, dep.fromWorkItemId, dep.toWorkItemId, dep.type, dep.note ?? null]);
  }

  public deleteDependency(id: string) {
    this.db.prepare('DELETE FROM task_dependencies WHERE id = ?').run(id);
  }

  public upsertExecution(ex: Execution) {
    this.replaceRow(
      'executions',
      ['id', 'work_item_id', 'agent_id', 'status', 'plan_summary', 'proposed_subtasks_json', 'plan_nodes_json', 'high_risk_warning', 'approved_by', 'approved_at', 'started_at', 'completed_at', 'progress_percent', 'current_step_title', 'steps_json', 'result_summary', 'deliverable_artifacts_json', 'retry_count', 'replan_count', 'failure_reason', 'runtime_state_json', 'last_heartbeat_at', 'recovered_count', 'human_interventions_json', 'data_origin'],
      [ex.id, ex.workItemId, ex.agentId, ex.status, ex.planSummary, JSON.stringify(ex.proposedSubtasks), JSON.stringify(ex.planNodes ?? []), ex.highRiskWarning ?? null, ex.approvedBy ?? null, ex.approvedAt ?? null, ex.startedAt, ex.completedAt ?? null, ex.progressPercent, ex.currentStepTitle, JSON.stringify(ex.steps), ex.resultSummary ?? null, JSON.stringify(ex.deliverableArtifacts ?? []), ex.retryCount, ex.replanCount ?? 0, ex.failureReason ?? null, JSON.stringify(ex.runtimeState ?? {}), ex.lastHeartbeatAt ?? null, ex.recoveredCount ?? 0, JSON.stringify(ex.humanInterventions), dataOrigin(ex.dataOrigin)]
    );
  }

  public upsertEvidence(ev: Evidence) {
    this.upsertConflict(
      'evidence',
      ['id', 'type', 'title', 'summary', 'source_system', 'source_external_id', 'created_at', 'created_by', 'related_work_item_id', 'related_project_id', 'related_discovery_id', 'data_origin'],
      [ev.id, ev.type, ev.title, ev.summary, ev.sourceSystem, ev.sourceExternalId, ev.createdAt, ev.createdBy, ev.relatedWorkItemId ?? null, ev.relatedProjectId ?? null, ev.relatedDiscoveryId ?? null, dataOrigin(ev.dataOrigin)],
      'id'
    );
    if (ev.fileName || ev.fileSize !== undefined || ev.extractedText || ev.reviewReport) {
      this.upsertConflict(
        'evidence_meta',
        ['evidence_id', 'file_name', 'file_size', 'extracted_text', 'structured_json'],
        [ev.id, ev.fileName ?? null, ev.fileSize ?? null, ev.extractedText ?? null, ev.reviewReport ? JSON.stringify(ev.reviewReport) : null],
        'evidence_id'
      );
    }
  }

  public upsertApproval(ap: Approval) {
    this.replaceRow(
      'approvals',
      ['id', 'target_type', 'target_id', 'title', 'requester_type', 'requester_id', 'approver_id', 'status', 'created_at', 'decided_at', 'comment'],
      [ap.id, ap.targetType, ap.targetId, ap.title, ap.requesterType, ap.requesterId, ap.approverId, ap.status, ap.createdAt, ap.decidedAt ?? null, ap.comment ?? null]
    );
  }

  public upsertDiscovery(d: WorkDiscovery) {
    this.replaceRow(
      'discoveries',
      ['id', 'category', 'title', 'problem_summary', 'related_signal_ids_json', 'related_work_item_ids_json', 'related_dependency_ids_json', 'source_systems_json', 'evidence_chain_json', 'fact_verification_json', 'evidence_summary', 'ai_reasoning', 'suggested_action_type', 'suggested_action_label', 'suggested_project_draft_json', 'suggested_work_item_draft_json', 'impact_scope', 'priority', 'confidence', 'has_counter_evidence', 'counter_evidence_detail', 'status', 'created_at', 'created_project_id', 'created_work_item_id', 'linked_work_item_id', 'decision_note', 'data_origin'],
      [d.id, d.category, d.title, d.problemSummary, JSON.stringify(d.relatedSignalIds), JSON.stringify(d.relatedWorkItemIds), JSON.stringify(d.relatedDependencyIds || []), JSON.stringify(d.sourceSystems || []), JSON.stringify(d.evidenceChain || []), d.factVerification ? JSON.stringify(d.factVerification) : null, d.evidenceSummary, d.aiReasoning, d.suggestedActionType, d.suggestedActionLabel, d.suggestedProjectDraft ? JSON.stringify(d.suggestedProjectDraft) : null, d.suggestedWorkItemDraft ? JSON.stringify(d.suggestedWorkItemDraft) : null, d.impactScope, d.priority, d.confidence, d.hasCounterEvidence ? 1 : 0, d.counterEvidenceDetail ?? null, d.status, d.createdAt, d.createdProjectId ?? null, d.createdWorkItemId ?? null, d.linkedWorkItemId ?? null, d.decisionNote ?? null, dataOrigin(d.dataOrigin)]
    );
  }

  public upsertRiskAlert(r: RiskAlert) {
    this.replaceRow(
      'risk_alerts',
      ['id', 'work_item_id', 'execution_id', 'risk_type', 'severity', 'title', 'reason', 'ai_suggestion', 'detected_at', 'status', 'actions_taken_json', 'data_origin'],
      [r.id, r.workItemId, r.executionId ?? null, r.riskType, r.severity, r.title, r.reason, r.aiSuggestion, r.detectedAt, r.status, JSON.stringify(r.actionsTaken), dataOrigin(r.dataOrigin)]
    );
  }

  public upsertRiskAlertsBatch(alerts: RiskAlert[]) {
    if (alerts.length === 0) return;
    this.inTx(() => {
      for (const r of alerts) this.upsertRiskAlert(r);
    });
  }

  public insertAuditLog(ev: AuditEvent, options?: { skipIfExists?: boolean }): AuditEvent {
    const id = String(ev.id || '').trim();
    const timestamp = String(ev.timestamp || '').trim();
    const actorId = String(ev.actorId || '').trim();
    const actorName = String(ev.actorName || '').trim();
    const entityId = String(ev.entityId || '').trim();
    const action = String(ev.action || '').trim();
    const detail = String(ev.detail || '').trim();
    const result: '成功' | '拒绝' | '失败' = ev.result === '拒绝' || ev.result === '失败' ? ev.result : '成功';
    const category = ev.category || '任务编辑';

    if (!id || !timestamp || !actorId || !actorName || !ev.entityType || !entityId || !action || !detail) {
      throw new Error('AUDIT_RECORD_INCOMPLETE: 审计日志缺少必要字段（操作者、时间、对象、动作、结果或详情）');
    }
    if (options?.skipIfExists && this.db.prepare('SELECT id FROM audit_logs WHERE id = ?').get(id)) return ev;

    const lastChained = this.db.prepare('SELECT entry_hash FROM audit_logs WHERE entry_hash IS NOT NULL ORDER BY rowid DESC LIMIT 1').get() as { entry_hash: string } | undefined;
    const prevHash = lastChained?.entry_hash || 'GENESIS';
    const normalized: AuditEvent = { ...ev, id, timestamp, actorId, actorName, category, entityId, action, result, detail, prevHash };
    const entryHash = computeAuditEntryHash(normalized, prevHash);
    normalized.entryHash = entryHash;

    this.db.prepare(
      `INSERT INTO audit_logs
      (id, timestamp, actor_type, actor_id, actor_name, category, entity_type, entity_id, action, result, detail, source_ref, prev_hash, entry_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, timestamp, normalized.actorType, actorId, actorName, category, normalized.entityType, entityId, action, result, detail, normalized.sourceRef ?? null, prevHash, entryHash);

    this.auditIntegrityCache = null;
    return normalized;
  }

  public upsertWorkflow(wf: WorkflowDefinition) {
    this.replaceRow(
      'workflows',
      ['id', 'name', 'description', 'status', 'trigger_type', 'source_connector_id', 'target_connector_id', 'nodes_json', 'edges_json', 'version', 'updated_at', 'created_by'],
      [wf.id, wf.name, wf.description, wf.status, wf.triggerType, wf.sourceConnectorId, wf.targetConnectorId, JSON.stringify(wf.nodes), JSON.stringify(wf.edges || []), wf.version, wf.updatedAt, wf.createdBy]
    );
  }

  public insertWorkflowRun(run: WorkflowRun, context?: Record<string, unknown>) {
    this.replaceRow(
      'workflow_runs',
      ['id', 'workflow_id', 'workflow_name', 'status', 'started_at', 'completed_at', 'duration_ms', 'idempotency_key', 'input_payload_json', 'output_payload_json', 'node_logs_json', 'pending_node_id', 'pending_approval_id', 'context_json', 'compensation_summary', 'error_message'],
      [run.id, run.workflowId, run.workflowName, run.status, run.startedAt, run.completedAt, run.durationMs, run.idempotencyKey, JSON.stringify(run.inputPayload), run.outputPayload ? JSON.stringify(run.outputPayload) : null, JSON.stringify(run.nodeLogs), run.pendingNodeId ?? null, run.pendingApprovalId ?? null, context ? JSON.stringify(context) : null, run.compensationSummary ?? null, run.errorMessage ?? null]
    );
  }

  public upsertTransaction(tx: TransactionRecord) {
    this.replaceRow(
      'transaction_journal',
      ['id', 'idempotency_key', 'operation', 'source_system', 'target_system', 'entity_type', 'entity_id', 'status', 'retry_count', 'max_retries', 'external_delivered', 'external_mode', 'external_receipt_id', 'compensation_status', 'compensation_verified', 'compensation_action', 'compensation_error', 'compensation_evidence', 'backoff_ms_total', 'lease_expires_at', 'error_detail', 'created_at', 'updated_at'],
      [tx.id, tx.idempotencyKey, tx.operation, tx.sourceSystem, tx.targetSystem, tx.entityType, tx.entityId, tx.status, tx.retryCount, tx.maxRetries, tx.externalDelivered === null || tx.externalDelivered === undefined ? null : tx.externalDelivered ? 1 : 0, tx.externalMode ?? null, tx.externalReceiptId ?? null, tx.compensationStatus ?? '未触发', tx.compensationVerified ? 1 : 0, tx.compensationAction ?? null, tx.compensationError ?? null, tx.compensationEvidence ?? null, tx.backoffMsTotal ?? 0, tx.leaseExpiresAt ?? null, tx.errorDetail ?? null, tx.createdAt, tx.updatedAt]
    );
  }

  // ---- Idempotency Keys ----

  public getIdempotencyRecord(key: string): { responseJson: string } | null {
    const r = this.db.prepare("SELECT response_json FROM idempotency_keys WHERE key = ? AND status = 'COMPLETED'").get(key) as { response_json: string } | undefined;
    return r ? { responseJson: r.response_json } : null;
  }

  public getIdempotencyKeyEntry(key: string) {
    const r = this.db.prepare('SELECT * FROM idempotency_keys WHERE key = ?').get(key) as SqlRow | undefined;
    return r ? mapIdempotencyRow(r) : null;
  }

  public getAllIdempotencyKeys(limit = 300) {
    return (this.db.prepare('SELECT * FROM idempotency_keys ORDER BY created_at DESC LIMIT ?').all(limit) as SqlRow[]).map(mapIdempotencyRow);
  }

  public tryClaimIdempotencyKey(params: { key: string; operation: string; txId: string; nowIso: string; leaseExpiresAt: string }) {
    const res = this.db.prepare(
      `INSERT OR IGNORE INTO idempotency_keys
      (key, operation, response_json, created_at, status, tx_id, locked_at, lease_expires_at, updated_at)
      VALUES (?, ?, '{}', ?, 'IN_PROGRESS', ?, ?, ?, ?)`
    ).run(params.key, params.operation, params.nowIso, params.txId, params.nowIso, params.leaseExpiresAt, params.nowIso);
    return Number(res.changes) === 1
      ? { claimed: true, existing: null }
      : { claimed: false, existing: this.getIdempotencyKeyEntry(params.key) };
  }

  public tryTakeoverIdempotencyKey(params: { key: string; operation: string; txId: string; nowIso: string; leaseExpiresAt: string }): boolean {
    const res = this.db.prepare(
      `UPDATE idempotency_keys
       SET operation = ?, response_json = '{}', status = 'IN_PROGRESS', tx_id = ?,
           locked_at = ?, lease_expires_at = ?, updated_at = ?
       WHERE key = ?
         AND ((status = 'IN_PROGRESS' AND (lease_expires_at IS NULL OR lease_expires_at <= ?))
              OR status IN ('FAILED', 'COMPENSATED', 'COMPENSATION_FAILED', 'PENDING_CONFIG'))`
    ).run(params.operation, params.txId, params.nowIso, params.leaseExpiresAt, params.nowIso, params.key, params.nowIso);
    return Number(res.changes) === 1;
  }

  public extendIdempotencyLease(params: { key: string; txId: string; nowIso: string; leaseExpiresAt: string }): boolean {
    const res = this.db.prepare(
      `UPDATE idempotency_keys SET lease_expires_at = ?, updated_at = ? WHERE key = ? AND tx_id = ? AND status = 'IN_PROGRESS'`
    ).run(params.leaseExpiresAt, params.nowIso, params.key, params.txId);
    return Number(res.changes) === 1;
  }

  public finalizeIdempotencyKey(params: {
    key: string; txId: string; status: Exclude<IdempotencyStatus, 'IN_PROGRESS'>; response?: unknown; nowIso: string;
  }) {
    const serialized = params.response === undefined ? '{}' : JSON.stringify(params.response);
    this.db.prepare(
      `UPDATE idempotency_keys SET status = ?, response_json = ?, lease_expires_at = NULL, updated_at = ? WHERE key = ? AND tx_id = ?`
    ).run(params.status, serialized, params.nowIso, params.key, params.txId);
  }

  public releaseStaleIdempotencyKey(key: string, nowIso: string): boolean {
    const res = this.db.prepare(
      `UPDATE idempotency_keys SET status = 'FAILED', lease_expires_at = NULL, updated_at = ?
       WHERE key = ? AND status = 'IN_PROGRESS' AND (lease_expires_at IS NULL OR lease_expires_at <= ?)`
    ).run(nowIso, key, nowIso);
    return Number(res.changes) === 1;
  }

  public saveIdempotencyRecord(key: string, operation: string, response: unknown) {
    const nowIso = new Date().toISOString();
    this.replaceRow(
      'idempotency_keys',
      ['key', 'operation', 'response_json', 'created_at', 'status', 'lease_expires_at', 'updated_at'],
      [key, operation, JSON.stringify(response), nowIso, 'COMPLETED', null, nowIso]
    );
  }

  // ---- SQLite Diagnostics, Hot Backup & Verified Restore ----

  public getAppliedMigrations(): string[] {
    return (this.db.prepare('SELECT version FROM schema_migrations ORDER BY version ASC').all() as { version: string }[]).map((r) => r.version);
  }

  public getPersistenceDiagnostics(options?: { runIntegrityCheck?: boolean }): DatabasePersistenceDiagnostics {
    const checkedAt = nowTimestamp();
    const baseFail = (journalMode: string, error: string): DatabasePersistenceDiagnostics => ({
      ok: false, persistenceMode: this.dbPath === ':memory:' ? 'memory' : 'sqlite_file',
      dbFileName: this.dbPath === ':memory:' ? ':memory:' : path.basename(this.dbPath),
      journalMode, foreignKeys: false, synchronousMode: 0, busyTimeoutMs: 0, appliedMigrationsCount: 0,
      latestMigration: null, appliedMigrations: [], dbSizeBytes: 0, walSizeBytes: 0, integrityOk: false, checkedAt, error,
    });
    if (this.closed) return baseFail('closed', '数据库连接已关闭');
    try {
      this.db.prepare('SELECT 1 AS alive').get();
      const jm = (this.db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined)?.journal_mode;
      const fk = (this.db.prepare('PRAGMA foreign_keys').get() as { foreign_keys?: number } | undefined)?.foreign_keys;
      const sync = (this.db.prepare('PRAGMA synchronous').get() as { synchronous?: number } | undefined)?.synchronous;
      const bt = (this.db.prepare('PRAGMA busy_timeout').get() as { timeout?: number } | undefined)?.timeout;
      const appliedMigrations = this.getAppliedMigrations();
      const integrityOk = options?.runIntegrityCheck
        ? (this.db.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined)?.quick_check === 'ok'
        : null;
      const dbSizeBytes = this.dbPath !== ':memory:' && fs.existsSync(this.dbPath) ? fs.statSync(this.dbPath).size : 0;
      const walPath = `${this.dbPath}-wal`;
      const walSizeBytes = this.dbPath !== ':memory:' && fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
      return {
        ok: integrityOk !== false, persistenceMode: this.dbPath === ':memory:' ? 'memory' : 'sqlite_file',
        dbFileName: this.dbPath === ':memory:' ? ':memory:' : path.basename(this.dbPath),
        journalMode: String(jm || 'unknown'), foreignKeys: Number(fk ?? 0) === 1,
        synchronousMode: Number(sync ?? 0), busyTimeoutMs: Number(bt ?? 0),
        appliedMigrationsCount: appliedMigrations.length,
        latestMigration: appliedMigrations.length > 0 ? appliedMigrations[appliedMigrations.length - 1] : null,
        appliedMigrations, dbSizeBytes, walSizeBytes, integrityOk, checkedAt,
      };
    } catch (err) {
      return baseFail('error', err instanceof Error ? err.message : String(err));
    }
  }

  public createBackup(options?: { label?: string; backupDir?: string; retentionCount?: number }): DatabaseBackupMetadata {
    if (this.closed) throw new Error('数据库已关闭，无法执行热备份');
    const baseDir = resolveBackupDir(this.dbPath, options?.backupDir);
    fs.mkdirSync(baseDir, { recursive: true });
    const safeLabel = (options?.label || 'manual').trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'manual';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupId = `bkp-${stamp}-${safeLabel}-${crypto.randomBytes(3).toString('hex')}`;
    const fileName = `${backupId}.sqlite`;
    const targetPath = confineBackupPath(baseDir, fileName);
    const escapedTargetPath = targetPath.replace(/'/g, "''");
    if (/[\r\n\0]/.test(escapedTargetPath)) throw new Error('备份目标路径包含非法控制字符');
    this.db.exec(`VACUUM INTO '${escapedTargetPath}'`);

    const stat = fs.statSync(targetPath);
    const sha256 = sha256File(targetPath);
    const inspected = inspectSqliteFile(targetPath);
    if (!inspected.integrityOk || !inspected.requiredTablesPresent) {
      fs.rmSync(targetPath, { force: true });
      throw new Error('备份文件完整性校验失败，已自动清理受损快照');
    }
    const metadata: DatabaseBackupMetadata = {
      backupId, fileName, filePath: targetPath, createdAt: nowTimestamp(), label: safeLabel,
      sizeBytes: stat.size, sha256, appliedMigrationsCount: inspected.appliedMigrationsCount,
      latestMigration: inspected.latestMigration, auditLogCount: inspected.auditLogCount,
      workItemCount: inspected.workItemCount, integrityOk: true,
    };
    fs.writeFileSync(`${targetPath}.meta.json`, JSON.stringify(metadata, null, 2), 'utf8');

    const retention = resolveBackupRetentionCount(options?.retentionCount);
    const allBackups = this.listBackups(baseDir).filter((b) => !b.fileName.startsWith('pre-restore-'));
    for (const old of allBackups.slice(retention)) {
      fs.rmSync(old.filePath, { force: true });
      fs.rmSync(`${old.filePath}.meta.json`, { force: true });
    }
    return metadata;
  }

  public listBackups(backupDir?: string): DatabaseBackupMetadata[] {
    const baseDir = resolveBackupDir(this.dbPath, backupDir);
    if (!fs.existsSync(baseDir)) return [];
    const results: DatabaseBackupMetadata[] = [];
    for (const fileName of fs.readdirSync(baseDir).filter((f) => BACKUP_FILE_REGEX.test(f))) {
      const filePath = confineBackupPath(baseDir, fileName);
      const metaPath = `${filePath}.meta.json`;
      if (fs.existsSync(metaPath)) {
        try {
          results.push({ ...(JSON.parse(fs.readFileSync(metaPath, 'utf8')) as DatabaseBackupMetadata), fileName, filePath });
          continue;
        } catch { /* fall through */ }
      }
      const stat = fs.statSync(filePath);
      results.push({
        backupId: fileName.replace(/\.sqlite$/, ''), fileName, filePath, createdAt: stat.mtime.toISOString(),
        label: 'snapshot', sizeBytes: stat.size, sha256: sha256File(filePath),
        appliedMigrationsCount: 0, latestMigration: null, auditLogCount: 0, workItemCount: 0, integrityOk: true,
      });
    }
    return results.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public verifyBackup(fileName: string, backupDir?: string): DatabaseBackupVerificationResult {
    const baseDir = resolveBackupDir(this.dbPath, backupDir);
    const filePath = confineBackupPath(baseDir, fileName);
    const errors: string[] = [];
    const fail = (sizeBytes: number, sha256: string, checksumMatched: boolean | null): DatabaseBackupVerificationResult => ({
      valid: false, fileName, filePath, sizeBytes, sha256, checksumMatched, integrityOk: false,
      requiredTablesPresent: false, missingTables: [...REQUIRED_CORE_TABLES], appliedMigrationsCount: 0,
      latestMigration: null, auditLogCount: 0, workItemCount: 0, errors,
    });
    if (!fs.existsSync(filePath)) {
      errors.push(`备份文件不存在: ${fileName}`);
      return fail(0, '', false);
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
          if (!checksumMatched) errors.push('SHA-256 校验和不匹配：备份文件可能已被篡改或损坏');
        }
      } catch {
        checksumMatched = false;
        errors.push('备份元数据文件 (.meta.json) 损坏，无法核验校验和');
      }
    }
    try {
      const inspected = inspectSqliteFile(filePath);
      if (!inspected.integrityOk) errors.push('SQLite PRAGMA integrity_check 未通过');
      if (!inspected.requiredTablesPresent) errors.push(`缺少必要核心表: ${inspected.missingTables.join(', ')}`);
      return { valid: errors.length === 0, fileName, filePath, sizeBytes, sha256, checksumMatched, ...inspected, errors };
    } catch (err) {
      errors.push(`无法作为有效 SQLite 数据库打开: ${err instanceof Error ? err.message : String(err)}`);
      return fail(sizeBytes, sha256, checksumMatched);
    }
  }

  public static restoreFromBackup(options: {
    backupFileName?: string; backupPath?: string; targetDbPath?: string; backupDir?: string;
  }): DatabaseRestoreResult {
    const resolvedTarget = resolveDbPath(options.targetDbPath);
    if (resolvedTarget === ':memory:') throw new Error('无法将备份恢复到内存数据库 (:memory:)');
    const baseBackupDir = resolveBackupDir(resolvedTarget, options.backupDir);
    const resolvedBackupPath = options.backupFileName
      ? confineBackupPath(baseBackupDir, options.backupFileName)
      : options.backupPath
        ? path.resolve(options.backupPath)
        : (() => { throw new Error('必须指定 backupFileName 或 backupPath'); })();
    if (!fs.existsSync(resolvedBackupPath)) throw new Error(`备份文件不存在: ${resolvedBackupPath}`);

    const metaPath = `${resolvedBackupPath}.meta.json`;
    if (fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<DatabaseBackupMetadata>;
      if (meta.sha256 && meta.sha256 !== sha256File(resolvedBackupPath)) {
        throw new Error('恢复已中止：备份文件 SHA-256 校验和不匹配，文件可能已损坏或被篡改');
      }
    }
    const preCheck = inspectSqliteFile(resolvedBackupPath);
    if (!preCheck.integrityOk) throw new Error('恢复已中止：备份文件未通过 SQLite PRAGMA integrity_check 完整性校验');
    if (!preCheck.requiredTablesPresent) throw new Error(`恢复已中止：备份文件缺少核心表 (${preCheck.missingTables.join(', ')})`);

    fs.mkdirSync(path.dirname(resolvedTarget), { recursive: true });
    let preRestoreBackupPath: string | null = null;
    if (fs.existsSync(resolvedTarget)) {
      fs.mkdirSync(baseBackupDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const safetyFile = confineBackupPath(baseBackupDir, `pre-restore-${stamp}-${crypto.randomBytes(3).toString('hex')}.sqlite`);
      try {
        const currentDb = new DatabaseSync(resolvedTarget);
        try { currentDb.exec(`VACUUM INTO '${safetyFile.replace(/'/g, "''")}'`); } finally { currentDb.close(); }
      } catch {
        fs.copyFileSync(resolvedTarget, safetyFile);
      }
      preRestoreBackupPath = safetyFile;
    }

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

    const postCheck = inspectSqliteFile(resolvedTarget);
    if (!postCheck.integrityOk || !postCheck.requiredTablesPresent) {
      throw new Error('恢复后校验失败：请使用 pre-restore 安全快照回退');
    }
    return {
      ok: true, restoredFrom: resolvedBackupPath, targetDbPath: resolvedTarget, preRestoreBackupPath,
      appliedMigrationsCount: postCheck.appliedMigrationsCount, latestMigration: postCheck.latestMigration,
      auditLogCount: postCheck.auditLogCount, workItemCount: postCheck.workItemCount,
      integrityOk: true, restoredAt: nowTimestamp(),
    };
  }
}

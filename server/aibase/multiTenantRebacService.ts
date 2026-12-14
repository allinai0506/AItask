import crypto from 'node:crypto';
import { evaluateOutboundUrlPolicy } from '../connectors/urlPolicy';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { SecurityService } from '../security/auditAndRbac';

export interface EnterpriseSubsidiary {
  id: string;
  code: string;
  name: string;
  parentTenantId: string;
  isolationMode: 'strict_tenant' | 'matrix_shared';
  openfgaStoreId?: string;
  status: 'active' | 'suspended';
  createdBy: string;
  createdAt: string;
}

export interface RebacTuple {
  id: string;
  tenantId: string;
  subject: string; // e.g. user:usr-shen | dept:dept-ops | role:ROLE_EXEC
  relation: string; // e.g. viewer | editor | approver | owner | member
  objectRef: string; // e.g. subsidiary:sub-east | project:prj-1 | knowledge:policy-1
  effect: 'allow' | 'deny';
  status: 'active' | 'revoked';
  expiresAt?: string;
  createdBy: string;
  createdAt: string;
  revokedAt?: string;
  revokedReason?: string;
}

export interface RebacCheckResult {
  allowed: boolean;
  decision: 'allow' | 'deny_explicit' | 'deny_default_tenant_isolation';
  tenantId: string;
  subject: string;
  relation: string;
  objectRef: string;
  matchedTupleId?: string;
  engine: 'haflow_openfga_compat_local';
  externalOpenFgaStatus: 'configured' | 'external_env_required';
}

export interface HrLifecycleEventResult {
  id: string;
  eventType: 'offboard' | 'transfer' | 'suspend';
  userId: string;
  userName: string;
  fromDepartmentId?: string;
  toDepartmentId?: string;
  sessionsRevoked: number;
  tuplesRevoked: number;
  delegationsRevoked: number;
  rbacVersionAfter: number;
  elapsedMs: number;
  triggeredBy: string;
  createdAt: string;
}

const VALID_RELATIONS = new Set(['viewer', 'editor', 'approver', 'owner', 'member', 'auditor']);

function mapSubsidiaryRow(r: Record<string, unknown>): EnterpriseSubsidiary {
  return {
    id: String(r.id),
    code: String(r.code),
    name: String(r.name),
    parentTenantId: String(r.parent_tenant_id || 'org-root'),
    isolationMode: String(r.isolation_mode) === 'matrix_shared' ? 'matrix_shared' : 'strict_tenant',
    openfgaStoreId: r.openfga_store_id ? String(r.openfga_store_id) : undefined,
    status: String(r.status) === 'suspended' ? 'suspended' : 'active',
    createdBy: String(r.created_by || 'system'),
    createdAt: String(r.created_at || ''),
  };
}

function mapTupleRow(r: Record<string, unknown>): RebacTuple {
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    subject: String(r.subject),
    relation: String(r.relation),
    objectRef: String(r.object_ref),
    effect: String(r.effect) === 'deny' ? 'deny' : 'allow',
    status: String(r.status) === 'revoked' ? 'revoked' : 'active',
    expiresAt: r.expires_at ? String(r.expires_at) : undefined,
    createdBy: String(r.created_by || 'system'),
    createdAt: String(r.created_at || ''),
    revokedAt: r.revoked_at ? String(r.revoked_at) : undefined,
    revokedReason: r.revoked_reason ? String(r.revoked_reason) : undefined,
  };
}

export class MultiTenantRebacService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService
  ) {}

  public ensureSeeded() {
    const ts = nowTimestamp();
    const subs = [
      { id: 'sub-hq', code: 'HQ-GROUP', name: '集团总部（母公司）', mode: 'matrix_shared' },
      { id: 'sub-east', code: 'SUB-EAST-PV', name: '华东新能源子公司', mode: 'strict_tenant' },
      { id: 'sub-south', code: 'SUB-SOUTH-MFG', name: '华南智能制造子公司', mode: 'strict_tenant' },
    ];
    const insSub = this.db.db.prepare(
      `INSERT OR IGNORE INTO enterprise_subsidiaries
       (id, code, name, parent_tenant_id, isolation_mode, status, created_by, created_at)
       VALUES (?, ?, ?, 'org-root', ?, 'active', 'system', ?)`
    );
    for (const s of subs) {
      insSub.run(s.id, s.code, s.name, s.mode, ts);
    }

    const tupleCount = Number(
      (
        this.db.db
          .prepare('SELECT COUNT(*) AS c FROM rebac_relation_tuples')
          .get() as { c?: number } | undefined
      )?.c || 0
    );
    if (tupleCount === 0) {
      const insTuple = this.db.db.prepare(
        `INSERT OR IGNORE INTO rebac_relation_tuples
         (id, tenant_id, subject, relation, object_ref, effect, status, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', 'system', ?)`
      );
      insTuple.run('tup-hq-exec', 'sub-hq', 'user:usr-shen', 'owner', 'subsidiary:sub-hq', 'allow', ts);
      insTuple.run('tup-east-exec', 'sub-east', 'user:usr-shen', 'approver', 'subsidiary:sub-east', 'allow', ts);
      insTuple.run('tup-south-deny-ext', 'sub-south', 'role:EXTERNAL_VENDOR', 'viewer', 'subsidiary:sub-south', 'deny', ts);
    }
  }

  public getOverview() {
    this.ensureSeeded();
    const subsidiaries = this.listSubsidiaries();
    const tuples = this.listTuples();
    const revocations = this.listRevocations(20);
    const openFgaUrl = (process.env.OPENFGA_API_URL || '').trim();
    const openFgaValid = openFgaUrl ? evaluateOutboundUrlPolicy(openFgaUrl).allowed : false;

    return {
      engine: {
        name: 'OpenFGA 兼容关系型细粒度鉴权 (ReBAC + 多子公司租户隔离)',
        license: 'Apache 2.0',
        externalOpenFgaStatus: openFgaValid ? 'configured' : 'external_env_required',
        hrSyncPipeline: 'HR/组织/离职秒级失效管道（会话 + ReBAC 元组 + 委派 + rbacVersion 原子吊销）',
      },
      stats: {
        subsidiaryCount: subsidiaries.length,
        activeTupleCount: tuples.filter((t) => t.status === 'active').length,
        revokedTupleCount: tuples.filter((t) => t.status === 'revoked').length,
        hrRevocationCount: revocations.length,
      },
      subsidiaries,
      tuples,
      revocations,
    };
  }

  public listSubsidiaries(): EnterpriseSubsidiary[] {
    this.ensureSeeded();
    const rows = this.db.db
      .prepare('SELECT * FROM enterprise_subsidiaries ORDER BY created_at ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map(mapSubsidiaryRow);
  }

  public createSubsidiary(
    params: { code: string; name: string; isolationMode?: 'strict_tenant' | 'matrix_shared' },
    actor: { id: string; name: string }
  ): EnterpriseSubsidiary {
    this.ensureSeeded();
    const code = String(params.code || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '_')
      .slice(0, 32);
    const name = String(params.name || '').trim().slice(0, 80);
    if (!code || code.length < 2) throw new Error('子公司编码需至少 2 位字母或数字');
    if (!name) throw new Error('请填写子公司名称');

    const id = `sub-${crypto.createHash('sha1').update(code).digest('hex').slice(0, 8)}`;
    const mode = params.isolationMode === 'matrix_shared' ? 'matrix_shared' : 'strict_tenant';
    const ts = nowTimestamp();

    this.db.db
      .prepare(
        `INSERT INTO enterprise_subsidiaries
         (id, code, name, parent_tenant_id, isolation_mode, status, created_by, created_at)
         VALUES (?, ?, ?, 'org-root', ?, 'active', ?, ?)`
      )
      .run(id, code, name, mode, actor.name, ts);

    this.security.recordAudit({
      actorType: 'human',
      actorId: actor.id,
      actorName: actor.name,
      category: '权限变更',
      entityType: 'System',
      entityId: id,
      action: '创建集团多租户子公司边界',
      result: '成功',
      detail: `${actor.name} 创建子公司租户「${name}」(${code}, 隔离模式：${mode})。`,
    });

    const row = this.db.db
      .prepare('SELECT * FROM enterprise_subsidiaries WHERE id = ?')
      .get(id) as Record<string, unknown>;
    return mapSubsidiaryRow(row);
  }

  public listTuples(tenantId?: string): RebacTuple[] {
    this.ensureSeeded();
    const rows =
      tenantId && tenantId !== 'all'
        ? (this.db.db
            .prepare('SELECT * FROM rebac_relation_tuples WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100')
            .all(tenantId) as Array<Record<string, unknown>>)
        : (this.db.db
            .prepare('SELECT * FROM rebac_relation_tuples ORDER BY created_at DESC LIMIT 100')
            .all() as Array<Record<string, unknown>>);
    return rows.map(mapTupleRow);
  }

  public grantTuple(
    params: {
      tenantId: string;
      subject: string;
      relation: string;
      objectRef: string;
      effect?: 'allow' | 'deny';
      expiresAt?: string;
    },
    actor: { id: string; name: string }
  ): RebacTuple {
    this.ensureSeeded();
    const tenantId = String(params.tenantId || '').trim();
    const subExists = this.db.db
      .prepare("SELECT id FROM enterprise_subsidiaries WHERE id = ? AND status = 'active'")
      .get(tenantId);
    if (!subExists) throw new Error(`未找到已启用的子公司租户：${tenantId}`);

    const subject = String(params.subject || '').trim().slice(0, 120);
    const relation = String(params.relation || '').trim().toLowerCase();
    const objectRef = String(params.objectRef || '').trim().slice(0, 160);
    if (!/^(user|dept|role):[a-zA-Z0-9._-]+$/.test(subject)) {
      throw new Error('主体格式须为 user:<id>、dept:<id> 或 role:<code>');
    }
    if (!VALID_RELATIONS.has(relation)) {
      throw new Error(`不支持的关系类型：${relation}（可选：viewer / editor / approver / owner / member / auditor）`);
    }
    if (!/^[a-z0-9_]+:[a-zA-Z0-9._-]+$/.test(objectRef)) {
      throw new Error('客体格式须为 <type>:<id>（如 subsidiary:sub-east 或 project:prj-1）');
    }
    const effect = params.effect === 'deny' ? 'deny' : 'allow';
    const id = `tup-${crypto.randomBytes(4).toString('hex')}`;
    const ts = nowTimestamp();

    this.db.db
      .prepare(
        `INSERT INTO rebac_relation_tuples
         (id, tenant_id, subject, relation, object_ref, effect, status, expires_at, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`
      )
      .run(id, tenantId, subject, relation, objectRef, effect, params.expiresAt || null, actor.name, ts);
    this.db.rbacVersion += 1;

    this.security.recordAudit({
      actorType: 'human',
      actorId: actor.id,
      actorName: actor.name,
      category: '权限变更',
      entityType: 'System',
      entityId: id,
      action: '写入 OpenFGA 兼容 ReBAC 关系元组',
      result: '成功',
      detail: `${actor.name} 在租户 ${tenantId} 写入 (${subject} --[${relation}/${effect}]--> ${objectRef})。`,
    });

    const row = this.db.db
      .prepare('SELECT * FROM rebac_relation_tuples WHERE id = ?')
      .get(id) as Record<string, unknown>;
    return mapTupleRow(row);
  }

  public checkRelation(params: {
    tenantId: string;
    subject: string;
    relation: string;
    objectRef: string;
  }): RebacCheckResult {
    this.ensureSeeded();
    const tenantId = String(params.tenantId || '').trim();
    const subject = String(params.subject || '').trim();
    const relation = String(params.relation || '').trim().toLowerCase();
    const objectRef = String(params.objectRef || '').trim();
    const nowIso = new Date().toISOString();

    const rows = this.db.db
      .prepare(
        `SELECT * FROM rebac_relation_tuples
         WHERE tenant_id = ? AND subject = ? AND object_ref = ? AND status = 'active'`
      )
      .all(tenantId, subject, objectRef) as Array<Record<string, unknown>>;

    const validTuples = rows.map(mapTupleRow).filter((t) => !t.expiresAt || t.expiresAt > nowIso);

    // Explicit deny ALWAYS wins (Fail-Closed!)
    const explicitDeny = validTuples.find(
      (t) => t.effect === 'deny' && (t.relation === relation || t.relation === 'owner')
    );
    const externalOpenFgaStatus = process.env.OPENFGA_API_URL ? 'configured' : 'external_env_required';
    if (explicitDeny) {
      return {
        allowed: false,
        decision: 'deny_explicit',
        tenantId,
        subject,
        relation,
        objectRef,
        matchedTupleId: explicitDeny.id,
        engine: 'haflow_openfga_compat_local',
        externalOpenFgaStatus,
      };
    }

    // Relation hierarchy: owner >= approver >= editor >= viewer
    const relationImplies = (held: string, target: string): boolean => {
      if (held === target) return true;
      if (held === 'owner') return true;
      if (held === 'approver' && (target === 'viewer' || target === 'auditor')) return true;
      if (held === 'editor' && target === 'viewer') return true;
      return false;
    };

    const explicitAllow = validTuples.find((t) => t.effect === 'allow' && relationImplies(t.relation, relation));
    if (explicitAllow) {
      return {
        allowed: true,
        decision: 'allow',
        tenantId,
        subject,
        relation,
        objectRef,
        matchedTupleId: explicitAllow.id,
        engine: 'haflow_openfga_compat_local',
        externalOpenFgaStatus,
      };
    }

    return {
      allowed: false,
      decision: 'deny_default_tenant_isolation',
      tenantId,
      subject,
      relation,
      objectRef,
      engine: 'haflow_openfga_compat_local',
      externalOpenFgaStatus,
    };
  }

  public processHrLifecycleEvent(
    params: {
      eventType: 'offboard' | 'transfer' | 'suspend';
      userId: string;
      toDepartmentId?: string;
      reason?: string;
    },
    actor: { id: string; name: string }
  ): HrLifecycleEventResult {
    this.ensureSeeded();
    const startMs = Date.now();
    const user = this.db.getUsers().find((u) => u.id === params.userId);
    if (!user) throw new Error(`未找到员工账号：${params.userId}`);
    if (params.eventType === 'offboard' && user.id === actor.id) {
      throw new Error('安全防呆：禁止对当前正在操作的管理员本人执行离职注销');
    }

    const fromDept = user.departmentId;
    const toDept = params.toDepartmentId ? String(params.toDepartmentId).trim() : undefined;
    if (params.eventType === 'transfer' && (!toDept || !this.db.getDepartments().some((d) => d.id === toDept))) {
      throw new Error('调岗变更必须指定有效的目标部门 ID (toDepartmentId)');
    }

    const ts = nowTimestamp();
    const reason = String(params.reason || `HR ${params.eventType} 实时变更同步`).trim().slice(0, 200);
    let sessionsRevoked = 0;
    let tuplesRevoked = 0;
    let delegationsRevoked = 0;

    this.db.db.exec('BEGIN IMMEDIATE');
    try {
      // 1. Revoke all active sessions immediately so previously issued Bearer tokens fail instantly!
      const sesRes = this.db.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
      sessionsRevoked = Number(sesRes.changes || 0);

      // 2. Revoke all active ReBAC tuples belonging to this user
      const tupRes = this.db.db
        .prepare(
          `UPDATE rebac_relation_tuples
           SET status = 'revoked', revoked_at = ?, revoked_reason = ?
           WHERE subject = ? AND status = 'active'`
        )
        .run(ts, reason, `user:${user.id}`);
      tuplesRevoked = Number(tupRes.changes || 0);

      // 3. Revoke active permission delegations (if table exists)
      try {
        const delRes = this.db.db
          .prepare(
            `UPDATE permission_delegations
             SET status = 'revoked', revoked_by = ?, revoked_at = ?
             WHERE (delegator_user_id = ? OR delegate_user_id = ?) AND status = 'active'`
          )
          .run(actor.name, ts, user.id, user.id);
        delegationsRevoked = Number(delRes.changes || 0);
      } catch {
        delegationsRevoked = 0;
      }

      // 4. Update user active / department status
      if (params.eventType === 'offboard' || params.eventType === 'suspend') {
        this.db.db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(user.id);
      } else if (params.eventType === 'transfer' && toDept) {
        this.db.db.prepare('UPDATE users SET department_id = ? WHERE id = ?').run(toDept, user.id);
      }

      this.db.rbacVersion += 1;
      const rbacVersionAfter = this.db.rbacVersion;
      const elapsedMs = Date.now() - startMs;
      const id = `HRREV-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex')}`;

      this.db.db
        .prepare(
          `INSERT INTO hr_lifecycle_revocations
           (id, event_type, user_id, user_name, from_department_id, to_department_id, sessions_revoked, tuples_revoked, delegations_revoked, rbac_version_after, elapsed_ms, triggered_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          params.eventType,
          user.id,
          user.name,
          fromDept,
          toDept || null,
          sessionsRevoked,
          tuplesRevoked,
          delegationsRevoked,
          rbacVersionAfter,
          elapsedMs,
          actor.name,
          ts
        );

      this.db.db.exec('COMMIT');

      this.security.recordAudit({
        actorType: 'human',
        actorId: actor.id,
        actorName: actor.name,
        category: '权限变更',
        entityType: 'Auth',
        entityId: user.id,
        action: `HR 变更实时失效管道 (${params.eventType})`,
        result: '成功',
        detail: `${actor.name} 触发员工「${user.name}」的 ${params.eventType} 实时失效：吊销活跃会话 ${sessionsRevoked} 个、ReBAC 元组 ${tuplesRevoked} 条、委派 ${delegationsRevoked} 条，耗时 ${elapsedMs}ms，rbacVersion=${rbacVersionAfter}。`,
      });

      return {
        id,
        eventType: params.eventType,
        userId: user.id,
        userName: user.name,
        fromDepartmentId: fromDept,
        toDepartmentId: toDept,
        sessionsRevoked,
        tuplesRevoked,
        delegationsRevoked,
        rbacVersionAfter,
        elapsedMs,
        triggeredBy: actor.name,
        createdAt: ts,
      };
    } catch (err) {
      this.db.db.exec('ROLLBACK');
      throw err;
    }
  }

  public listRevocations(limit = 20): HrLifecycleEventResult[] {
    const safeLimit = Math.max(1, Math.min(100, limit));
    const rows = this.db.db
      .prepare('SELECT * FROM hr_lifecycle_revocations ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      eventType: String(r.event_type) as HrLifecycleEventResult['eventType'],
      userId: String(r.user_id),
      userName: String(r.user_name),
      fromDepartmentId: r.from_department_id ? String(r.from_department_id) : undefined,
      toDepartmentId: r.to_department_id ? String(r.to_department_id) : undefined,
      sessionsRevoked: Number(r.sessions_revoked || 0),
      tuplesRevoked: Number(r.tuples_revoked || 0),
      delegationsRevoked: Number(r.delegations_revoked || 0),
      rbacVersionAfter: Number(r.rbac_version_after || 0),
      elapsedMs: Number(r.elapsed_ms || 0),
      triggeredBy: String(r.triggered_by || ''),
      createdAt: String(r.created_at || ''),
    }));
  }
}

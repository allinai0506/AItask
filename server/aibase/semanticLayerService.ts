import crypto from 'node:crypto';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { AuthContext, SecurityService } from '../security/auditAndRbac';

export type SemanticAggregationType =
  | 'completion_rate'
  | 'overdue_count'
  | 'high_risk_ratio'
  | 'avg_effort'
  | 'blocked_count'
  | 'total_count'
  | 'sum_effort';

export type SemanticDimensionKey =
  | 'department_name'
  | 'status'
  | 'priority'
  | 'source_system'
  | 'project_name'
  | 'business_value_category';

export interface SemanticMetricDef {
  id: string;
  metricKey: string;
  name: string;
  cubeName: string;
  version: string;
  gitRuleRef: string;
  formulaDesc: string;
  aggregationType: SemanticAggregationType;
  allowedDimensions: SemanticDimensionKey[];
  unit: string;
  ownerDept: string;
  status: 'active' | 'deprecated';
  updatedBy: string;
  updatedAt: string;
}

export interface SemanticSyncResult {
  batchId: string;
  engine: 'sqlite_ro_mirror';
  rowCount: number;
  durationMs: number;
  syncedAt: string;
  externalAnalyticalEngines: {
    duckdbInProcessCompatible: true;
    clickhouseConfigured: boolean;
    clickhouseStatus: 'configured' | 'external_env_required';
  };
}

export interface SemanticQueryResult {
  metric: SemanticMetricDef;
  groupBy: SemanticDimensionKey | null;
  overallValue: number;
  totalSampleRows: number;
  rows: Array<{ dimension: string; value: number; sampleCount: number }>;
  dataSource: {
    table: 'analytics_ro_workitems_snapshot';
    decoupledFromOltp: true;
    latestSyncBatchId: string | null;
    latestSyncedAt: string | null;
  };
  rbacContext: {
    userId: string;
    roleCode: string;
    scope: string;
    maxConfidentialityLevel: string;
  };
}

const ALLOWED_DIMENSIONS: ReadonlyMap<string, SemanticDimensionKey> = new Map([
  ['department_name', 'department_name'],
  ['status', 'status'],
  ['priority', 'priority'],
  ['source_system', 'source_system'],
  ['project_name', 'project_name'],
  ['business_value_category', 'business_value_category'],
]);

const VALID_AGGREGATION_TYPES = new Set<SemanticAggregationType>([
  'completion_rate',
  'overdue_count',
  'high_risk_ratio',
  'avg_effort',
  'blocked_count',
  'total_count',
  'sum_effort',
]);

const CONFIDENTIALITY_RANK: Record<string, number> = {
  public: 0,
  confidential: 1,
  top_secret: 2,
};

const BUILTIN_METRICS: Array<Omit<SemanticMetricDef, 'updatedBy' | 'updatedAt' | 'status'>> = [
  {
    id: 'sm-completion-rate',
    metricKey: 'workitem_completion_rate',
    name: '工作项按期/闭环完成率',
    cubeName: 'WorkItemsCube',
    version: 'v1.2.0',
    gitRuleRef: 'rules/metrics/workitem_completion_rate.yml',
    formulaDesc: '已完成任务数 / 授权范围有效任务总数 × 100%（不含已取消）',
    aggregationType: 'completion_rate',
    allowedDimensions: ['department_name', 'priority', 'project_name', 'source_system', 'business_value_category'],
    unit: '%',
    ownerDept: '战略运营部',
  },
  {
    id: 'sm-overdue-count',
    metricKey: 'overdue_workitem_count',
    name: '逾期未闭环任务数',
    cubeName: 'WorkItemsCube',
    version: 'v1.1.0',
    gitRuleRef: 'rules/metrics/overdue_workitem_count.yml',
    formulaDesc: 'COUNT(due_date < TODAY AND status NOT IN (已完成, 已取消))',
    aggregationType: 'overdue_count',
    allowedDimensions: ['department_name', 'priority', 'project_name', 'source_system'],
    unit: '项',
    ownerDept: '项目管理办公室(PMO)',
  },
  {
    id: 'sm-high-risk-ratio',
    metricKey: 'high_risk_workitem_ratio',
    name: '高风险工作项占比',
    cubeName: 'WorkItemsCube',
    version: 'v1.0.0',
    gitRuleRef: 'rules/metrics/high_risk_workitem_ratio.yml',
    formulaDesc: '含高危活跃告警任务数 / 授权范围总任务数 × 100%',
    aggregationType: 'high_risk_ratio',
    allowedDimensions: ['department_name', 'priority', 'project_name', 'business_value_category'],
    unit: '%',
    ownerDept: '风控合规部',
  },
  {
    id: 'sm-blocked-count',
    metricKey: 'blocked_workitem_count',
    name: '阻塞任务数',
    cubeName: 'WorkItemsCube',
    version: 'v1.0.0',
    gitRuleRef: 'rules/metrics/blocked_workitem_count.yml',
    formulaDesc: 'COUNT(status = 阻塞)',
    aggregationType: 'blocked_count',
    allowedDimensions: ['department_name', 'priority', 'project_name', 'source_system'],
    unit: '项',
    ownerDept: '项目管理办公室(PMO)',
  },
  {
    id: 'sm-avg-effort',
    metricKey: 'avg_effort_points',
    name: '平均工作量点数',
    cubeName: 'WorkItemsCube',
    version: 'v1.0.0',
    gitRuleRef: 'rules/metrics/avg_effort_points.yml',
    formulaDesc: 'AVG(effort_points)',
    aggregationType: 'avg_effort',
    allowedDimensions: ['department_name', 'priority', 'project_name', 'business_value_category'],
    unit: 'SP',
    ownerDept: '研发效能组',
  },
  {
    id: 'sm-total-count',
    metricKey: 'total_workitem_count',
    name: '任务总量统计',
    cubeName: 'WorkItemsCube',
    version: 'v1.0.0',
    gitRuleRef: 'rules/metrics/total_workitem_count.yml',
    formulaDesc: 'COUNT(work_item_id)',
    aggregationType: 'total_count',
    allowedDimensions: ['department_name', 'status', 'priority', 'source_system', 'project_name', 'business_value_category'],
    unit: '项',
    ownerDept: '战略运营部',
  },
];

function mapMetricRow(row: Record<string, unknown>): SemanticMetricDef {
  let dims: SemanticDimensionKey[] = ['department_name', 'status', 'priority'];
  try {
    const parsed = JSON.parse(String(row.allowed_dimensions_json || '[]'));
    if (Array.isArray(parsed)) {
      dims = parsed
        .map((d) => ALLOWED_DIMENSIONS.get(String(d)))
        .filter((d): d is SemanticDimensionKey => Boolean(d));
    }
  } catch {
    // fallback
  }
  return {
    id: String(row.id),
    metricKey: String(row.metric_key),
    name: String(row.name),
    cubeName: String(row.cube_name),
    version: String(row.version),
    gitRuleRef: String(row.git_rule_ref),
    formulaDesc: String(row.formula_desc),
    aggregationType: String(row.aggregation_type) as SemanticAggregationType,
    allowedDimensions: dims,
    unit: String(row.unit || ''),
    ownerDept: String(row.owner_dept || ''),
    status: String(row.status) === 'deprecated' ? 'deprecated' : 'active',
    updatedBy: String(row.updated_by || 'system'),
    updatedAt: String(row.updated_at || ''),
  };
}

interface SnapshotRow {
  work_item_id: string;
  department_id: string;
  owner_id: string;
  confidentiality_level: string;
  status: string;
  priority: string;
  department_name: string;
  source_system: string;
  project_name: string;
  business_value_category: string;
  effort_points: number;
  is_overdue: number;
  is_completed: number;
  is_blocked: number;
  high_risk_count: number;
}

function computeAggregate(aggType: SemanticAggregationType, rows: SnapshotRow[]): number {
  if (rows.length === 0) return 0;
  switch (aggType) {
    case 'completion_rate': {
      const valid = rows.filter((r) => r.status !== '已取消');
      if (valid.length === 0) return 0;
      const done = valid.filter((r) => r.is_completed === 1).length;
      return Number(((done / valid.length) * 100).toFixed(2));
    }
    case 'overdue_count':
      return rows.filter((r) => r.is_overdue === 1).length;
    case 'high_risk_ratio': {
      const risky = rows.filter((r) => r.high_risk_count > 0).length;
      return Number(((risky / rows.length) * 100).toFixed(2));
    }
    case 'blocked_count':
      return rows.filter((r) => r.is_blocked === 1).length;
    case 'avg_effort': {
      const sum = rows.reduce((acc, r) => acc + Number(r.effort_points || 0), 0);
      return Number((sum / rows.length).toFixed(2));
    }
    case 'sum_effort': {
      const sum = rows.reduce((acc, r) => acc + Number(r.effort_points || 0), 0);
      return Number(sum.toFixed(2));
    }
    case 'total_count':
    default:
      return rows.length;
  }
}

export class SemanticLayerService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService
  ) {}

  public ensureSeeded() {
    const ts = nowTimestamp();
    const stmt = this.db.db.prepare(
      `INSERT OR IGNORE INTO semantic_metrics
       (id, metric_key, name, cube_name, version, git_rule_ref, formula_desc, aggregation_type, allowed_dimensions_json, unit, owner_dept, status, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'system', ?)`
    );
    for (const m of BUILTIN_METRICS) {
      stmt.run(
        m.id,
        m.metricKey,
        m.name,
        m.cubeName,
        m.version,
        m.gitRuleRef,
        m.formulaDesc,
        m.aggregationType,
        JSON.stringify(m.allowedDimensions),
        m.unit,
        m.ownerDept,
        ts
      );
    }
  }

  public getOverview() {
    this.ensureSeeded();
    const metrics = this.listMetrics();
    const latestSync = this.db.db
      .prepare('SELECT * FROM analytics_ro_sync_log ORDER BY synced_at DESC LIMIT 1')
      .get() as Record<string, unknown> | undefined;
    const snapshotRows = Number(
      (
        this.db.db
          .prepare('SELECT COUNT(*) AS c FROM analytics_ro_workitems_snapshot')
          .get() as { c?: number } | undefined
      )?.c || 0
    );

    return {
      cubeLayer: {
        engine: 'Cube Core Compatible Light Semantic Layer',
        license: 'Apache 2.0 / MIT',
        gitRulesRepo: 'rules/metrics/*.yml (纯文本可审计口径仓)',
        oltpDirectQueryBlocked: true,
      },
      analyticalMirror: {
        engine: 'sqlite_ro_mirror (DuckDB 进程内 schema 兼容)',
        snapshotRowCount: snapshotRows,
        latestSync: latestSync
          ? {
              batchId: String(latestSync.id),
              rowCount: Number(latestSync.row_count || 0),
              durationMs: Number(latestSync.duration_ms || 0),
              triggeredBy: String(latestSync.triggered_by || ''),
              syncedAt: String(latestSync.synced_at || ''),
            }
          : null,
        clickhouseStatus: process.env.CLICKHOUSE_URL ? 'configured' : 'external_env_required',
      },
      metrics,
    };
  }

  public listMetrics(): SemanticMetricDef[] {
    this.ensureSeeded();
    const rows = this.db.db
      .prepare("SELECT * FROM semantic_metrics WHERE status = 'active' ORDER BY metric_key ASC")
      .all() as Record<string, unknown>[];
    return rows.map(mapMetricRow);
  }

  public registerMetric(
    params: {
      metricKey: string;
      name: string;
      cubeName?: string;
      version?: string;
      gitRuleRef?: string;
      formulaDesc: string;
      aggregationType: SemanticAggregationType;
      allowedDimensions?: string[];
      unit?: string;
      ownerDept?: string;
    },
    actor: { id: string; name: string }
  ): SemanticMetricDef {
    this.ensureSeeded();
    const key = String(params.metricKey || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .slice(0, 64);
    if (!key || key.length < 3) {
      throw new Error('指标键名 metricKey 需为至少 3 位的字母/数字/下划线标识');
    }
    const name = String(params.name || '').trim().slice(0, 80);
    if (!name) throw new Error('请填写指标中文名称');
    if (!VALID_AGGREGATION_TYPES.has(params.aggregationType)) {
      throw new Error(`不支持的口径聚合类型：${params.aggregationType}`);
    }
    const formulaDesc = String(params.formulaDesc || '').trim().slice(0, 300);
    if (!formulaDesc) throw new Error('请填写锁定口径公式说明');

    const safeDims = (params.allowedDimensions || ['department_name', 'priority', 'project_name'])
      .map((d) => ALLOWED_DIMENSIONS.get(String(d)))
      .filter((d): d is SemanticDimensionKey => Boolean(d));
    const finalDims: SemanticDimensionKey[] = safeDims.length > 0 ? safeDims : ['department_name', 'priority'];

    const id = `sm-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 10)}`;
    const ts = nowTimestamp();
    const cubeName = String(params.cubeName || 'WorkItemsCube').trim().slice(0, 64);
    const version = String(params.version || 'v1.0.0').trim().slice(0, 24);
    const gitRuleRef = String(params.gitRuleRef || `rules/metrics/${key}.yml`).trim().slice(0, 120);
    const unit = String(params.unit || '').trim().slice(0, 16);
    const ownerDept = String(params.ownerDept || '企管部').trim().slice(0, 64);

    this.db.db
      .prepare(
        `INSERT INTO semantic_metrics
         (id, metric_key, name, cube_name, version, git_rule_ref, formula_desc, aggregation_type, allowed_dimensions_json, unit, owner_dept, status, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
         ON CONFLICT(metric_key) DO UPDATE SET
           name = excluded.name,
           cube_name = excluded.cube_name,
           version = excluded.version,
           git_rule_ref = excluded.git_rule_ref,
           formula_desc = excluded.formula_desc,
           aggregation_type = excluded.aggregation_type,
           allowed_dimensions_json = excluded.allowed_dimensions_json,
           unit = excluded.unit,
           owner_dept = excluded.owner_dept,
           status = 'active',
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      )
      .run(
        id,
        key,
        name,
        cubeName,
        version,
        gitRuleRef,
        formulaDesc,
        params.aggregationType,
        JSON.stringify(finalDims),
        unit,
        ownerDept,
        actor.name,
        ts
      );

    this.security.recordAudit({
      actorType: 'human',
      actorId: actor.id,
      actorName: actor.name,
      category: '系统集成',
      entityType: 'System',
      entityId: key,
      action: '注册/更新轻语义层锁定口径规则',
      result: '成功',
      detail: `${actor.name} 更新指标 ${name} (${key}, ${version}, Git 规则 ${gitRuleRef})。`,
    });

    const row = this.db.db
      .prepare('SELECT * FROM semantic_metrics WHERE metric_key = ?')
      .get(key) as Record<string, unknown>;
    return mapMetricRow(row);
  }

  public syncReadOnlySnapshot(actor: { id: string; name: string }): SemanticSyncResult {
    const startMs = Date.now();
    const batchId = `ROSYNC-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex')}`;
    const syncedAt = nowTimestamp();
    const today = new Date().toISOString().slice(0, 10);

    const workItems = this.db.getWorkItems();
    const deptMap = new Map(this.db.getDepartments().map((d) => [d.id, d.name]));
    const projMap = new Map(this.db.getProjects().map((p) => [p.id, p.name]));
    const activeRiskCounts = new Map<string, { total: number; high: number }>();

    for (const r of this.db.getRiskAlerts()) {
      if (r.status === '已缓解') continue;
      const cur = activeRiskCounts.get(r.workItemId) || { total: 0, high: 0 };
      cur.total += 1;
      if (r.severity === '高') cur.high += 1;
      activeRiskCounts.set(r.workItemId, cur);
    }

    this.db.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.db.prepare('DELETE FROM analytics_ro_workitems_snapshot').run();
      const insert = this.db.db.prepare(
        `INSERT INTO analytics_ro_workitems_snapshot
         (work_item_id, sync_batch_id, synced_at, title, status, priority, department_id, department_name, project_id, project_name, owner_id, source_system, business_value_category, confidentiality_level, effort_points, is_overdue, is_completed, is_blocked, active_risk_count, high_risk_count, start_date, due_date)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const w of workItems) {
        const risk = activeRiskCounts.get(w.id) || { total: 0, high: 0 };
        const isCompleted = w.status === '已完成' ? 1 : 0;
        const isBlocked = w.status === '阻塞' ? 1 : 0;
        const isOverdue = Boolean(w.dueDate && w.dueDate < today && w.status !== '已完成' && w.status !== '已取消') ? 1 : 0;
        insert.run(
          w.id,
          batchId,
          syncedAt,
          w.title,
          w.status,
          w.priority || 'P2',
          w.departmentId || '',
          deptMap.get(w.departmentId) || w.departmentId || '未分配部门',
          w.projectId || null,
          w.projectId ? projMap.get(w.projectId) || w.projectId : '未关联项目',
          w.ownerId || '',
          w.sourceSystem || '未知来源',
          w.businessValueCategory || '未分类',
          w.confidentialityLevel || 'public',
          Number(w.effortPoints || 0),
          isOverdue,
          isCompleted,
          isBlocked,
          risk.total,
          risk.high,
          w.startDate || '',
          w.dueDate || ''
        );
      }
      const durationMs = Date.now() - startMs;
      this.db.db
        .prepare(
          `INSERT INTO analytics_ro_sync_log (id, engine, row_count, duration_ms, triggered_by, synced_at)
           VALUES (?, 'sqlite_ro_mirror', ?, ?, ?, ?)`
        )
        .run(batchId, workItems.length, durationMs, actor.name, syncedAt);
      this.db.db.exec('COMMIT');

      this.security.recordAudit({
        actorType: 'human',
        actorId: actor.id,
        actorName: actor.name,
        category: '系统集成',
        entityType: 'System',
        entityId: batchId,
        action: '同步只读分析镜像库（解耦生产交易表）',
        result: '成功',
        detail: `${actor.name} 完成只读分析快照同步（批次 ${batchId}，共 ${workItems.length} 条记录，耗时 ${durationMs}ms）。`,
      });

      return {
        batchId,
        engine: 'sqlite_ro_mirror',
        rowCount: workItems.length,
        durationMs,
        syncedAt,
        externalAnalyticalEngines: {
          duckdbInProcessCompatible: true,
          clickhouseConfigured: Boolean(process.env.CLICKHOUSE_URL),
          clickhouseStatus: process.env.CLICKHOUSE_URL ? 'configured' : 'external_env_required',
        },
      };
    } catch (err) {
      this.db.db.exec('ROLLBACK');
      throw err;
    }
  }

  public queryMetric(
    params: {
      metricKey: string;
      groupBy?: string;
      priorityFilter?: string;
      statusFilter?: string;
    },
    auth: AuthContext
  ): SemanticQueryResult {
    this.ensureSeeded();
    const metricRow = this.db.db
      .prepare("SELECT * FROM semantic_metrics WHERE metric_key = ? AND status = 'active'")
      .get(params.metricKey) as Record<string, unknown> | undefined;
    if (!metricRow) {
      throw new Error(`未找到已锁定的语义层指标：${params.metricKey}`);
    }
    const metric = mapMetricRow(metricRow);

    let groupBy: SemanticDimensionKey | null = null;
    if (params.groupBy && params.groupBy.trim() && params.groupBy !== 'none') {
      const resolved = ALLOWED_DIMENSIONS.get(params.groupBy.trim());
      if (!resolved) {
        throw new Error(`非法分组维度（未在语义层白名单内）：${params.groupBy}`);
      }
      if (!metric.allowedDimensions.includes(resolved)) {
        throw new Error(`指标「${metric.name}」不允许按维度 ${resolved} 切分`);
      }
      groupBy = resolved;
    }

    // Ensure read-only snapshot has data (auto-bootstrap once if empty)
    const snapCount = Number(
      (
        this.db.db
          .prepare('SELECT COUNT(*) AS c FROM analytics_ro_workitems_snapshot')
          .get() as { c?: number } | undefined
      )?.c || 0
    );
    if (snapCount === 0) {
      this.syncReadOnlySnapshot({ id: auth.user.id, name: `${auth.user.name} (自动首次同步)` });
    }

    // Read ONLY from analytics_ro_workitems_snapshot with parameterized filters
    const whereClauses: string[] = [];
    const bindParams: Array<string | number> = [];
    if (params.priorityFilter && params.priorityFilter.trim()) {
      whereClauses.push('priority = ?');
      bindParams.push(params.priorityFilter.trim());
    }
    if (params.statusFilter && params.statusFilter.trim()) {
      whereClauses.push('status = ?');
      bindParams.push(params.statusFilter.trim());
    }
    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const allSnapRows = this.db.db
      .prepare(`SELECT * FROM analytics_ro_workitems_snapshot ${whereSql}`)
      .all(...bindParams) as unknown as SnapshotRow[];

    // Mandatory server-side RBAC + confidentiality pre-filter (immutable caller identity!)
    const effective = this.security.resolveEffectiveDataAccess(auth);
    const callerClearanceRank = CONFIDENTIALITY_RANK[effective.maxConfidentialityLevel] ?? 0;

    const scopedRows = allSnapRows.filter((row) => {
      const rowRank = CONFIDENTIALITY_RANK[row.confidentiality_level || 'public'] ?? 0;
      if (rowRank > callerClearanceRank) return false;
      if (effective.isEnterprise) return true;
      if (effective.isStrictSelfOnly) {
        return row.owner_id === auth.user.id;
      }
      return effective.readDeptIds.has(row.department_id) || row.owner_id === auth.user.id;
    });

    const overallValue = computeAggregate(metric.aggregationType, scopedRows);
    const groupedRows: Array<{ dimension: string; value: number; sampleCount: number }> = [];

    if (groupBy) {
      const buckets = new Map<string, SnapshotRow[]>();
      for (const r of scopedRows) {
        const key = String(r[groupBy] || '未分类');
        const list = buckets.get(key) || [];
        list.push(r);
        buckets.set(key, list);
      }
      for (const [dimVal, items] of buckets.entries()) {
        groupedRows.push({
          dimension: dimVal,
          value: computeAggregate(metric.aggregationType, items),
          sampleCount: items.length,
        });
      }
      groupedRows.sort((a, b) => b.value - a.value);
    } else {
      groupedRows.push({
        dimension: '全授权范围汇总',
        value: overallValue,
        sampleCount: scopedRows.length,
      });
    }

    const latestSync = this.db.db
      .prepare('SELECT id, synced_at FROM analytics_ro_sync_log ORDER BY synced_at DESC LIMIT 1')
      .get() as { id?: string; synced_at?: string } | undefined;

    return {
      metric,
      groupBy,
      overallValue,
      totalSampleRows: scopedRows.length,
      rows: groupedRows,
      dataSource: {
        table: 'analytics_ro_workitems_snapshot',
        decoupledFromOltp: true,
        latestSyncBatchId: latestSync?.id || null,
        latestSyncedAt: latestSync?.synced_at || null,
      },
      rbacContext: {
        userId: auth.user.id,
        roleCode: auth.role.code,
        scope: effective.isEnterprise ? 'enterprise' : effective.isStrictSelfOnly ? 'self' : 'department',
        maxConfidentialityLevel: effective.maxConfidentialityLevel,
      },
    };
  }
}

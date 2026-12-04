import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { HAFlowDatabase } from '../server/db/database';
import { shiftDate, todayIso } from '../server/db/seedBootstrap';
import { SecurityService } from '../server/security/auditAndRbac';
import { executeFieldMapping, TransactionManager } from '../server/connectors/mappingAndTransaction';
import { evaluateConditionConfig, validateWorkflowDefinition } from '../server/connectors/workflowValidator';
import { parseModelJson, stripReasoningThinkTags } from '../server/llm/llmClient';
import { recommendAssignees } from '../server/skills/assigneeMatcher';
import { validateSevenElements } from '../server/skills/sevenElements';
import { FieldMapping, WORKFLOW_NODE_TYPES } from '../src/types/domain';
import {
  buildStandardManualDagPlan,
  extractDraftsByLocalRules,
  WHITELISTED_DAG_TOOLS,
} from '../src/utils/dagPlanBuilder';

describe('Unit Tests - Strict Seven Elements Validation (REQ-003)', () => {
  const db = new HAFlowDatabase(':memory:');
  const users = db.getUsers();
  const projects = db.getProjects();
  const today = todayIso();
  const nextWeek = shiftDate(7);
  after(() => db.close());

  it('passes when all 7 required elements are complete, valid, and consistent', () => {
    const res = validateSevenElements(
      {
        objective: '完成用友 ERP 应收结算单批量导出异步化改造',
        ownerId: users[0].id,
        startDate: today,
        dueDate: nextWeek,
        priority: 'P0',
        acceptanceCriteria: '5000 条单据导出耗时 < 8 秒且零 504 报错，附压测报告',
        projectId: projects[0].id,
      },
      { users, projects }
    );
    assert.equal(res.valid, true);
    assert.deepEqual(res.missingFields, []);
    assert.deepEqual(res.uncertainFields, []);
    assert.deepEqual(res.validationErrors, []);
  });

  it('blocks missing elements and explicitly enumerates missing fields', () => {
    const res = validateSevenElements(
      {
        objective: '优化对账导出',
        ownerId: '',
        startDate: '',
        dueDate: '',
        priority: 'P1',
        acceptanceCriteria: '',
        projectId: null,
      },
      { users, projects }
    );
    assert.equal(res.valid, false);
    assert.ok(res.missingFields.includes('责任人'));
    assert.ok(res.missingFields.includes('开始时间'));
    assert.ok(res.missingFields.includes('截止时间'));
    assert.ok(res.missingFields.includes('交付标准'));
    assert.ok(res.missingFields.includes('关联项目'));
  });

  it('detects uncertain placeholder markers (待定/TBD/未知) and refuses silent acceptance', () => {
    const res = validateSevenElements(
      {
        objective: '待定：跟进客户需求',
        ownerId: users[0].id,
        startDate: today,
        dueDate: nextWeek,
        priority: 'P1',
        acceptanceCriteria: 'TBD 后续确认',
        projectId: projects[0].id,
      },
      { users, projects }
    );
    assert.equal(res.valid, false);
    assert.ok(res.uncertainFields.includes('目标'));
    assert.ok(res.uncertainFields.includes('交付标准'));
  });

  it('rejects inverted date range (startDate > dueDate) and nonexistent owner/project', () => {
    const res = validateSevenElements(
      {
        objective: '完成安全日志留存配置',
        ownerId: 'usr-not-exist',
        startDate: shiftDate(10),
        dueDate: shiftDate(2),
        priority: 'P0',
        acceptanceCriteria: '180 天留存策略生效并完成巡检',
        projectId: 'PRJ-999',
      },
      { users, projects }
    );
    assert.equal(res.valid, false);
    assert.ok(res.validationErrors.some((e) => e.includes('开始时间') && e.includes('截止时间')));
    assert.ok(res.validationErrors.some((e) => e.includes('usr-not-exist')));
    assert.ok(res.validationErrors.some((e) => e.includes('PRJ-999')));
  });
});

describe('Unit Tests - Smart Assignee Matching Algorithm (REQ-006)', () => {
  const db = new HAFlowDatabase(':memory:');
  const users = db.getUsers();
  const departments = db.getDepartments();
  const projects = db.getProjects();
  const workItems = db.getWorkItems();
  after(() => db.close());

  it('ranks domain-matched available engineers/finance specialists at the top with score breakdown', () => {
    const res = recommendAssignees({
      title: '用友 ERP 应收财务对账差异核销',
      objective: '核对 11 月应收结算单与用友凭证差异，输出核销清单',
      requiredSkills: ['财务对账', '用友ERP'],
      departmentId: 'dept-fin',
      projectId: projects[0].id,
      estimatedEffortPoints: 5,
      users,
      departments,
      projects,
      workItems,
    });
    assert.equal(res.suitable, true);
    assert.ok(res.recommendedUserId);
    assert.ok(res.candidates.length >= 2);
    const top = res.candidates[0];
    assert.ok(top.totalScore >= 48);
    assert.ok(top.matchedSkills.includes('财务对账'));
    assert.ok(top.breakdown.skillScore > 0);
    assert.ok(top.reasons.length >= 2);
  });

  it('explicitly returns suitable=false ("无合适人员") when required specialty skill has zero matches', () => {
    const res = recommendAssignees({
      title: '芯片光刻机 EUV 真空腔体量子控制固件开发',
      objective: '使用 FPGA Verilog 编写亚纳米激光干涉仪闭环控制代码',
      requiredSkills: ['EUV光刻机光学', 'FPGA量子控制'],
      estimatedEffortPoints: 8,
      users,
      departments,
      projects,
      workItems,
    });
    assert.equal(res.suitable, false);
    assert.equal(res.recommendedUserId, null);
    assert.ok(res.noSuitableReason?.includes('无合适人员'));
    assert.ok(res.noSuitableReason?.includes('拒绝随机派单'));
  });
});

describe('Unit Tests - Data Mapping & Transformation Engine (REQ-013)', () => {
  const rules: FieldMapping[] = [
    {
      externalField: 'ticket.id',
      externalType: 'string',
      internalField: 'sourceExternalId',
      transformRule: '提取外部单号',
      targetType: 'string',
      required: true,
      onError: 'fail',
    },
    {
      externalField: 'ticket.priorityCode',
      externalType: 'enum',
      internalField: 'priority',
      transformRule: '枚举映射',
      targetType: 'string',
      enumMap: { HIGH: 'P0', MEDIUM: 'P1', LOW: 'P2' },
      defaultValue: 'P2',
      onError: 'default',
    },
    {
      externalField: 'ticket.amount',
      externalType: 'string',
      internalField: 'amount',
      transformRule: '金额转数值',
      targetType: 'number',
      onError: 'fail',
    },
    {
      externalField: 'ticket.dueAt',
      externalType: 'string',
      internalField: 'dueDate',
      transformRule: '时间转 ISO 日期',
      targetType: 'date',
      onError: 'fail',
    },
    {
      externalField: 'ticket.tags',
      externalType: 'string',
      internalField: 'tags',
      transformRule: '逗号转数组',
      targetType: 'array',
    },
  ];

  it('transforms nested JSON, enumMap, date, number, and array types cleanly', () => {
    const res = executeFieldMapping(
      {
        ticket: {
          id: 'ERP-2026-881',
          priorityCode: 'HIGH',
          amount: '128500.5',
          dueAt: '2026-12-05T10:30:00Z',
          tags: '对账,财务,加急',
        },
      },
      rules
    );
    assert.equal(res.success, true);
    assert.equal(res.mapped.sourceExternalId, 'ERP-2026-881');
    assert.equal(res.mapped.priority, 'P0');
    assert.equal(res.mapped.amount, 128500.5);
    assert.equal(res.mapped.dueDate, '2026-12-05');
    assert.deepEqual(res.mapped.tags, ['对账', '财务', '加急']);
  });

  it('reports explicit errors when required fields are missing or type cast fails', () => {
    const res = executeFieldMapping(
      {
        ticket: {
          priorityCode: 'UNKNOWN',
          amount: 'not-a-number',
          dueAt: 'invalid-date',
        },
      },
      rules
    );
    assert.equal(res.success, false);
    assert.ok(res.errors.some((e) => e.includes('ticket.id')));
    assert.ok(res.errors.some((e) => e.includes('ticket.amount')));
    assert.ok(res.errors.some((e) => e.includes('ticket.dueAt')));
    // UNKNOWN fell back to default P2 with warning
    assert.equal(res.mapped.priority, 'P2');
    assert.ok(res.warnings.length >= 1);
  });
});

describe('Unit Tests - Cross-System Transaction Idempotency & Compensation (REQ-015)', () => {
  const db = new HAFlowDatabase(':memory:');
  const security = new SecurityService(db);
  const txManager = new TransactionManager(db, security);
  after(() => db.close());

  it('deduplicates repeated calls with the same idempotencyKey', async () => {
    let execCount = 0;
    const key = 'idem-unit-dedup-001';
    const first = await txManager.executeIdempotent({
      idempotencyKey: key,
      operation: 'SYNC_ERP_TICKET',
      sourceSystem: '用友ERP',
      targetSystem: 'HAFlow',
      entityType: 'Signal',
      entityId: 'ERP-001',
      action: async () => {
        execCount += 1;
        return { accepted: true, count: execCount };
      },
      actorId: 'usr-lin',
      actorName: '林致远',
    });
    const second = await txManager.executeIdempotent({
      idempotencyKey: key,
      operation: 'SYNC_ERP_TICKET',
      sourceSystem: '用友ERP',
      targetSystem: 'HAFlow',
      entityType: 'Signal',
      entityId: 'ERP-001',
      action: async () => {
        execCount += 1;
        return { accepted: true, count: execCount };
      },
      actorId: 'usr-lin',
      actorName: '林致远',
    });

    assert.equal(execCount, 1);
    assert.equal(first.deduplicated, false);
    assert.equal(second.deduplicated, true);
    assert.deepEqual(second.result, first.result);
  });

  it('retries failed action and triggers automatic verified compensation rollback when retries are exhausted', async () => {
    let attempts = 0;
    let compensated = false;
    await assert.rejects(
      async () => {
        await txManager.executeIdempotent({
          idempotencyKey: 'idem-unit-comp-002',
          operation: 'WRITEBACK_SAP',
          sourceSystem: 'HAFlow',
          targetSystem: 'SAP',
          entityType: 'WorkItem',
          entityId: 'WI-1001',
          maxRetries: 1,
          baseBackoffMs: 20,
          action: async () => {
            attempts += 1;
            throw new Error('SAP OData 504 Gateway Timeout');
          },
          compensate: async (err, ctx) => {
            compensated = true;
            const evidenceId = `ev-unit-comp-${ctx.txId}`;
            db.upsertEvidence({
              id: evidenceId,
              type: '系统日志',
              title: 'SAP 回写失败补偿凭证',
              summary: `原异常：${err.message}`,
              sourceSystem: 'SAP',
              sourceExternalId: ctx.txId,
              createdAt: '2026-11-27 10:00:00',
              createdBy: '林致远',
              relatedWorkItemId: 'WI-1001',
            });
            const verified = db.getEvidence().some((e) => e.id === evidenceId);
            return {
              executed: true,
              verified,
              summary: `已自动回滚本地同步状态并写入补偿凭证 ${evidenceId}（原因：${err.message}）`,
              actionsTaken: [`写入补偿凭证 ${evidenceId}`],
              affectedEntityIds: ['WI-1001'],
              evidenceId,
            };
          },
          actorId: 'usr-lin',
          actorName: '林致远',
        });
      },
      /504 Gateway Timeout/
    );

    assert.equal(attempts, 2); // initial + 1 retry
    assert.equal(compensated, true);
    const tx = db.getTransactionByIdempotencyKey('idem-unit-comp-002');
    assert.equal(tx?.status, '已补偿回滚');
    assert.equal(tx?.compensationVerified, true);
    const consistency = txManager.checkConsistency();
    assert.ok(consistency.compensatedCount >= 1);
    assert.equal(consistency.orphanSignals, 0);
  });
});

describe('Unit Tests - Canonical Workflow Node Validation & Safe Condition Evaluator', () => {
  const db = new HAFlowDatabase(':memory:');
  const sources = db.getSources();
  after(() => db.close());

  it('validates canonical WORKFLOW_NODE_TYPES, required node configs, explicit edges, and rejects cycles/invalid types', () => {
    assert.ok(WORKFLOW_NODE_TYPES.includes('trigger'));
    assert.ok(WORKFLOW_NODE_TYPES.includes('mapping'));
    assert.ok(WORKFLOW_NODE_TYPES.includes('condition'));
    assert.ok(WORKFLOW_NODE_TYPES.includes('approval'));
    assert.ok(WORKFLOW_NODE_TYPES.includes('action'));
    assert.ok(WORKFLOW_NODE_TYPES.includes('exception'));
    assert.ok(WORKFLOW_NODE_TYPES.includes('target'));

    const validResult = validateWorkflowDefinition(
      {
        name: '标准跨系统条件与补偿流程',
        sourceConnectorId: 'src-yonyou',
        targetConnectorId: 'src-sap',
        nodes: [
          { id: 'n1', type: 'trigger', label: '用友触发器', config: { eventType: 'invoice_sync' } },
          { id: 'n2', type: 'mapping', label: '字段映射', config: { sourceConnectorId: 'src-yonyou' } },
          { id: 'n3', type: 'condition', label: '高优先级判断', config: { field: 'priority', operator: 'in', value: ['P0', 'P1'] } },
          { id: 'n4', type: 'target', label: '写入 SAP', config: { connectorId: 'src-sap', writebackStatus: '已同步' } },
          { id: 'n5', type: 'exception', label: '失败补偿', config: { maxRetries: 2, compensationAction: 'rollback_all' } },
        ],
        edges: [
          { id: 'e1', source: 'n1', target: 'n2', branch: 'default' },
          { id: 'e2', source: 'n2', target: 'n3', branch: 'default' },
          { id: 'e3', source: 'n3', target: 'n4', branch: 'true' },
          { id: 'e4', source: 'n4', target: 'n5', branch: 'on_error' },
        ],
      },
      sources
    );
    assert.equal(validResult.valid, true, `预期有效工作流通过校验，实际错误：${validResult.errors.join('；')}`);
    assert.equal(validResult.normalizedEdges.length, 4);

    // Reject missing condition config & unknown node type
    const invalidResult = validateWorkflowDefinition(
      {
        name: '缺陷流程',
        sourceConnectorId: 'src-yonyou',
        targetConnectorId: 'src-sap',
        nodes: [
          { id: 'n1', type: 'trigger', label: '触发器', config: {} },
          { id: 'n2', type: 'condition', label: '缺少字段条件', config: { operator: 'eq' } },
          { id: 'n3', type: 'invalid_node' as never, label: '非法节点', config: {} },
        ],
        edges: [
          { id: 'e1', source: 'n1', target: 'n2', branch: 'default' },
          { id: 'e2', source: 'n2', target: 'n3', branch: 'true' },
        ],
      },
      sources
    );
    assert.equal(invalidResult.valid, false);
    assert.ok(invalidResult.errors.some((e) => e.includes('config.field')));
    assert.ok(invalidResult.errors.some((e) => e.includes('非法类型')));
  });

  it('evaluates nested condition operators safely without eval()', () => {
    const r1 = evaluateConditionConfig(
      { field: 'order.amount', operator: 'gte', value: 10000 },
      { order: { amount: 25000 } }
    );
    assert.equal(r1.matched, true);

    const r2 = evaluateConditionConfig(
      { field: 'priority', operator: 'in', value: ['P0', 'P1'] },
      { priority: 'P2' }
    );
    assert.equal(r2.matched, false);

    const r3 = evaluateConditionConfig(
      { field: 'title', operator: 'contains', value: 'ERP' },
      { title: '用友 ERP 对账异常' }
    );
    assert.equal(r3.matched, true);
  });
});

describe('Unit Tests - Offline Whitelisted DAG Builder & Zero-Fabrication Local Splitter', () => {
  const db = new HAFlowDatabase(':memory:');
  const users = db.getUsers();
  const projects = db.getProjects();
  const workItems = db.getWorkItems();
  after(() => db.close());

  it('builds a 4-node DAG bound strictly to built-in SQLite whitelisted tools without LLM key', () => {
    const plan = buildStandardManualDagPlan(workItems[0], 'agt-exec');
    assert.equal(plan.planNodes.length, 4);
    const safeTools = new Set(
      WHITELISTED_DAG_TOOLS.filter((t) => !t.requiresExternalConnector).map((t) => t.name)
    );
    for (const node of plan.planNodes) {
      assert.ok(node.toolName && safeTools.has(node.toolName), `节点 ${node.id} 绑定了非内置安全工具 ${node.toolName}`);
    }
    assert.deepEqual(plan.planNodes[0].prerequisites, []);
    assert.deepEqual(plan.planNodes[1].prerequisites, ['N1']);
    assert.deepEqual(plan.planNodes[2].prerequisites, ['N1']);
    assert.deepEqual(plan.planNodes[3].prerequisites, ['N2', 'N3']);
  });

  it('extracts multi-item meeting minutes locally without fabricating missing 7 elements', () => {
    const sample = [
      `1. 请 ${users[0].name} 负责完成 ${projects[0].code} P0 接口压测，2026-12-01 至 2026-12-05，交付标准为 5000 条单据耗时小于 8 秒`,
      '2. 梳理仓储异常对账单据并核验差异',
    ].join('\n');
    const drafts = extractDraftsByLocalRules(sample, '周会纪要', users, projects);
    assert.equal(drafts.length, 2);
    // First draft extracted explicit values
    assert.equal(drafts[0].ownerId, users[0].id);
    assert.equal(drafts[0].projectId, projects[0].id);
    assert.equal(drafts[0].priority, 'P0');
    assert.equal(drafts[0].startDate, '2026-12-01');
    assert.equal(drafts[0].dueDate, '2026-12-05');
    assert.ok(drafts[0].acceptanceCriteria.includes('5000 条单据'));
    assert.deepEqual(drafts[0].missingFields, []);
    // Second draft leaves unmentioned fields strictly empty (no fabricated defaults)
    assert.equal(drafts[1].ownerId, '');
    assert.equal(drafts[1].startDate, '');
    assert.equal(drafts[1].dueDate, '');
    assert.equal(drafts[1].priority, '');
    assert.equal(drafts[1].projectId, null);
    assert.ok(drafts[1].missingFields.includes('责任人'));
    assert.ok(drafts[1].missingFields.includes('开始时间'));
    assert.ok(drafts[1].missingFields.includes('截止时间'));
  });
});

describe('Unit Tests - LLM Reasoning <think> Tag Filtering (oMLX / DeepSeek / Qwen3)', () => {
  it('strips paired <think>/<thinking> blocks, prompt-injected dangling </think>, and markdown fences before JSON.parse', () => {
    const paired = '<think>\n先分析 JSON 字段 {"ignored": true}\n</think>\n```json\n{"ok":true,"count":3}\n```';
    assert.deepEqual(parseModelJson<{ ok: boolean; count: number }>(paired), { ok: true, count: 3 });

    const dangling = '模型思考过程：准备返回结果\n</think>\n{"status":"ready","items":[1,2]}';
    assert.deepEqual(parseModelJson<{ status: string; items: number[] }>(dangling), { status: 'ready', items: [1, 2] });

    const thinkingTag = '<THINKING>internal chain</THINKING> [{"id":"a"}]';
    assert.equal(stripReasoningThinkTags(thinkingTag), '[{"id":"a"}]');
    assert.deepEqual(parseModelJson<Array<{ id: string }>>(thinkingTag), [{ id: 'a' }]);
  });

  it('throws explicit parse error when remaining content is not valid JSON', () => {
    assert.throws(() => parseModelJson('<think>reasoning</think>not json at all'), /模型输出非合法 JSON/);
  });
});


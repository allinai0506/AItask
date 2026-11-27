import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { HAFlowDatabase } from '../server/db/database';
import { shiftDate, todayIso } from '../server/db/seedBootstrap';
import { EnterpriseLLMClient, LLMCallOptions, LLMCallResult } from '../server/llm/llmClient';
import { Signal, WorkDiscovery, WorkItem } from '../src/types/domain';

async function apiReq(
  baseUrl: string,
  method: string,
  path: string,
  token?: string,
  body?: unknown
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const resp = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: resp.status, data };
}

class DiscoveryHarnessLLMClient extends EnterpriseLLMClient {
  public lastUserPrompt = '';

  public getStatus() {
    return {
      provider: 'gemini' as const,
      model: 'gemini-4-hydrogen (discovery-test-harness)',
      configured: true,
      privateMode: false,
      message: 'Discovery test LLM harness active',
    };
  }

  public async generateJson<T>(options: LLMCallOptions): Promise<LLMCallResult<T>> {
    this.lastUserPrompt = options.userPrompt;
    return {
      model: 'gemini-4-hydrogen-test',
      provider: 'gemini',
      latencyMs: 12,
      data: {
        discoveries: [
          {
            // Grounded candidate citing real DB signals, tasks, and dependency edge + 1 hallucinated ID to test stripping
            category: '重复问题聚簇',
            title: '跨钉钉与飞书渠道重复上报金蝶凭证回写 504 超时并阻塞下游结账链路',
            problemSummary:
              '钉钉与飞书渠道连续上报金蝶凭证接口 504 超时，且依赖图谱显示 WI-D-ROOT 已阻塞下游结账任务 WI-D-DOWN。',
            relatedSignalIds: ['SIG-D-1', 'SIG-D-2', 'SIG-HALLUCINATED-999'],
            relatedWorkItemIds: ['WI-D-ROOT', 'WI-D-DOWN'],
            relatedDependencyIds: ['dep-d-chain-1'],
            evidenceSummary: '关联钉钉 SIG-D-1、飞书 SIG-D-2、任务 WI-D-ROOT/WI-D-DOWN 与阻塞依赖 dep-d-chain-1。',
            aiReasoning: '多渠道重复出现相同金蝶 504 故障且已触发跨部门依赖阻塞，建议经人工审批创建专项协同任务。',
            suggestedActionType: '创建任务',
            suggestedActionLabel: '补齐七要素后审批创建金蝶凭证稳定性治理任务',
            impactScope: '研发部 · 财务部',
            priority: 'P0',
            confidence: 0.91,
            // Deliberately set false to verify DB counter-evidence engine still surfaces real DB counter-evidence!
            hasCounterEvidence: false,
            counterEvidenceDetail: null,
          },
          {
            // Pure fabrication referencing ONLY non-existent IDs -> MUST be rejected by anti-fabrication gate
            category: '潜在专项项目',
            title: '虚构的海外区块链结算平台重大故障',
            problemSummary: '编造了不存在的信号与任务，声称影响 99 家客户与 5000 万元。',
            relatedSignalIds: ['SIG-FAKE-001', 'SIG-FAKE-002'],
            relatedWorkItemIds: ['WI-FAKE-888'],
            relatedDependencyIds: ['dep-fake-777'],
            evidenceSummary: '编造证据',
            aiReasoning: '编造推理',
            suggestedActionType: '创建项目',
            suggestedActionLabel: '编造立项',
            impactScope: '虚构部门',
            priority: 'P0',
            confidence: 0.95,
            hasCounterEvidence: false,
            counterEvidenceDetail: null,
          },
        ],
      } as unknown as T,
    };
  }
}

function makeSignal(overrides: Partial<Signal> & { id: string; title: string; sourceSystem: string }): Signal {
  return {
    sourceId: 'src-dingtalk',
    sourceExternalId: `EXT-${overrides.id}`,
    summary: overrides.title,
    rawContent: overrides.title,
    receivedAt: `${shiftDate(0)} 10:00`,
    relatedUserIds: ['usr-zhao'],
    status: '待 AI 处理',
    aiRecognizedIntent: '待分析业务告警信号',
    aiConfidence: 0.85,
    aiReasoning: '外部渠道原始上报信号',
    aiSuggestedAction: '创建新任务',
    processingHistory: [],
    ...overrides,
  };
}

function makeWorkItem(overrides: Partial<WorkItem> & { id: string; title: string }): WorkItem {
  return {
    description: overrides.title,
    sourceSystem: '人工提交',
    sourceExternalId: `TEST-${overrides.id}`,
    objective: '完成金蝶凭证回写稳定性闭环验证',
    ownerId: 'usr-zhao',
    assigneeType: 'human',
    assigneeId: 'usr-zhao',
    departmentId: 'dept-rd',
    startDate: shiftDate(-6),
    dueDate: shiftDate(3),
    priority: 'P1',
    acceptanceCriteria: '回归压测零超时且凭证金额核对一致',
    projectId: 'PRJ-101',
    status: '进行中',
    complexity: '中',
    effortPoints: 5,
    businessValueCategory: '研发效能',
    requiredSkills: ['后端开发'],
    subtasks: [],
    comments: [],
    attachments: [],
    evidenceIds: [],
    lastUpdatedAt: `${shiftDate(0)} 10:00`,
    ...overrides,
  };
}

describe('AI Proactive Work Discovery (Real-DB Analysis, Multi-Source, Recurring, Evidence Chain, Counter-Evidence, Anti-Fabrication, Human Approval)', () => {
  let server: http.Server;
  let db: HAFlowDatabase;
  let llmHarness: DiscoveryHarnessLLMClient;
  let baseUrl = '';
  let execToken = '';
  let memberToken = '';
  let synthesizedDiscId = '';

  before(async () => {
    llmHarness = new DiscoveryHarnessLLMClient();
    const haflow = createHAFlowApp({ dbPath: ':memory:', llmClient: llmHarness });
    db = haflow.db;
    server = http.createServer(haflow.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind discovery test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const testPwd = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
    const execLogin = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, { userId: 'usr-shen', password: testPwd });
    assert.equal(execLogin.status, 200);
    execToken = String(execLogin.data.token);

    const memberLogin = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, { userId: 'usr-he', password: testPwd });
    assert.equal(memberLogin.status, 200);
    memberToken = String(memberLogin.data.token);

    // Seed real SQLite signals (2 distinct channels: 钉钉 & 飞书), tasks, and dependency chain
    db.upsertSignal(
      makeSignal({
        id: 'SIG-D-1',
        sourceSystem: '钉钉',
        sourceExternalId: 'DT-KD-504-01',
        title: '金蝶凭证回写接口 504 超时导致华东财务日结阻塞',
        summary: '华东财务通过钉钉上报金蝶凭证回写 504 超时异常',
        rawContent: '金蝶 凭证 接口 504 超时 华东 财务 阻塞',
        receivedAt: `${shiftDate(-1)} 14:20`,
      })
    );
    db.upsertSignal(
      makeSignal({
        id: 'SIG-D-2',
        sourceId: 'src-feishu',
        sourceSystem: '飞书',
        sourceExternalId: 'FS-KD-504-02',
        title: '飞书交付群再次反馈金蝶凭证 504 超时重试失败',
        summary: '飞书群重复上报金蝶凭证接口 504 超时，影响月度凭证归档',
        rawContent: '金蝶 凭证 接口 504 超时 华东 飞书 阻塞',
        receivedAt: `${shiftDate(0)} 09:30`,
      })
    );
    db.upsertWorkItem(
      makeWorkItem({
        id: 'WI-D-ROOT',
        title: '排查金蝶凭证回写网关 504 超时瓶颈',
        dueDate: shiftDate(-2), // Overdue
        priority: 'P0',
        status: '阻塞',
        projectId: 'PRJ-101',
      })
    );
    db.upsertWorkItem(
      makeWorkItem({
        id: 'WI-D-DOWN',
        title: '完成华东区金蝶月度凭证终审封账',
        ownerId: 'usr-wu',
        assigneeId: 'usr-wu',
        departmentId: 'dept-fin',
        dueDate: shiftDate(1),
        priority: 'P0',
        status: '阻塞',
        projectId: 'PRJ-101',
      })
    );
    // Healthy sibling item in PRJ-101 -> provides real DB counter-evidence / boundary contrast
    db.upsertWorkItem(
      makeWorkItem({
        id: 'WI-D-HEALTHY',
        title: '华北区旧版凭证离线导出对账核验',
        status: '已完成',
        projectId: 'PRJ-101',
      })
    );
    db.upsertDependency({
      id: 'dep-d-chain-1',
      fromWorkItemId: 'WI-D-ROOT',
      toWorkItemId: 'WI-D-DOWN',
      type: 'blocks',
      note: '金蝶凭证 504 超时未修复前下游无法封账',
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1. Real-DB graph analysis detects multi-source correlations, recurring issues, and dependency chains directly from SQLite', async () => {
    const res = await apiReq(baseUrl, 'GET', '/api/discoveries/analysis', execToken);
    assert.equal(res.status, 200);

    const multi = res.data.multiSourceCorrelations as Array<{
      sourceSystems: string[];
      signalIds: string[];
      workItemIds: string[];
    }>;
    const recurring = res.data.recurringIssues as Array<{
      signalIds: string[];
      occurrenceCount: number;
    }>;
    const chains = res.data.dependencyChains as Array<{
      rootWorkItemId: string;
      downstreamWorkItemIds: string[];
      dependencyIds: string[];
      isOverdue: boolean;
    }>;

    assert.ok(
      multi.some(
        (c) =>
          c.signalIds.includes('SIG-D-1') &&
          c.signalIds.includes('SIG-D-2') &&
          c.sourceSystems.includes('钉钉') &&
          c.sourceSystems.includes('飞书')
      ),
      'Must correlate SIG-D-1 (钉钉) and SIG-D-2 (飞书) across distinct source systems'
    );

    assert.ok(
      recurring.some(
        (r) =>
          r.signalIds.includes('SIG-D-1') &&
          r.signalIds.includes('SIG-D-2') &&
          r.occurrenceCount >= 2
      ),
      'Must identify recurring issue across SIG-D-1 and SIG-D-2'
    );

    assert.ok(
      chains.some(
        (ch) =>
          ch.rootWorkItemId === 'WI-D-ROOT' &&
          ch.downstreamWorkItemIds.includes('WI-D-DOWN') &&
          ch.dependencyIds.includes('dep-d-chain-1') &&
          ch.isOverdue === true
      ),
      'Must detect real dependency blocking chain WI-D-ROOT -> WI-D-DOWN from task_dependencies'
    );
  });

  it('2. Synthesis enforces anti-fabrication gate: strips hallucinated IDs, rejects pure fabrications, builds SQLite evidence chain + real DB counter-evidence, and creates pending Approval', async () => {
    const workItemsBefore = db.getWorkItems().length;
    const projectsBefore = db.getProjects().length;

    const synthRes = await apiReq(baseUrl, 'POST', '/api/discoveries/synthesize', execToken);
    assert.equal(synthRes.status, 201);

    // Prompt passed to LLM MUST contain real task_dependencies context
    assert.ok(
      llmHarness.lastUserPrompt.includes('dep-d-chain-1'),
      'LLM prompt must include real task_dependencies from SQLite'
    );

    const created = synthRes.data.created as WorkDiscovery[];
    const rejected = synthRes.data.rejectedHallucinations as Array<{
      title: string;
      hallucinatedIds: string[];
    }>;

    // Candidate B (pure hallucination) MUST be rejected and NEVER persisted
    assert.equal(created.length, 1, 'Only the grounded discovery may be persisted');
    assert.equal(rejected.length, 1, 'Purely fabricated discovery must be rejected');
    assert.ok(rejected[0].title.includes('虚构'));
    assert.ok(
      !db.getDiscoveries().some((d) => d.title.includes('虚构')),
      'Fabricated discovery must never exist in SQLite'
    );

    const disc = created[0];
    synthesizedDiscId = disc.id;

    // Hallucinated ID SIG-HALLUCINATED-999 MUST be stripped and logged in factVerification
    assert.deepEqual(disc.relatedSignalIds, ['SIG-D-1', 'SIG-D-2']);
    assert.ok(!disc.relatedSignalIds.includes('SIG-HALLUCINATED-999'));
    assert.ok(disc.factVerification?.strippedHallucinatedIds.includes('SIG-HALLUCINATED-999'));
    assert.ok(disc.relatedDependencyIds?.includes('dep-d-chain-1'));

    // Multi-source systems & structured SQLite-hydrated evidence chain
    assert.ok(disc.sourceSystems?.includes('钉钉') && disc.sourceSystems?.includes('飞书'));
    assert.ok(disc.evidenceChain?.some((e) => e.kind === 'signal' && e.id === 'SIG-D-1'));
    assert.ok(disc.evidenceChain?.some((e) => e.kind === 'work_item' && e.id === 'WI-D-ROOT'));
    assert.ok(disc.evidenceChain?.some((e) => e.kind === 'dependency' && e.id === 'dep-d-chain-1'));

    // Real DB counter-evidence must be populated even though LLM returned hasCounterEvidence: false
    assert.equal(disc.hasCounterEvidence, true);
    assert.ok(
      disc.counterEvidenceDetail && disc.counterEvidenceDetail.includes('PRJ-101'),
      'Real-DB counter-evidence must cite real healthy sibling items in PRJ-101'
    );

    // Must NOT fabricate 7-element task draft fields
    assert.equal(disc.suggestedWorkItemDraft?.ownerId, '');
    assert.equal(disc.suggestedWorkItemDraft?.dueDate, '');
    assert.equal(disc.suggestedWorkItemDraft?.acceptanceCriteria, '');

    // Must require human approval: status = 待评估, pending Approval created, zero auto-created projects/tasks
    assert.equal(disc.status, '待评估');
    assert.equal(db.getWorkItems().length, workItemsBefore, 'Must NOT auto-create WorkItems before human approval');
    assert.equal(db.getProjects().length, projectsBefore, 'Must NOT auto-create Projects before human approval');
    const pendingApproval = db
      .getApprovals()
      .find((a) => a.targetType === 'discovery' && a.targetId === disc.id && a.status === '待审批');
    assert.ok(pendingApproval, 'Must create pending human Approval record for every synthesized discovery');
  });

  it('3. Enforces human approval RBAC, strict 7-element validation (no silent fabrication), duplicate-approval guard, and real link-existing evidence attachment', async () => {
    assert.ok(synthesizedDiscId);

    // A. Unauthorized MEMBER receives 403 on approve-task, approve-project, link-existing, and ignore
    const denyTask = await apiReq(baseUrl, 'POST', `/api/discoveries/${synthesizedDiscId}/approve-task`, memberToken, {});
    assert.equal(denyTask.status, 403);
    const denyIgnore = await apiReq(baseUrl, 'POST', `/api/discoveries/${synthesizedDiscId}/ignore`, memberToken, { reason: '越权' });
    assert.equal(denyIgnore.status, 403);
    const denyLink = await apiReq(baseUrl, 'POST', `/api/discoveries/${synthesizedDiscId}/link-existing`, memberToken, {
      workItemId: 'WI-D-ROOT',
    });
    assert.equal(denyLink.status, 403);

    // B. Approving task WITHOUT completing strict 7 elements MUST fail with HTTP 400 (no silent fabrication!)
    const incompleteApprove = await apiReq(
      baseUrl,
      'POST',
      `/api/discoveries/${synthesizedDiscId}/approve-task`,
      execToken,
      {}
    );
    assert.equal(incompleteApprove.status, 400);
    const missing = incompleteApprove.data.missingFields as string[];
    assert.ok(missing.includes('责任人'));
    assert.ok(missing.includes('开始时间'));
    assert.ok(missing.includes('截止时间'));
    assert.ok(missing.includes('交付标准'));

    // C. Human approver completes all 7 elements -> creates formal WorkItem + Evidence + resolves Approval
    const okApprove = await apiReq(
      baseUrl,
      'POST',
      `/api/discoveries/${synthesizedDiscId}/approve-task`,
      execToken,
      {
        draft: {
          title: '根治金蝶凭证回写 504 超时并解除下游封账阻塞',
          objective: '优化金蝶凭证批量回写队列并解除 WI-D-ROOT 对 WI-D-DOWN 的阻塞',
          ownerId: 'usr-zhao',
          startDate: todayIso(),
          dueDate: shiftDate(4),
          priority: 'P0',
          projectId: 'PRJ-101',
          acceptanceCriteria: '50 并发凭证回写 P99 < 2s 且下游封账回归通过',
        },
      }
    );
    assert.equal(okApprove.status, 201);
    const createdWi = okApprove.data as unknown as WorkItem;
    assert.equal(createdWi.status, '待开始');
    assert.ok(createdWi.evidenceIds.length >= 1, 'Approved task must retain traceable discovery evidence');

    // Approval record must now be 已批准
    const decidedApproval = db
      .getApprovals()
      .find((a) => a.targetType === 'discovery' && a.targetId === synthesizedDiscId);
    assert.equal(decidedApproval?.status, '已批准');

    // Duplicate approval attempt MUST return 409 Conflict
    const dupApprove = await apiReq(
      baseUrl,
      'POST',
      `/api/discoveries/${synthesizedDiscId}/approve-task`,
      execToken,
      {}
    );
    assert.equal(dupApprove.status, 409);

    // D. Real link-existing on seeded DISC-302 attaches Evidence to WI-1004 & resolves Approval
    const beforeEvCount = db.getWorkItems().find((w) => w.id === 'WI-1004')?.evidenceIds.length || 0;
    const linkRes = await apiReq(baseUrl, 'POST', '/api/discoveries/DISC-302/link-existing', execToken, {
      workItemId: 'WI-1004',
      note: '经人工审批归并至 WI-1004 统筹解阻',
    });
    assert.equal(linkRes.status, 200);
    const linkedWi = db.getWorkItems().find((w) => w.id === 'WI-1004')!;
    assert.equal(linkedWi.evidenceIds.length, beforeEvCount + 1, 'link-existing must attach real Evidence to target WorkItem');
    const updatedDisc302 = db.getDiscoveries().find((d) => d.id === 'DISC-302')!;
    assert.equal(updatedDisc302.status, '已批准');
    assert.equal(updatedDisc302.linkedWorkItemId, 'WI-1004');

    // E. approve-project rejects incomplete subtask 7-elements (400), and succeeds with complete 7-elements (201)
    const badProj = await apiReq(baseUrl, 'POST', '/api/discoveries/DISC-301/approve-project', execToken, {
      customProject: {
        name: '测试立项校验',
        objective: '验证子任务七要素拦截',
        ownerId: 'usr-lin',
        departmentId: 'dept-prod',
        priority: 'P0',
        subtasks: [
          {
            title: '缺少交付标准与截止日期的子任务',
            objective: '测试拦截',
            departmentId: 'dept-rd',
            ownerId: 'usr-zhao',
            assigneeType: 'human',
            assigneeId: 'usr-zhao',
            dueDate: '',
            acceptanceCriteria: '',
          },
        ],
      },
    });
    assert.equal(badProj.status, 400);
    assert.ok(Array.isArray(badProj.data.subtaskErrors));

    const okProj = await apiReq(baseUrl, 'POST', '/api/discoveries/DISC-301/approve-project', execToken, {
      customProject: {
        name: '跨区域 ERP 对账稳定性根治专项',
        objective: '彻底消除华东/华南大客户对账 504 超时与冲红尾差',
        ownerId: 'usr-lin',
        departmentId: 'dept-prod',
        priority: 'P0',
        startDate: todayIso(),
        endDate: shiftDate(10),
        subtasks: [
          {
            title: '统一 ERP 税率与冲红精度契约',
            objective: '产品财务研发三方确认精度契约',
            departmentId: 'dept-prod',
            ownerId: 'usr-lin',
            assigneeType: 'human',
            assigneeId: 'usr-he',
            startDate: todayIso(),
            dueDate: shiftDate(4),
            acceptanceCriteria: '三方联合签字确认精度契约文档',
          },
          {
            title: '部署异步对账网关并回归压测',
            objective: '消除大批量明细 504 超时',
            departmentId: 'dept-rd',
            ownerId: 'usr-chen',
            assigneeType: 'agent',
            assigneeId: 'agt-exec',
            startDate: shiftDate(4),
            dueDate: shiftDate(9),
            acceptanceCriteria: '50 并发 P99 <= 2.0s 且回归全通过',
          },
        ],
      },
    });
    assert.equal(okProj.status, 201);
    const createdProject = okProj.data.project as { id: string };
    const createdSubtasks = okProj.data.workItems as WorkItem[];
    assert.equal(createdSubtasks.length, 2);
    assert.ok(
      db
        .getDependencies()
        .some(
          (d) => d.fromWorkItemId === createdSubtasks[0].id && d.toWorkItemId === createdSubtasks[1].id
        ),
      'Approved project must create sequential dependency edges between subtasks'
    );
    const disc301 = db.getDiscoveries().find((d) => d.id === 'DISC-301');
    assert.equal(disc301?.createdProjectId, createdProject.id);
  });

  it('4. Real LLM fail-closed: returns 503 LLM_NOT_CONFIGURED when GEMINI_API_KEY is unset (zero fake AI)', async () => {
    const savedKey = process.env.GEMINI_API_KEY;
    const savedProvider = process.env.LLM_PROVIDER;
    try {
      delete process.env.GEMINI_API_KEY;
      process.env.LLM_PROVIDER = 'gemini';

      const strictApp = createHAFlowApp({ dbPath: ':memory:' });
      const strictServer = http.createServer(strictApp.app);
      await new Promise<void>((resolve) => strictServer.listen(0, '127.0.0.1', () => resolve()));
      const addr = strictServer.address();
      if (!addr || typeof addr === 'string') throw new Error('Failed to bind strict discovery server');
      const strictUrl = `http://127.0.0.1:${addr.port}`;

      const login = await apiReq(strictUrl, 'POST', '/api/auth/login', undefined, {
        userId: 'usr-shen',
        password: process.env.DEMO_USER_PASSWORD || 'Haflow@2026',
      });
      assert.equal(login.status, 200);
      const token = String(login.data.token);

      const synthFail = await apiReq(strictUrl, 'POST', '/api/discoveries/synthesize', token);
      assert.equal(synthFail.status, 503);
      assert.equal(synthFail.data.code, 'LLM_NOT_CONFIGURED');

      await new Promise<void>((resolve) => strictServer.close(() => resolve()));
    } finally {
      if (savedKey !== undefined) process.env.GEMINI_API_KEY = savedKey;
      if (savedProvider !== undefined) process.env.LLM_PROVIDER = savedProvider;
      else delete process.env.LLM_PROVIDER;
    }
  });
});

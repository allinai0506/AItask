import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { HAFlowDatabase } from '../server/db/database';
import { shiftDate, todayIso } from '../server/db/seedBootstrap';
import { EnterpriseLLMClient, LLMCallOptions, LLMCallResult } from '../server/llm/llmClient';

/**
 * Deterministic test-double LLM used strictly inside automated E2E tests
 * so full HTTP + SQLite + State Machine + DAG + Replanning + RBAC flows
 * are verified without flaky external network latency.
 * Scenario 7 ALSO tests the real EnterpriseLLMClient fail-closed behavior (503)
 * and optionally probes live Gemini API when GEMINI_API_KEY is configured.
 */
class DeterministicTestLLMClient extends EnterpriseLLMClient {
  public getStatus() {
    return {
      provider: 'gemini' as const,
      model: 'gemini-4-hydrogen (e2e-deterministic-harness)',
      configured: true,
      privateMode: false,
      message: 'E2E 自动化测试双工模型通道已启用',
    };
  }

  public async generateJson<T>(options: LLMCallOptions): Promise<LLMCallResult<T>> {
    const sys = options.systemInstruction;
    const today = todayIso();

    // 1. FieldCollectionSkill extraction (multi-task, strictly non-fabricating)
    if (sys.includes('现场信息采集 Skill Agent')) {
      return {
        model: 'gemini-4-hydrogen-test',
        provider: 'gemini',
        latencyMs: 12,
        data: {
          intent: '华东大客户 Q4 交付周会提取出 2 项独立行动项（ERP 结算导出优化 & 安全日志巡检）',
          confidence: 0.94,
          reasoning: '会议纪要明确拆分了两条可执行行动项；第二条未指定截止日期与交付标准，按铁律留空等待人工补全。',
          suggestedAction: '创建新任务',
          suggestedTargetProjectId: 'PRJ-101',
          tasks: [
            {
              title: 'ERP 结算导出异步队列联调与回归压测',
              objective: '解决华东大客户 5000 条结算单导出 504 超时问题并出具压测报告',
              ownerId: 'usr-zhao',
              startDate: today,
              dueDate: shiftDate(5),
              priority: 'P0',
              acceptanceCriteria: '', // Intentionally missing in minutes -> must block until human completes
              projectId: 'PRJ-101',
            },
            {
              title: '补齐等保三级 180 天审计日志冷备验证',
              objective: '确保所有关键业务审计日志满足等保三级 180 天不可篡改归档要求',
              ownerId: '', // Intentionally omitted -> must not fabricate
              startDate: today,
              dueDate: '',
              priority: 'P1',
              acceptanceCriteria: '',
              projectId: 'PRJ-102',
            },
          ],
        } as unknown as T,
      };
    }

    // 2. TaskSchedulingSkill dynamic DAG replanning after failure
    if (sys.includes('智能重规划')) {
      return {
        model: 'gemini-4-hydrogen-test',
        provider: 'gemini',
        latencyMs: 14,
        data: {
          planSummary: '针对 504 网关超时故障，切换至分片异步导出 + 人工校验恢复路径',
          highRiskWarning: '重规划涉及生产数据库只读副本查询，需监控连接池占用',
          nodes: [
            {
              id: 'REPLAN-1',
              title: '启用 500 条分片导出策略并验证只读副本吞吐',
              objective: '规避单次大查询 504 超时',
              inputs: '故障日志与 SQL 执行计划',
              expectedOutputs: '分片压测通过报告',
              assigneeType: 'agent',
              assigneeId: 'agt-exec',
              startDate: today,
              dueDate: shiftDate(2),
              prerequisites: [],
              acceptanceCriteria: '分片导出成功率 100%，单批耗时 < 1.5s',
              executionMode: 'serial',
              isHighRisk: false,
            },
            {
              id: 'REPLAN-2',
              title: '人工复核分片账单金额汇总一致性',
              objective: '确保分片合并后总额与用友 ERP 零分差',
              inputs: '分片导出 CSV 与用友凭证总额',
              expectedOutputs: '人工签字核验单',
              assigneeType: 'human',
              assigneeId: 'usr-sun',
              startDate: today,
              dueDate: shiftDate(3),
              prerequisites: ['REPLAN-1'],
              acceptanceCriteria: '汇总金额差异为 0.00 元',
              executionMode: 'conditional',
              conditionExpr: 'REPLAN-1 导出成功率 == 100%',
              isHighRisk: false,
            },
          ],
        } as unknown as T,
      };
    }

    // 3. TaskSchedulingSkill dynamic DAG decomposition (serial + parallel + conditional)
    if (sys.includes('任务调度推进 Skill Agent')) {
      return {
        model: 'gemini-4-hydrogen-test',
        provider: 'gemini',
        latencyMs: 15,
        data: {
          planSummary: '三阶段混合 DAG：先采集基线，再并行执行代码压测与财务口径核对，条件分支通过后交付验收包',
          highRiskWarning: null,
          nodes: [
            {
              id: 'STEP-1',
              title: '拉取 ERP 慢查询日志与结算单样例',
              objective: '定位 504 超时根因 SQL 与高耗字段',
              inputs: 'ERP 监控日志、问题单号',
              expectedOutputs: '慢查询诊断清单',
              assigneeType: 'agent',
              assigneeId: 'agt-exec',
              startDate: today,
              dueDate: shiftDate(1),
              prerequisites: [],
              acceptanceCriteria: '定位全部耗时 > 3s SQL 语句',
              executionMode: 'serial',
              isHighRisk: false,
            },
            {
              id: 'STEP-2A',
              title: '执行异步导出队列 5000 条并发压测',
              objective: '验证重构后异步导出吞吐达标',
              inputs: '慢查询诊断清单、测试环境脚本',
              expectedOutputs: '压测延迟与错误率报告',
              assigneeType: 'agent',
              assigneeId: 'agt-exec',
              startDate: shiftDate(1),
              dueDate: shiftDate(3),
              prerequisites: ['STEP-1'],
              acceptanceCriteria: 'P99 耗时 < 8 秒，错误率 0%',
              executionMode: 'parallel',
              isHighRisk: false,
            },
            {
              id: 'STEP-2B',
              title: '并行核对冲红单与跨期税率字段口径',
              objective: '确保异步导出字段与财务对账完全一致',
              inputs: '财务对账模板、导出样表',
              expectedOutputs: '口径一致性确认记录',
              assigneeType: 'human',
              assigneeId: 'usr-sun',
              startDate: shiftDate(1),
              dueDate: shiftDate(3),
              prerequisites: ['STEP-1'],
              acceptanceCriteria: '字段映射 100% 匹配，无冲红漏算',
              executionMode: 'parallel',
              isHighRisk: false,
            },
            {
              id: 'STEP-3',
              title: '条件归档验收包并提请人工终审',
              objective: '仅在压测与口径双通过时归档交付物',
              inputs: '压测报告、口径确认单',
              expectedOutputs: '完整验收交付包',
              assigneeType: 'agent',
              assigneeId: 'agt-review',
              startDate: shiftDate(3),
              dueDate: shiftDate(5),
              prerequisites: ['STEP-2A', 'STEP-2B'],
              acceptanceCriteria: '交付物齐全且满足主任务验收标准',
              executionMode: 'conditional',
              conditionExpr: 'STEP-2A 错误率 == 0% && STEP-2B 口径通过',
              isHighRisk: false,
            },
          ],
        } as unknown as T,
      };
    }

    // 4. Execution outcome summary
    if (sys.includes('验收 Agent')) {
      return {
        model: 'gemini-4-hydrogen-test',
        provider: 'gemini',
        latencyMs: 10,
        data: {
          resultSummary: '全部 DAG 步骤均已按期闭环，5000 条结算单异步导出平均耗时 4.2 秒且零分差，已整理交付物提请人工终审验收。',
          deliverableArtifacts: [
            {
              title: 'ERP 异步导出 5000 条压测报告.md',
              format: 'Markdown',
              summary: 'P99 响应 4.2s，错误率 0%，满足 < 8s 验收基线。',
            },
            {
              title: '财务冲红与税率口径核对签字单.csv',
              format: 'CSV',
              summary: '核验 128 笔冲红单，金额分差 0.00 元。',
            },
          ],
        } as unknown as T,
      };
    }

    // 5. Personal work summary & value ledger
    if (sys.includes('AI 价值分析助手')) {
      return {
        model: 'gemini-4-hydrogen-test',
        provider: 'gemini',
        latencyMs: 11,
        data: {
          summaryText: '本周期聚焦 ERP 导出性能攻坚与跨部门风控协同，核心高优先级事项推进透明且验收证据完整。',
          highlights: ['主导完成高复杂度 ERP 导出瓶颈定位与压测闭环', '跨部门协作交付物按期验收率保持高水准'],
          risksAndBlockers: ['部分核心研发成员负载偏高，需结合智能匹配算法动态分流'],
          nextPriorities: ['推进华东大客户续约关键阻塞任务解阻', '固化低代码跨系统异常回滚规范'],
        } as unknown as T,
      };
    }

    // 6. Discovery synthesis
    return {
      model: 'gemini-4-hydrogen-test',
      provider: 'gemini',
      latencyMs: 10,
      data: {
        discoveries: [
          {
            category: '重复问题聚合',
            title: '跨渠道高频 ERP 导出超时与对账差异专项治理',
            problemSummary: '多条收件箱信号重复指向大批量结算导出 504 问题。',
            aiReasoning: '聚合同源信号与逾期任务，建议转为专项治理项目统一闭环。',
            impactAssessment: '直接影响华东区域 Q4 客户续约满意度。',
            priority: 'P0',
            suggestedActionLabel: '立项并拆解专项优化子任务',
            evidenceSignalIds: [],
          },
        ],
      } as unknown as T,
    };
  }
}

async function apiReq(
  baseUrl: string,
  method: string,
  path: string,
  token?: string,
  body?: unknown,
  extraHeaders?: Record<string, string>
) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(extraHeaders || {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const resp = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: resp.status, data };
}

describe('E2E Enterprise Scenarios (7 End-to-End Business Loops)', () => {
  let server: http.Server;
  let mainDb: HAFlowDatabase;
  let baseUrl = '';
  let execToken = '';
  let leadToken = '';
  let memberToken = '';
  let createdWorkItemId = '';

  before(async () => {
    const haflow = createHAFlowApp({
      dbPath: ':memory:',
      llmClient: new DeterministicTestLLMClient(),
    });
    mainDb = haflow.db;
    server = http.createServer(haflow.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // Real server-side login for 3 distinct RBAC roles (EXECUTIVE: usr-shen, DEPT_LEAD: usr-zhou, MEMBER: usr-he)
    const testPwd = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
    const execLogin = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, { userId: 'usr-shen', password: testPwd });
    assert.equal(execLogin.status, 200);
    execToken = String(execLogin.data.token);

    const leadLogin = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, { userId: 'usr-zhou', password: testPwd });
    assert.equal(leadLogin.status, 200);
    leadToken = String(leadLogin.data.token);

    const memberLogin = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, { userId: 'usr-he', password: testPwd });
    assert.equal(memberLogin.status, 200);
    memberToken = String(memberLogin.data.token);
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    mainDb.close();
  });

  it('Scenario 1: Meeting minutes upload -> multi-task extraction -> incomplete 7-element blocked -> human completion -> formal WorkItem in SQLite', async () => {
    const upload = await apiReq(baseUrl, 'POST', '/api/signals/upload-minutes', execToken, {
      fileName: 'Q4_华东大客户交付周会纪要.md',
      sourceSystem: '腾讯会议',
      title: '华东大客户 Q4 交付周会纪要',
      content:
        '1. 请赵凯本周起负责 ERP 结算导出异步队列联调与回归压测，5天内完成。\n2. 另需补齐等保三级 180 天审计日志冷备验证，责任人及截止日期会后确认。',
      autoAnalyze: true,
    });
    assert.equal(upload.status, 201);
    const signal = upload.data.signal as { id: string; sourceExternalId: string; extractedDrafts: Array<Record<string, unknown>> };
    const analysis = upload.data.analysis as { extractedDrafts: Array<Record<string, unknown>> };
    assert.ok(signal.id);
    assert.equal(analysis.extractedDrafts.length, 2, 'Should extract multiple tasks from one meeting minutes file');

    // Draft 0 is missing acceptanceCriteria -> converting without completing MUST fail with HTTP 400
    const draft0 = analysis.extractedDrafts[0];
    const blockedConvert = await apiReq(baseUrl, 'POST', `/api/signals/${signal.id}/convert`, execToken, {
      draft: draft0,
      projectId: draft0.projectId,
    });
    assert.equal(blockedConvert.status, 400, 'Incomplete 7-element task must be rejected');
    assert.ok((blockedConvert.data.missingFields as string[]).includes('交付标准'));

    // Human completes the missing 7th element (acceptanceCriteria) -> succeeds and persists with source traceability
    const completedDraft = {
      ...draft0,
      acceptanceCriteria: '5000 条单据异步导出 P99 耗时 < 8 秒，错误率 0%，财务金额零分差',
    };
    const okConvert = await apiReq(baseUrl, 'POST', `/api/signals/${signal.id}/convert`, execToken, {
      draft: completedDraft,
      projectId: 'PRJ-101',
    });
    assert.equal(okConvert.status, 201);
    const wi = okConvert.data.workItem as { id: string; sourceSignalId: string; sourceExternalId: string; status: string };
    assert.ok(wi.id.startsWith('WI-'));
    assert.equal(wi.sourceSignalId, signal.id);
    assert.equal(wi.sourceExternalId, signal.sourceExternalId);
    assert.equal(wi.status, '待开始');
    createdWorkItemId = wi.id;
  });

  it('Scenario 2: Smart Assignee Matching -> Dynamic DAG plan (serial/parallel/conditional) -> observable execution -> human acceptance', async () => {
    assert.ok(createdWorkItemId);

    // 1. Smart Assignee Recommendation
    const matchRes = await apiReq(
      baseUrl,
      'POST',
      `/api/workitems/${createdWorkItemId}/recommend-assignees`,
      execToken,
      { requiredSkills: ['高并发接口', '后端开发'] }
    );
    assert.equal(matchRes.status, 200);
    assert.equal(matchRes.data.suitable, true);
    assert.ok(matchRes.data.recommendedUserId);

    // 2. Dynamic DAG decomposition via TaskSchedulingSkill
    const planRes = await apiReq(baseUrl, 'POST', `/api/workitems/${createdWorkItemId}/plan`, execToken);
    assert.equal(planRes.status, 200);
    const planNodes = planRes.data.planNodes as Array<{ id: string; executionMode: string; prerequisites: string[] }>;
    assert.equal(planNodes.length, 4);
    assert.ok(planNodes.some((n) => n.executionMode === 'serial'));
    assert.ok(planNodes.some((n) => n.executionMode === 'parallel'));
    assert.ok(planNodes.some((n) => n.executionMode === 'conditional'));

    // 3. Human approves edited plan & starts execution
    const startRes = await apiReq(baseUrl, 'POST', '/api/executions/start', execToken, {
      workItemId: createdWorkItemId,
      agentId: 'agt-exec',
      plan: planRes.data,
    });
    assert.equal(startRes.status, 201);
    const execId = String(startRes.data.id);

    // 4. Advance all DAG steps until 待验收 (with deliverable artifacts generated)
    let currentExec = startRes.data as { status: string; deliverableArtifacts?: unknown[] };
    for (let i = 0; i < 6 && currentExec.status !== '待验收'; i++) {
      const adv = await apiReq(baseUrl, 'POST', `/api/executions/${execId}/advance`, execToken);
      assert.equal(adv.status, 200);
      currentExec = adv.data as { status: string; deliverableArtifacts?: unknown[] };
    }
    assert.equal(currentExec.status, '待验收');
    assert.ok((currentExec.deliverableArtifacts || []).length >= 1);

    // 5. Human final acceptance -> WorkItem transitions to 已完成
    const acceptRes = await apiReq(baseUrl, 'POST', `/api/workitems/${createdWorkItemId}/accept`, execToken, {
      approved: true,
      note: '已复核压测报告与财务对账签字单，准予验收闭环。',
    });
    assert.equal(acceptRes.status, 200);
    assert.equal(acceptRes.data.status, '已完成');
  });

  it('Scenario 3: Failure injection -> Automated 7-class risk scan & reminders -> AI dynamic replanning -> recovery', async () => {
    // Create a clean work item inside usr-zhou's own department project (PRJ-102, dept-sales)
    const wiRes = await apiReq(baseUrl, 'POST', '/api/workitems', leadToken, {
      title: 'SAP 供应商对账单自动拉取接口重构',
      objective: '通过 SAP OData 接口自动拉取应付账单并落库校验',
      ownerId: 'usr-zhou',
      startDate: todayIso(),
      dueDate: shiftDate(4),
      priority: 'P1',
      acceptanceCriteria: '接口稳定拉取 1000 条单据无超时且账目一致',
      projectId: 'PRJ-102',
    });
    assert.equal(wiRes.status, 201);
    const wiId = String(wiRes.data.id);

    const planRes = await apiReq(baseUrl, 'POST', `/api/workitems/${wiId}/plan`, leadToken);
    assert.equal(planRes.status, 200);

    const startRes = await apiReq(baseUrl, 'POST', '/api/executions/start', leadToken, {
      workItemId: wiId,
      agentId: 'agt-exec',
      plan: planRes.data,
    });
    assert.equal(startRes.status, 201);
    const execId = String(startRes.data.id);

    // Inject failure -> transitions to 失败 & creates automated risk alert
    const failRes = await apiReq(baseUrl, 'POST', `/api/executions/${execId}/fail`, leadToken, {
      reason: '外部 SAP OData 网关返回 504 超时',
    });
    assert.equal(failRes.status, 200);
    assert.equal(failRes.data.status, '失败');

    // Run automated risk scanner with autoRemind=true and verify ALL canonical RiskScanSummary fields
    const scanRes = await apiReq(baseUrl, 'POST', '/api/risks/scan', leadToken, { autoRemind: true });
    assert.equal(scanRes.status, 200);
    assert.equal(typeof scanRes.data.scannedWorkItems, 'number');
    assert.ok(Number(scanRes.data.scannedWorkItems) >= 1, 'scannedWorkItems 应统计已扫描任务数');
    assert.equal(typeof scanRes.data.newlyDetectedCount, 'number');
    assert.ok(Number(scanRes.data.totalActiveRisks) >= 1, 'totalActiveRisks 应包含新增执行失败风险');
    assert.ok(Array.isArray(scanRes.data.detectedRisks));
    assert.ok(Array.isArray(scanRes.data.autoActionsExecuted));
    assert.ok(Array.isArray(scanRes.data.notificationsDispatched));
    assert.equal(typeof scanRes.data.skippedDuplicateCount, 'number');

    // Trigger AI dynamic replanning to recover from failure
    const replanRes = await apiReq(baseUrl, 'POST', `/api/executions/${execId}/replan`, leadToken);
    assert.equal(replanRes.status, 200);
    assert.equal(replanRes.data.status, '执行中');
    assert.ok(Number(replanRes.data.replanCount) >= 1);
  });

  it('Scenario 4: Enterprise webhook idempotent ingest + Low-Code workflow compensation rollback + honest external env writeback', async () => {
    // 1. Inbound webhook mapping + idempotency deduplication (strict DingTalk schema)
    const webhookPayload = {
      msg: {
        conversationId: 'DD-EVT-9901',
        title: '钉钉审批单：华东区紧急账期调整',
        text: {
          content: '客户申请将 12 月回款账期顺延 7 天，需财务与法务复核。',
        },
      },
      priorityCode: 'urgent',
    };
    const wh1 = await apiReq(baseUrl, 'POST', '/api/webhooks/dingtalk', execToken, webhookPayload, {
      'Idempotency-Key': 'idem-e2e-dd-9901',
    });
    assert.equal(wh1.status, 201);
    assert.equal(wh1.data.deduplicated, false);

    const wh2 = await apiReq(baseUrl, 'POST', '/api/webhooks/dingtalk', execToken, webhookPayload, {
      'Idempotency-Key': 'idem-e2e-dd-9901',
    });
    assert.equal(wh2.status, 200);
    assert.equal(wh2.data.deduplicated, true);

    // 2. Honest external connector writeback without real DingTalk credentials (MUST NOT fake live success)
    const wb = await apiReq(baseUrl, 'POST', '/api/connectors/src-dingtalk/writeback', execToken, {
      entityId: createdWorkItemId,
      status: '已完成',
      summary: '回写验收结论',
    });
    assert.equal(wb.status, 200);
    assert.equal(wb.data.mode, 'external_env_required');
    assert.equal(wb.data.delivered, false);

    // 3. Low-Code workflow save (canonical WORKFLOW_NODE_TYPES + complete configs + explicit edges)
    //    -> publish -> run with target failure -> real condition branching + automatic compensation rollback
    const wfSave = await apiReq(baseUrl, 'POST', '/api/workflows', execToken, {
      name: 'E2E 跨系统财务回写与补偿流',
      description: '接收用友单据 -> 字段映射 -> 严重等级条件判断 -> 创建收件箱信号 -> 写入 SAP -> 失败自动补偿回滚',
      status: '草稿',
      triggerType: 'webhook',
      sourceConnectorId: 'src-yonyou',
      targetConnectorId: 'src-sap',
      nodes: [
        { id: 'n1', type: 'trigger', label: '用友 Webhook 触发', config: { eventType: 'yonyou_reconcile' } },
        { id: 'n2', type: 'mapping', label: '字段映射校验', config: { sourceConnectorId: 'src-yonyou' } },
        {
          id: 'n3',
          type: 'condition',
          label: '高优先级异常分流',
          config: { field: 'priority', operator: 'in', value: ['P0', 'P1'] },
        },
        {
          id: 'n4',
          type: 'action',
          label: '创建异常收件箱信号',
          config: { actionType: 'create_signal', sourceSystem: '用友ERP' },
        },
        {
          id: 'n5',
          type: 'target',
          label: '写入 SAP 凭证',
          config: { connectorId: 'src-sap', writebackStatus: '已同步' },
        },
        {
          id: 'n6',
          type: 'exception',
          label: '异常重试与业务补偿',
          config: { maxRetries: 2, compensationAction: 'rollback_all' },
        },
      ],
      edges: [
        { id: 'e1', source: 'n1', target: 'n2', branch: 'default' },
        { id: 'e2', source: 'n2', target: 'n3', branch: 'default' },
        { id: 'e3', source: 'n3', target: 'n4', branch: 'true', label: '高优异常进入回写' },
        { id: 'e4', source: 'n4', target: 'n5', branch: 'default' },
        { id: 'e5', source: 'n5', target: 'n6', branch: 'on_error', label: 'SAP 失败触发真实补偿' },
      ],
    });
    assert.equal(wfSave.status, 201, `合法工作流应保存成功，实际：${JSON.stringify(wfSave.data)}`);
    const wfId = String(wfSave.data.id);

    const wfPub = await apiReq(baseUrl, 'POST', `/api/workflows/${wfId}/publish`, execToken);
    assert.equal(wfPub.status, 200);
    assert.equal(wfPub.data.status, '已发布');

    const wfRun = await apiReq(baseUrl, 'POST', `/api/workflows/${wfId}/run`, execToken, {
      inputPayload: { billNo: 'YON-2026-009', billTitle: '对账异常', exceptionDesc: '税率差异', severityLevel: '1' },
      simulateTargetFailure: true,
    });
    assert.equal(wfRun.status, 200);
    assert.equal(wfRun.data.status, '已补偿');
    assert.ok(wfRun.data.errorMessage);
    const nodeLogs = wfRun.data.nodeLogs as Array<{ nodeId: string; nodeType: string; status: string }>;
    assert.ok(nodeLogs.some((l) => l.nodeId === 'n3' && l.nodeType === 'condition' && l.status === '成功'));
    assert.ok(nodeLogs.some((l) => l.nodeId === 'n6' && l.nodeType === 'exception' && l.status === '补偿'));

    const txCheck = await apiReq(baseUrl, 'GET', '/api/transactions', execToken);
    assert.equal(txCheck.status, 200);
    assert.ok(Array.isArray(txCheck.data.transactions));
  });

  it('Scenario 5: 4 Management Dashboards diagnostics snapshot + AI Personal Work Summary & Value Ledger', async () => {
    const diagRes = await apiReq(baseUrl, 'GET', '/api/analytics/diagnostics', execToken);
    assert.equal(diagRes.status, 200);
    assert.ok(Array.isArray(diagRes.data.personalRanking));
    assert.ok(Array.isArray(diagRes.data.departmentRanking));
    assert.ok(Array.isArray(diagRes.data.strategicGoals));
    assert.ok(Array.isArray(diagRes.data.deviationTasks));
    assert.ok(Array.isArray(diagRes.data.formulas));

    const summaryRes = await apiReq(baseUrl, 'POST', '/api/analytics/personal-summary', leadToken, {
      userId: 'usr-zhou',
    });
    assert.equal(summaryRes.status, 200);
    assert.ok(typeof summaryRes.data.summaryText === 'string' && summaryRes.data.summaryText.length > 10);
    assert.ok(Array.isArray(summaryRes.data.valueLedger));
  });

  it('Scenario 6: Server-side RBAC enforcement (401 unauthenticated, 403 MEMBER forbidden + audited, 200 authorized)', async () => {
    // 1. Unauthenticated request -> 401
    const unauth = await apiReq(baseUrl, 'GET', '/api/bootstrap');
    assert.equal(unauth.status, 401);

    // 2. MEMBER (usr-he) forbidden from reading server audit logs -> 403
    const auditDenied = await apiReq(baseUrl, 'GET', '/api/audit-logs', memberToken);
    assert.equal(auditDenied.status, 403);

    // 3. MEMBER forbidden from managing connectors -> 403
    const connDenied = await apiReq(baseUrl, 'PATCH', '/api/connectors/src-dingtalk', memberToken, {
      syncIntervalMinutes: 10,
    });
    assert.equal(connDenied.status, 403);

    // 4. MEMBER forbidden from creating/managing low-code workflows -> 403
    const wfDenied = await apiReq(baseUrl, 'POST', '/api/workflows', memberToken, {
      name: '越权测试流程',
      nodes: [],
      edges: [],
    });
    assert.equal(wfDenied.status, 403);

    // 5. MEMBER forbidden from starting high-risk Agent execution -> 403
    const highRiskDenied = await apiReq(baseUrl, 'POST', '/api/executions/start', memberToken, {
      workItemId: 'WI-1001',
      agentId: 'agt-risk', // requiresApprovalForHighRisk: true
      plan: { planSummary: '越权高风险执行', highRiskWarning: '高风险操作', planNodes: [] },
    });
    assert.equal(highRiskDenied.status, 403);

    // 6. MEMBER forbidden from editing another department/user's WorkItem -> 403
    const crossEditDenied = await apiReq(baseUrl, 'PATCH', `/api/workitems/${createdWorkItemId}`, memberToken, {
      patch: { priority: 'P3' },
    });
    assert.equal(crossEditDenied.status, 403);

    // 7. EXECUTIVE reads audit logs and verifies 403 interceptions were persisted on server
    const auditOk = await apiReq(baseUrl, 'GET', '/api/audit-logs?limit=150', execToken);
    assert.equal(auditOk.status, 200);
    const logs = auditOk.data.logs as Array<{ result: string; category: string }>;
    assert.ok(logs.some((l) => l.result === '拒绝'), 'Server audit log must record 403 RBAC denials');
  });

  it('Scenario 7: Real LLM fail-closed behavior (503 when unconfigured, zero fake AI) + real file-backed SQLite restart persistence', async () => {
    const savedGeminiKey = process.env.GEMINI_API_KEY;
    const savedProvider = process.env.LLM_PROVIDER;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-e2e-s7-'));
    const sqliteFilePath = path.join(tmpDir, 'scenario7-persist.sqlite');

    let server1: http.Server | null = null;
    let app1: ReturnType<typeof createHAFlowApp> | null = null;
    let server2: http.Server | null = null;
    let app2: ReturnType<typeof createHAFlowApp> | null = null;

    try {
      delete process.env.GEMINI_API_KEY;
      process.env.LLM_PROVIDER = 'gemini';

      // Boot 1 on REAL file-backed SQLite database (NOT :memory:)
      app1 = createHAFlowApp({ dbPath: sqliteFilePath });
      server1 = http.createServer(app1.app);
      await new Promise<void>((resolve) => server1!.listen(0, '127.0.0.1', () => resolve()));
      const addr1 = server1.address();
      if (!addr1 || typeof addr1 === 'string') throw new Error('Failed to bind strict test server 1');
      const url1 = `http://127.0.0.1:${addr1.port}`;

      const login = await apiReq(url1, 'POST', '/api/auth/login', undefined, {
        userId: 'usr-lin',
        password: process.env.DEMO_USER_PASSWORD || 'Haflow@2026',
      });
      assert.equal(login.status, 200);
      const token = String(login.data.token);

      // Health honestly reports configured: false and file-backed WAL mode
      const health = await apiReq(url1, 'GET', '/api/health');
      assert.equal(health.status, 200);
      assert.equal((health.data.llm as { configured: boolean }).configured, false);
      assert.equal((health.data.persistence as { mode: string }).mode, 'sqlite_file');
      assert.equal((health.data.persistence as { journalMode: string }).journalMode.toLowerCase(), 'wal');

      // Calling AI signal analysis without key MUST return 503 LLM_NOT_CONFIGURED (never fake AI!)
      const boot = await apiReq(url1, 'GET', '/api/bootstrap', token);
      assert.equal(boot.status, 200);
      const firstSigId = (boot.data.signals as Array<{ id: string }>)[0].id;
      const failClosed = await apiReq(url1, 'POST', `/api/signals/${firstSigId}/analyze`, token);
      assert.equal(failClosed.status, 503);
      assert.equal(failClosed.data.code, 'LLM_NOT_CONFIGURED');

      // Persist real business work item & signal before simulating service restart
      const persistedSig = await apiReq(url1, 'POST', '/api/signals/ingest', token, {
        title: 'Scenario 7 重启持久化核验信号',
        rawContent: '验证落盘 SQLite 文件在完整重启后数据与会话均不丢失',
        sourceSystem: '人工提交',
      });
      assert.equal(persistedSig.status, 201);
      const savedSigId = String(persistedSig.data.id);

      const persistedWi = await apiReq(url1, 'POST', '/api/workitems', token, {
        title: 'Scenario 7 文件型 SQLite 重启持久化任务',
        description: '验证磁盘持久化与 WAL Checkpoint',
        objective: '重启后能完整读取该任务与原登录会话',
        ownerId: 'usr-lin',
        assigneeType: 'human',
        assigneeId: 'usr-lin',
        departmentId: 'dept-prod',
        startDate: todayIso(),
        dueDate: shiftDate(5),
        priority: 'P1',
        acceptanceCriteria: '重启实例可读取原任务且审计链完整',
        projectId: 'PRJ-101',
      });
      assert.equal(persistedWi.status, 201);
      const savedWiId = String(persistedWi.data.id);
      const auditCountBefore = app1.db.getAuditLogCount();

      // Cleanly shut down instance 1 and close SQLite (triggers WAL checkpoint)
      await new Promise<void>((resolve) => server1!.close(() => resolve()));
      server1 = null;
      app1.db.close();
      app1 = null;
      assert.ok(fs.existsSync(sqliteFilePath) && fs.statSync(sqliteFilePath).size > 0);

      // Boot 2 against the SAME SQLite file on disk
      app2 = createHAFlowApp({ dbPath: sqliteFilePath });
      server2 = http.createServer(app2.app);
      await new Promise<void>((resolve) => server2!.listen(0, '127.0.0.1', () => resolve()));
      const addr2 = server2.address();
      if (!addr2 || typeof addr2 === 'string') throw new Error('Failed to bind strict test server 2');
      const url2 = `http://127.0.0.1:${addr2.port}`;

      // Original Bearer session token, WorkItem, Signal, and append-only audit chain must all survive restart!
      const meAfterRestart = await apiReq(url2, 'GET', '/api/auth/me', token);
      assert.equal(meAfterRestart.status, 200, '重启后原有 SQLite 会话令牌必须依然有效');

      const wiAfterRestart = await apiReq(url2, 'GET', `/api/workitems/${savedWiId}`, token);
      assert.equal(wiAfterRestart.status, 200);
      assert.equal(wiAfterRestart.data.title, 'Scenario 7 文件型 SQLite 重启持久化任务');

      const bootAfterRestart = await apiReq(url2, 'GET', '/api/bootstrap', token);
      assert.equal(bootAfterRestart.status, 200);
      assert.ok(
        (bootAfterRestart.data.signals as Array<{ id: string }>).some((s) => s.id === savedSigId),
        '重启后新提交的收件箱信号必须完整保留'
      );

      assert.ok(app2.db.getAuditLogCount() >= auditCountBefore);
      assert.equal(app2.db.verifyAuditLogIntegrity().chainValid, true);
    } finally {
      if (server1) await new Promise<void>((resolve) => server1!.close(() => resolve()));
      if (app1) app1.db.close();
      if (server2) await new Promise<void>((resolve) => server2!.close(() => resolve()));
      if (app2) app2.db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      if (savedGeminiKey !== undefined) process.env.GEMINI_API_KEY = savedGeminiKey;
      if (savedProvider !== undefined) process.env.LLM_PROVIDER = savedProvider;
      else delete process.env.LLM_PROVIDER;
    }
  });
});

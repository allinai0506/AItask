import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import type { AgentDistilledRule, DynamicPlanDraft } from '../src/store/useAppStore';
import { applyActiveRulesToDagPlan, matchActiveAgentRules } from '../src/utils/agentRulesMatcher';

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

async function apiReq(
  baseUrl: string,
  method: string,
  reqPath: string,
  token?: string,
  body?: unknown
): Promise<{ status: number; data: Record<string, unknown>; text: string }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data, text };
}

async function login(baseUrl: string, userId: string, password = DEMO_PASSWORD): Promise<string> {
  const res = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
    userId,
    password,
  });
  assert.equal(res.status, 200, `Login failed for ${userId}: ${res.text}`);
  return String(res.data.token);
}

async function startTempApp(dbFile: string) {
  const ctx = createHAFlowApp({ dbPath: dbFile });
  const srv = http.createServer(ctx.app);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const addr = srv.address() as net.AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    srv.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    ctx.db.close();
  };
  return { ctx, baseUrl, close };
}

describe('P1 Gaps Closure: Custom Connectors & Domain Sync, Org CRUD, Directory Sync Apply, and Active Agent Rules', () => {
  it('1. Custom connectors CRUD, SSRF URL guard, per-domain sync policy persistence across restart, and RBAC', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-p1-conn-'));
    const dbFile = path.join(tmpDir, 'p1-conn.sqlite');
    let boot1: Awaited<ReturnType<typeof startTempApp>> | undefined;
    let boot2: Awaited<ReturnType<typeof startTempApp>> | undefined;

    try {
      boot1 = await startTempApp(dbFile);
      const execToken = await login(boot1.baseUrl, 'usr-shen');
      const memberToken = await login(boot1.baseUrl, 'usr-he');
      const leadToken = await login(boot1.baseUrl, 'usr-lin');

      // RBAC: MEMBER and DEPT_LEAD cannot register custom connectors
      assert.equal(
        (
          await apiReq(boot1.baseUrl, 'POST', '/api/connectors', memberToken, {
            name: '自建 MES 网关',
            vendor: 'mes_gateway',
            endpoint: 'https://mes.corp.example.com/api/v1/workorders',
            protocol: 'REST API',
          })
        ).status,
        403
      );
      assert.equal(
        (
          await apiReq(boot1.baseUrl, 'POST', '/api/connectors', leadToken, {
            name: '自建 MES 网关',
            vendor: 'mes_gateway',
            endpoint: 'https://mes.corp.example.com/api/v1/workorders',
            protocol: 'REST API',
          })
        ).status,
        403
      );

      // Cloud metadata SSRF endpoint is rejected (400)
      const ssrfRes = await apiReq(boot1.baseUrl, 'POST', '/api/connectors', execToken, {
        name: '恶意元数据地址',
        vendor: 'meta_bad',
        endpoint: 'http://169.254.169.254/latest/meta-data/',
        protocol: 'REST API',
      });
      assert.equal(ssrfRes.status, 400);

      // EXECUTIVE creates a custom connector with per-domain sync policies
      const createRes = await apiReq(boot1.baseUrl, 'POST', '/api/connectors', execToken, {
        name: '自建 WMS 仓储网关',
        vendor: 'wms_custom',
        endpoint: 'https://wms.corp.example.com/api/tasks',
        protocol: 'REST API',
        supportsWriteback: true,
        syncIntervalMinutes: 15,
        domainSyncPolicies: {
          organization: { enabled: false, direction: 'inbound', intervalMinutes: 60 },
          messaging: { enabled: true, direction: 'bidirectional', intervalMinutes: 5 },
          approvals: { enabled: true, direction: 'outbound', intervalMinutes: 10 },
        },
      });
      assert.equal(createRes.status, 201, `Create custom connector failed: ${createRes.text}`);
      const created = createRes.data as unknown as {
        id: string;
        isCustom: boolean;
        domainSyncPolicies: {
          organization: { enabled: boolean; direction: string; intervalMinutes: number };
          messaging: { enabled: boolean; direction: string; intervalMinutes: number };
          approvals: { enabled: boolean; direction: string; intervalMinutes: number };
        };
      };
      assert.equal(created.isCustom, true);
      assert.equal(created.domainSyncPolicies.messaging.direction, 'bidirectional');
      assert.equal(created.domainSyncPolicies.approvals.intervalMinutes, 10);

      // Update per-domain sync policy on built-in connector (src-wecom)
      const patchRes = await apiReq(boot1.baseUrl, 'PATCH', '/api/connectors/src-wecom', execToken, {
        domainSyncPolicies: {
          organization: { enabled: true, direction: 'inbound', intervalMinutes: 30 },
          messaging: { enabled: true, direction: 'bidirectional', intervalMinutes: 3 },
          approvals: { enabled: false, direction: 'outbound', intervalMinutes: 15 },
        },
      });
      assert.equal(patchRes.status, 200, `Patch domain sync failed: ${patchRes.text}`);

      // Built-in connector cannot be deleted (400)
      const delBuiltin = await apiReq(boot1.baseUrl, 'DELETE', '/api/connectors/src-wecom', execToken);
      assert.equal(delBuiltin.status, 400);

      await boot1.close();

      // Boot 2: verify custom connector & updated domain sync policies persisted in SQLite
      boot2 = await startTempApp(dbFile);
      const execToken2 = await login(boot2.baseUrl, 'usr-shen');
      const stateRes = await apiReq(boot2.baseUrl, 'GET', '/api/bootstrap', execToken2);
      assert.equal(stateRes.status, 200);
      const sources = stateRes.data.sources as Array<{
        id: string;
        isCustom?: boolean;
        domainSyncPolicies?: {
          organization: { enabled: boolean; intervalMinutes: number };
          messaging: { enabled: boolean; direction: string; intervalMinutes: number };
          approvals: { enabled: boolean };
        };
      }>;
      const persistedCustom = sources.find((s) => s.id === created.id);
      assert.ok(persistedCustom, 'Custom connector should survive SQLite restart');
      assert.equal(persistedCustom.isCustom, true);
      assert.equal(persistedCustom.domainSyncPolicies?.messaging.intervalMinutes, 5);

      const persistedWecom = sources.find((s) => s.id === 'src-wecom');
      assert.equal(persistedWecom?.domainSyncPolicies?.messaging.intervalMinutes, 3);
      assert.equal(persistedWecom?.domainSyncPolicies?.approvals.enabled, false);

      // Delete custom connector succeeds
      const delCustom = await apiReq(boot2.baseUrl, 'DELETE', `/api/connectors/${created.id}`, execToken2);
      assert.equal(delCustom.status, 200);

      await boot2.close();
    } finally {
      await boot1?.close();
      await boot2?.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('2. Organization Department & Member full CRUD, referential integrity, last-EXECUTIVE guard, and session revocation', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-p1-org-'));
    const dbFile = path.join(tmpDir, 'p1-org.sqlite');
    let boot1: Awaited<ReturnType<typeof startTempApp>> | undefined;

    try {
      boot1 = await startTempApp(dbFile);
      const execToken = await login(boot1.baseUrl, 'usr-shen');
      const memberToken = await login(boot1.baseUrl, 'usr-he');

      // RBAC: MEMBER cannot create departments or users
      assert.equal(
        (await apiReq(boot1.baseUrl, 'POST', '/api/departments', memberToken, { name: '非法部门', code: 'ILLEGAL' })).status,
        403
      );
      assert.equal(
        (
          await apiReq(boot1.baseUrl, 'POST', '/api/users', memberToken, {
            name: '越权用户',
            email: 'illegal@xinghai.cn',
            title: '工程师',
            departmentId: 'dept-eng',
            roleId: 'role-ic',
          })
        ).status,
        403
      );

      // Create department
      const createDept = await apiReq(boot1.baseUrl, 'POST', '/api/departments', execToken, {
        name: '智能制造工程部',
        code: 'MFG-AUTO',
        managerId: 'usr-lin',
      });
      assert.equal(createDept.status, 201, `Create dept failed: ${createDept.text}`);
      const dept = createDept.data.department as { id: string; name: string };
      assert.equal(dept.name, '智能制造工程部');

      // Rename department
      const patchDept = await apiReq(boot1.baseUrl, 'PATCH', `/api/departments/${dept.id}`, execToken, {
        name: '智能制造与自动化部',
      });
      assert.equal(patchDept.status, 200);

      // Create user in the new department
      const createUser = await apiReq(boot1.baseUrl, 'POST', '/api/users', execToken, {
        name: '陈新宇',
        email: 'chenxinyu@xinghai.cn',
        title: '自动化实施顾问',
        departmentId: dept.id,
        roleId: 'role-ic',
        skills: ['MES', '自动化', '现场实施'],
        availableHoursPerWeek: 40,
      });
      assert.equal(createUser.status, 201, `Create user failed: ${createUser.text}`);
      const newUser = createUser.data.user as { id: string; name: string; departmentId: string; active: boolean };
      assert.equal(newUser.departmentId, dept.id);
      assert.equal(newUser.active, true);

      // Deleting department with active member is blocked with 409
      const blockedDeptDel = await apiReq(boot1.baseUrl, 'DELETE', `/api/departments/${dept.id}`, execToken);
      assert.equal(blockedDeptDel.status, 409);

      // New user can log in with initial demo password
      const newUserToken = await login(boot1.baseUrl, newUser.id);
      assert.equal((await apiReq(boot1.baseUrl, 'GET', '/api/auth/me', newUserToken)).status, 200);

      // Deactivate new user -> immediately revokes their session token
      const deactivateRes = await apiReq(boot1.baseUrl, 'PATCH', `/api/users/${newUser.id}`, execToken, {
        active: false,
      });
      assert.equal(deactivateRes.status, 200);
      assert.equal((await apiReq(boot1.baseUrl, 'GET', '/api/auth/me', newUserToken)).status, 401);

      // Cannot deactivate self or last active EXECUTIVE
      const selfDeactivate = await apiReq(boot1.baseUrl, 'PATCH', '/api/users/usr-shen', execToken, {
        active: false,
      });
      assert.equal(selfDeactivate.status, 400);

      // Deleting user bound to existing work items is blocked with 409
      const blockedUserDel = await apiReq(boot1.baseUrl, 'DELETE', '/api/users/usr-he', execToken);
      assert.equal(blockedUserDel.status, 409);

      // Deleting unbound new user succeeds -> then deleting now-empty department succeeds
      assert.equal((await apiReq(boot1.baseUrl, 'DELETE', `/api/users/${newUser.id}`, execToken)).status, 200);
      assert.equal((await apiReq(boot1.baseUrl, 'DELETE', `/api/departments/${dept.id}`, execToken)).status, 200);

      await boot1.close();
    } finally {
      await boot1?.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('3. Directory incremental sync apply writes real departments/users into SQLite and revokes offboarded sessions', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-p1-dirsync-'));
    const dbFile = path.join(tmpDir, 'p1-dirsync.sqlite');
    let boot1: Awaited<ReturnType<typeof startTempApp>> | undefined;
    let boot2: Awaited<ReturnType<typeof startTempApp>> | undefined;

    try {
      boot1 = await startTempApp(dbFile);
      const execToken = await login(boot1.baseUrl, 'usr-shen');
      const memberToken = await login(boot1.baseUrl, 'usr-he');

      // RBAC check
      assert.equal(
        (
          await apiReq(boot1.baseUrl, 'POST', '/api/directory-sync/apply', memberToken, {
            providerId: 'dingtalk',
            providerName: '钉钉企业通讯录',
            changes: [{ id: 'D-1', changeType: '新增部门', targetName: '无权部门', departmentName: '无权部门', detail: 'test' }],
          })
        ).status,
        403
      );

      // Apply incremental directory changes: new dept, new member, transfer existing member
      const applyRes = await apiReq(boot1.baseUrl, 'POST', '/api/directory-sync/apply', execToken, {
        providerId: 'wecom',
        providerName: '企业微信通讯录',
        changes: [
          {
            id: 'DIFF-DEPT-NEW',
            changeType: '新增部门',
            targetName: 'AI 交付创新中心',
            departmentName: 'AI 交付创新中心',
            detail: '新增一级业务部门',
          },
          {
            id: 'DIFF-USR-NEW',
            changeType: '新增成员',
            targetName: '陆星河（数据架构师）',
            departmentName: 'AI 交付创新中心',
            detail: 'luxinghe@xinghai.cn · 数据架构师',
            title: '数据架构师',
          },
          {
            id: 'DIFF-USR-MOVE',
            changeType: '部门调动',
            targetName: 'usr-he',
            departmentName: '研发工程部 → AI 交付创新中心',
            detail: '调动至 AI 交付创新中心',
          },
        ],
      });
      assert.equal(applyRes.status, 200, `Directory sync apply failed: ${applyRes.text}`);
      assert.equal((applyRes.data.createdDepartments as string[]).length, 1);
      assert.equal((applyRes.data.createdUsers as string[]).length, 1);
      assert.equal((applyRes.data.movedUsers as string[]).length, 1);
      assert.equal((applyRes.data.deactivatedUsers as string[]).length, 0);

      // Now offboard usr-he via directory sync and confirm session revocation
      const offboardRes = await apiReq(boot1.baseUrl, 'POST', '/api/directory-sync/apply', execToken, {
        providerId: 'wecom',
        providerName: '企业微信通讯录',
        changes: [
          {
            id: 'DIFF-USR-LEAVE',
            changeType: '离职待停用',
            targetName: 'usr-he',
            departmentName: 'AI 交付创新中心',
            detail: '通讯录标记离职，停用账号并撤销登录态',
          },
        ],
      });
      assert.equal(offboardRes.status, 200, `Directory offboard failed: ${offboardRes.text}`);
      assert.equal((offboardRes.data.deactivatedUsers as string[]).length, 1);
      assert.equal((await apiReq(boot1.baseUrl, 'GET', '/api/auth/me', memberToken)).status, 401);

      await boot1.close();

      // Boot 2: verify changes persisted in SQLite
      boot2 = await startTempApp(dbFile);
      const execToken2 = await login(boot2.baseUrl, 'usr-shen');
      const stateRes = await apiReq(boot2.baseUrl, 'GET', '/api/bootstrap', execToken2);
      assert.equal(stateRes.status, 200);
      const departments = stateRes.data.departments as Array<{ id: string; name: string }>;
      const users = stateRes.data.users as Array<{ id: string; name: string; departmentId: string; active?: boolean }>;

      const newDept = departments.find((d) => d.name === 'AI 交付创新中心');
      assert.ok(newDept, 'Synced department should persist across restart');
      const newMember = users.find((u) => u.name === '陆星河');
      assert.ok(newMember, 'Synced new member should persist across restart');
      assert.equal(newMember.departmentId, newDept.id);

      const movedAndOffboarded = users.find((u) => u.id === 'usr-he');
      assert.equal(movedAndOffboarded?.departmentId, newDept.id);
      assert.equal(movedAndOffboarded?.active, false);

      await boot2.close();
    } finally {
      await boot1?.close();
      await boot2?.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('4. Active Agent Distilled Rules matcher respects publish status and injects high-risk approval guardrails into DAG plans', () => {
    const sampleRules: AgentDistilledRule[] = [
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
      },
      {
        id: 'RULE-003',
        title: '停用中的 ERP 规则不应生效',
        targetAgent: 'Master Agent · DAG 调度器',
        condition: '关键词命中「ERP / 压测」',
        action: '自动拦截',
        confidence: 90,
        hitCount: 0,
        status: '已停用',
        version: 'v1.0',
      },
      {
        id: 'RULE-004',
        title: '待审核的对账规则不应生效',
        targetAgent: 'FieldSight 现场采集 Skill',
        condition: '关键词命中「对账 / 尾差」',
        action: '锁定为待确认',
        confidence: 92,
        hitCount: 0,
        status: '待人工审核',
        version: 'v1.3-draft',
      },
    ];

    // Inbox matching: hits RULE-001, ignores RULE-003 (paused) and RULE-004 (pending review)
    const inboxMatches = matchActiveAgentRules(sampleRules, {
      scope: 'inbox',
      text: '完成 ERP 导出接口 50 并发压测并验证尾差对账结果',
      missingDueDate: true,
    });
    assert.deepEqual(
      inboxMatches.map((m) => m.rule.id),
      ['RULE-001']
    );
    assert.ok(inboxMatches[0].matchedKeywords.includes('压测'));

    // Scheduler matching: hits RULE-002 on 用友 ERP task, ignores RULE-003
    const schedulerMatches = matchActiveAgentRules(sampleRules, {
      scope: 'scheduler',
      text: '修复用友 ERP 应收对账单状态写回与金额汇总校验',
      priority: 'P0',
    });
    assert.deepEqual(
      schedulerMatches.map((m) => m.rule.id),
      ['RULE-002']
    );
    assert.equal(schedulerMatches[0].requiresApprovalGuard, true);

    // Applying matched rules to a DAG plan marks the matching/final node requiresApproval & appends warning
    const basePlan: DynamicPlanDraft = {
      planSummary: '白名单标准三步 DAG',
      proposedSubtasks: ['拉取任务上下文', '写回用友 ERP 状态'],
      planNodes: [
        {
          id: 'N1',
          title: '拉取任务上下文',
          objective: '核对任务七要素',
          assigneeType: 'agent',
          assigneeId: 'agt-exec',
          executionMode: 'serial',
          prerequisites: [],
          inputs: '任务七要素上下文',
          expectedOutputs: '校验报告',
          acceptanceCriteria: '无缺项',
          startDate: '2026-11-28',
          dueDate: '2026-11-29',
          toolName: 'db.workitem.inspect',
          isHighRisk: false,
          requiresApproval: false,
        },
        {
          id: 'N2',
          title: '写回用友 ERP 状态',
          objective: '同步财务金额字段',
          assigneeType: 'agent',
          assigneeId: 'agt-exec',
          executionMode: 'serial',
          prerequisites: ['N1'],
          inputs: '校验报告与金额明细',
          expectedOutputs: '写回回执',
          acceptanceCriteria: '返回成功状态',
          startDate: '2026-11-29',
          dueDate: '2026-11-30',
          toolName: 'db.workitem.update_subtask',
          isHighRisk: false,
          requiresApproval: false,
        },
      ],
    };

    const { plan: guarded, appliedRuleIds } = applyActiveRulesToDagPlan(basePlan, schedulerMatches);
    assert.deepEqual(appliedRuleIds, ['RULE-002']);
    assert.equal(guarded.planNodes[0].requiresApproval, false);
    assert.equal(guarded.planNodes[1].requiresApproval, true);
    assert.equal(guarded.planNodes[1].isHighRisk, true);
    assert.ok(guarded.highRiskWarning?.includes('RULE-002'));
  });
});

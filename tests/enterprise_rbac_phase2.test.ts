import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { EnterpriseLLMClient } from '../server/llm/llmClient';

async function apiReq(
  baseUrl: string,
  method: string,
  path: string,
  token?: string,
  body?: unknown
): Promise<{ status: number; data: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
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
  return { status: res.status, data };
}

async function loginAs(baseUrl: string, identifier: string, password: string): Promise<string> {
  const res = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, { identifier, password });
  assert.equal(res.status, 200, `Login failed for ${identifier}: ${JSON.stringify(res.data)}`);
  return String(res.data.token);
}

describe('Enterprise RBAC Phase 2 (Confidentiality Clearance, Field Masking, Temporary Grants, Acting Delegations, Access Inspector/Simulator)', () => {
  let server: http.Server;
  let baseUrl = '';
  let execToken = '';
  let prodLeadToken = '';
  let salesLeadToken = '';
  let memberUserId = '';
  let memberEmail = '';
  let memberToken = '';
  let salesWorkItemId = '';
  let sampleProjectId = '';

  const testPwd = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
  const createdPassword = 'HAFlow#Phase2!2026';

  before(async () => {
    const { app } = createHAFlowApp({ dbPath: ':memory:', llmClient: new EnterpriseLLMClient() });
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    execToken = await loginAs(baseUrl, 'usr-shen', testPwd);
    prodLeadToken = await loginAs(baseUrl, 'usr-lin', testPwd);
    salesLeadToken = await loginAs(baseUrl, 'usr-zhou', testPwd);

    const boot = await apiReq(baseUrl, 'GET', '/api/bootstrap', execToken);
    assert.equal(boot.status, 200);
    const users = (boot.data.users as Array<{ id: string; email: string; roleId: string; active: boolean }>) || [];
    const member = users.find((u) => u.active && u.roleId === 'role-ic');
    assert.ok(member, 'Seed must include an active MEMBER user');
    memberUserId = member.id;
    memberEmail = member.email;
    memberToken = await loginAs(baseUrl, memberUserId, testPwd);

    const projects = (boot.data.projects as Array<{ id: string }>) || [];
    assert.ok(projects.length > 0);
    sampleProjectId = projects[0].id;

    const workItems = (boot.data.workItems as Array<{ id: string; departmentId: string; ownerId: string }>) || [];
    const salesWi = workItems.find((w) => w.departmentId === 'dept-sales' && w.ownerId !== 'usr-lin');
    assert.ok(salesWi, 'Seed must include a dept-sales work item');
    salesWorkItemId = salesWi.id;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1. Confidentiality clearance (public / confidential / top_secret) isolates workitems & projects even within enterprise scope', async () => {
    // Create a top_secret workitem and a top_secret project as EXECUTIVE (top_secret clearance)
    const wiRes = await apiReq(baseUrl, 'POST', '/api/workitems', execToken, {
      title: '董事会并购尽调绝密任务',
      objective: '完成标的估值测算与核心条款谈判底稿',
      ownerId: 'usr-shen',
      departmentId: 'dept-prod',
      startDate: '2026-12-01',
      dueDate: '2026-12-20',
      priority: 'P0',
      acceptanceCriteria: '经董事会签批归档',
      projectId: sampleProjectId,
      confidentialityLevel: 'top_secret',
    });
    assert.equal(wiRes.status, 201, JSON.stringify(wiRes.data));
    const topSecretWiId = String(wiRes.data.id);
    assert.equal(wiRes.data.confidentialityLevel, 'top_secret');

    const prjRes = await apiReq(baseUrl, 'POST', '/api/projects', execToken, {
      name: '绝密战略并购专项',
      objective: '核心并购筹备与保密推进',
      ownerId: 'usr-shen',
      departmentId: 'dept-prod',
      startDate: '2026-12-01',
      endDate: '2026-12-31',
      priority: 'P0',
      confidentialityLevel: 'top_secret',
    });
    assert.equal(prjRes.status, 201, JSON.stringify(prjRes.data));
    const topSecretPrjId = String(prjRes.data.id);
    assert.equal(prjRes.data.confidentialityLevel, 'top_secret');

    // prodLead (usr-lin, DEPT_LEAD in dept-prod, clearance = confidential) MUST NOT read or edit top_secret items even in their own dept
    const leadReadWi = await apiReq(baseUrl, 'GET', `/api/workitems/${topSecretWiId}`, prodLeadToken);
    assert.equal(leadReadWi.status, 403);
    const leadPatchWi = await apiReq(baseUrl, 'PATCH', `/api/workitems/${topSecretWiId}`, prodLeadToken, {
      title: '越权篡改绝密任务',
    });
    assert.equal(leadPatchWi.status, 403);
    const leadReadPrj = await apiReq(baseUrl, 'GET', `/api/projects/${topSecretPrjId}`, prodLeadToken);
    assert.equal(leadReadPrj.status, 403);

    // prodLead also cannot create a top_secret workitem (exceeds confidential clearance)
    const leadCreateTopSecret = await apiReq(baseUrl, 'POST', '/api/workitems', prodLeadToken, {
      title: '部门主管越级创建绝密任务',
      objective: '测试越级密级拦截',
      ownerId: 'usr-lin',
      departmentId: 'dept-prod',
      startDate: '2026-12-01',
      dueDate: '2026-12-10',
      priority: 'P1',
      acceptanceCriteria: '验收通过',
      projectId: sampleProjectId,
      confidentialityLevel: 'top_secret',
    });
    assert.equal(leadCreateTopSecret.status, 403);

    // Even a custom enterprise-scope role with maxConfidentialityLevel='confidential' MUST be blocked from top_secret!
    const entConfRole = await apiReq(baseUrl, 'POST', '/api/rbac/roles', execToken, {
      name: '全企业机密观察员',
      code: 'ENT_CONF_VIEWER',
      dataScope: 'enterprise',
      maxConfidentialityLevel: 'confidential',
      permissions: ['workitem:read', 'project:read', 'analytics:self'],
    });
    assert.equal(entConfRole.status, 201);
    const entConfRoleId = String((entConfRole.data.role as Record<string, unknown>).id);

    const observerRes = await apiReq(baseUrl, 'POST', '/api/users', execToken, {
      name: '陈机密',
      email: 'chen.conf@huachen-tech.cn',
      initialPassword: createdPassword,
      title: '内控专员',
      departmentId: 'dept-ops',
      roleIds: [entConfRoleId],
    });
    assert.equal(observerRes.status, 201);
    const observerToken = await loginAs(baseUrl, 'chen.conf@huachen-tech.cn', createdPassword);

    const obsReadTopSecret = await apiReq(baseUrl, 'GET', `/api/workitems/${topSecretWiId}`, observerToken);
    assert.equal(obsReadTopSecret.status, 403, 'Enterprise role with confidential clearance must NOT read top_secret');
    const obsBoot = await apiReq(baseUrl, 'GET', '/api/bootstrap', observerToken);
    assert.equal(obsBoot.status, 200);
    const obsWis = (obsBoot.data.workItems as Array<{ id: string }>) || [];
    const obsPrjs = (obsBoot.data.projects as Array<{ id: string }>) || [];
    assert.ok(!obsWis.some((w) => w.id === topSecretWiId), 'Bootstrap must filter out top_secret workitems');
    assert.ok(!obsPrjs.some((p) => p.id === topSecretPrjId), 'Bootstrap must filter out top_secret projects');

    // Upgrade role clearance to top_secret -> immediate access
    const upgradeRes = await apiReq(baseUrl, 'PATCH', `/api/rbac/roles/${entConfRoleId}`, execToken, {
      maxConfidentialityLevel: 'top_secret',
    });
    assert.equal(upgradeRes.status, 200);
    const obsReadAfter = await apiReq(baseUrl, 'GET', `/api/workitems/${topSecretWiId}`, observerToken);
    assert.equal(obsReadAfter.status, 200);
  });

  it('2. Field-level sensitive masking (field:sensitive_read) masks colleague emails while keeping own email intact', async () => {
    // MEMBER does not have field:sensitive_read by default
    const dirBefore = await apiReq(baseUrl, 'GET', '/api/auth/directory', memberToken);
    assert.equal(dirBefore.status, 200);
    const dirUsers = (dirBefore.data.users as Array<{ id: string; email: string }>) || [];
    const selfRow = dirUsers.find((u) => u.id === memberUserId);
    const otherRow = dirUsers.find((u) => u.id !== memberUserId);
    assert.ok(selfRow && otherRow);
    assert.equal(selfRow.email, memberEmail, 'Own email must never be masked');
    assert.ok(otherRow.email.includes('***@'), `Colleague email must be masked, got: ${otherRow.email}`);

    // Same masking must apply on /api/bootstrap
    const bootBefore = await apiReq(baseUrl, 'GET', '/api/bootstrap', memberToken);
    assert.equal(bootBefore.status, 200);
    const bootUsers = (bootBefore.data.users as Array<{ id: string; email: string }>) || [];
    const bootOther = bootUsers.find((u) => u.id !== memberUserId);
    assert.ok(bootOther && bootOther.email.includes('***@'), 'Bootstrap colleague email must be masked');

    // Grant field:sensitive_read via a custom role overlay -> emails immediately unmasked
    const sensitiveRoleRes = await apiReq(baseUrl, 'POST', '/api/rbac/roles', execToken, {
      name: '敏感信息查看专员',
      code: 'SENSITIVE_READER',
      dataScope: 'self',
      maxConfidentialityLevel: 'public',
      permissions: ['field:sensitive_read', 'analytics:self'],
    });
    assert.equal(sensitiveRoleRes.status, 201);
    const sensitiveRoleId = String((sensitiveRoleRes.data.role as Record<string, unknown>).id);

    const assignRes = await apiReq(baseUrl, 'PATCH', `/api/users/${memberUserId}/roles`, execToken, {
      roleIds: ['role-ic', sensitiveRoleId],
    });
    assert.equal(assignRes.status, 200);

    const dirAfter = await apiReq(baseUrl, 'GET', '/api/auth/directory', memberToken);
    assert.equal(dirAfter.status, 200);
    const otherAfter = ((dirAfter.data.users as Array<{ id: string; email: string }>) || []).find(
      (u) => u.id === otherRow.id
    );
    assert.ok(otherAfter && !otherAfter.email.includes('***@'), 'Granting field:sensitive_read must unmask emails');

    // Restore member to role-ic only
    const restoreRes = await apiReq(baseUrl, 'PATCH', `/api/users/${memberUserId}/roles`, execToken, {
      roleIds: ['role-ic'],
    });
    assert.equal(restoreRes.status, 200);
  });

  it('3. Time-bound temporary role grants auto-expire at request time and guard last permanent EXECUTIVE', async () => {
    // Cannot convert the sole permanent active EXECUTIVE (usr-shen) into an expiring-only grant
    const futureLong = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const lockGuard = await apiReq(baseUrl, 'PATCH', '/api/users/usr-shen/roles', execToken, {
      roleGrants: [{ roleId: 'role-exec', expiresAt: futureLong }],
    });
    assert.equal(lockGuard.status, 400, 'Must prevent making last permanent EXECUTIVE temporary');

    // Create a short-lived temporary grant (250ms) of audit:read for prodLead (usr-lin)
    const tempRoleRes = await apiReq(baseUrl, 'POST', '/api/rbac/roles', execToken, {
      name: '临时审计协查角色',
      code: 'TEMP_AUDIT_HELPER',
      dataScope: 'enterprise',
      maxConfidentialityLevel: 'confidential',
      permissions: ['audit:read', 'analytics:self'],
    });
    assert.equal(tempRoleRes.status, 201);
    const tempRoleId = String((tempRoleRes.data.role as Record<string, unknown>).id);

    // Before grant: MEMBER cannot read audit logs
    const beforeAudit = await apiReq(baseUrl, 'GET', '/api/audit-logs', memberToken);
    assert.equal(beforeAudit.status, 403);

    const shortExpiry = new Date(Date.now() + 300).toISOString();
    const grantRes = await apiReq(baseUrl, 'PATCH', `/api/users/${memberUserId}/roles`, execToken, {
      roleGrants: [
        { roleId: 'role-ic', expiresAt: null },
        { roleId: tempRoleId, expiresAt: shortExpiry },
      ],
    });
    assert.equal(grantRes.status, 200);

    // Immediately active: MEMBER can read audit logs
    const duringAudit = await apiReq(baseUrl, 'GET', '/api/audit-logs', memberToken);
    assert.equal(duringAudit.status, 200, 'Temporary role grant must work while unexpired');

    // Wait for expiry (> 350ms) -> auto-revoked with zero cron lag!
    await new Promise((r) => setTimeout(r, 380));
    const afterAudit = await apiReq(baseUrl, 'GET', '/api/audit-logs', memberToken);
    assert.equal(afterAudit.status, 403, 'Expired temporary role grant must immediately fail closed');

    // Effective access inspector reports the expired grant explicitly
    const reportRes = await apiReq(baseUrl, 'GET', `/api/rbac/effective-access/${memberUserId}`, execToken);
    assert.equal(reportRes.status, 200);
    const report = reportRes.data.report as {
      expiredGrants: Array<{ roleId: string }>;
      permissions: string[];
    };
    assert.ok(report.expiredGrants.some((g) => g.roleId === tempRoleId), 'Inspector must surface expired grants');
    assert.ok(!report.permissions.includes('audit:read'), 'Expired permissions must not appear in effective permissions');

    // Clean up member roles back to permanent role-ic
    await apiReq(baseUrl, 'PATCH', `/api/users/${memberUserId}/roles`, execToken, { roleIds: ['role-ic'] });
  });

  it('4. Acting permission delegations enforce 1-hop non-transitivity, governance strip, anti-cycle, and instant revoke', async () => {
    const startsAt = new Date(Date.now() - 60_000).toISOString();
    const expiresAt = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();

    // Self-delegation must be rejected with 400
    const selfDel = await apiReq(baseUrl, 'POST', '/api/rbac/delegations', salesLeadToken, {
      delegatorUserId: 'usr-zhou',
      delegateUserId: 'usr-zhou',
      scopeType: 'department_management',
      startsAt,
      expiresAt,
      reason: '自我委托测试',
    });
    assert.equal(selfDel.status, 400);

    // Before delegation: prodLead (usr-lin) CANNOT read dept-sales workitem
    const beforeRead = await apiReq(baseUrl, 'GET', `/api/workitems/${salesWorkItemId}`, prodLeadToken);
    assert.equal(beforeRead.status, 403);

    // salesLead (usr-zhou, dept-sales) delegates department_management to prodLead (usr-lin)
    const createDel = await apiReq(baseUrl, 'POST', '/api/rbac/delegations', salesLeadToken, {
      delegatorUserId: 'usr-zhou',
      delegateUserId: 'usr-lin',
      scopeType: 'department_management',
      startsAt,
      expiresAt,
      reason: '华东客户现场出差 3 天，委托林工代管销售部日常任务',
    });
    assert.equal(createDel.status, 201, JSON.stringify(createDel.data));
    const delId = String((createDel.data.delegation as Record<string, unknown>).id);

    // Circular delegation (usr-lin -> usr-zhou while usr-zhou -> usr-lin is active) must be rejected with 400
    const circularDel = await apiReq(baseUrl, 'POST', '/api/rbac/delegations', prodLeadToken, {
      delegatorUserId: 'usr-lin',
      delegateUserId: 'usr-zhou',
      scopeType: 'department_management',
      startsAt,
      expiresAt,
      reason: '循环委托拦截测试',
    });
    assert.equal(circularDel.status, 400);

    // Now prodLead CAN read dept-sales workitem immediately
    const duringRead = await apiReq(baseUrl, 'GET', `/api/workitems/${salesWorkItemId}`, prodLeadToken);
    assert.equal(duringRead.status, 200, 'Delegate must gain access to delegator department workitems');

    // Non-transitivity check (1-hop only): if prodLead delegates department_management to memberUserId,
    // memberUserId gains dept-prod (prodLead's own dept) but MUST NOT inherit dept-sales (usr-zhou's dept)!
    const hop2Del = await apiReq(baseUrl, 'POST', '/api/rbac/delegations', prodLeadToken, {
      delegatorUserId: 'usr-lin',
      delegateUserId: memberUserId,
      scopeType: 'department_management',
      startsAt,
      expiresAt,
      reason: '二跳传递隔离校验',
    });
    assert.equal(hop2Del.status, 201);
    const hop2Id = String((hop2Del.data.delegation as Record<string, unknown>).id);

    const memberReadSales = await apiReq(baseUrl, 'GET', `/api/workitems/${salesWorkItemId}`, memberToken);
    assert.equal(memberReadSales.status, 403, 'Delegation must be strictly 1-hop non-transitive');

    // Governance permissions (org:manage, role:manage, audit:read) are NEVER delegated even from EXECUTIVE
    const execDel = await apiReq(baseUrl, 'POST', '/api/rbac/delegations', execToken, {
      delegatorUserId: 'usr-shen',
      delegateUserId: memberUserId,
      scopeType: 'role_permissions',
      roleId: 'role-exec',
      startsAt,
      expiresAt,
      reason: '高管业务代理测试（验证三员权限不可传递）',
    });
    assert.equal(execDel.status, 201);
    const execDelId = String((execDel.data.delegation as Record<string, unknown>).id);

    const memberTryRoleManage = await apiReq(baseUrl, 'POST', '/api/rbac/roles', memberToken, {
      name: '越权建角',
      code: 'ILLEGAL_DELEGATE_ROLE',
      dataScope: 'self',
      permissions: ['analytics:self'],
    });
    assert.equal(memberTryRoleManage.status, 403, 'role:manage must NEVER be delegated');
    const memberTryAudit = await apiReq(baseUrl, 'GET', '/api/audit-logs', memberToken);
    assert.equal(memberTryAudit.status, 403, 'audit:read must NEVER be delegated');

    // Revoke salesLead -> prodLead delegation -> prodLead immediately loses dept-sales access
    const revokeRes = await apiReq(baseUrl, 'POST', `/api/rbac/delegations/${delId}/revoke`, salesLeadToken, {});
    assert.equal(revokeRes.status, 200);
    const afterRevokeRead = await apiReq(baseUrl, 'GET', `/api/workitems/${salesWorkItemId}`, prodLeadToken);
    assert.equal(afterRevokeRead.status, 403, 'Revoked delegation must immediately stop granting access');

    // Clean up remaining delegations
    await apiReq(baseUrl, 'POST', `/api/rbac/delegations/${hop2Id}/revoke`, execToken, {});
    await apiReq(baseUrl, 'POST', `/api/rbac/delegations/${execDelId}/revoke`, execToken, {});
  });

  it('5. Effective Access Inspector & Live Access Simulator enforce RBAC and return accurate traces', async () => {
    // Non-admin member cannot inspect or simulate another user
    const forbiddenInspect = await apiReq(baseUrl, 'GET', '/api/rbac/effective-access/usr-shen', memberToken);
    assert.equal(forbiddenInspect.status, 403);
    const forbiddenSim = await apiReq(baseUrl, 'POST', '/api/rbac/simulate-access', memberToken, {
      userId: 'usr-shen',
      targetType: 'permission',
      permission: 'role:manage',
    });
    assert.equal(forbiddenSim.status, 403);

    // Self-inspection works for any authenticated user
    const selfInspect = await apiReq(baseUrl, 'GET', `/api/rbac/effective-access/${memberUserId}`, memberToken);
    assert.equal(selfInspect.status, 200);
    const selfReport = selfInspect.data.report as {
      maxConfidentialityLevel: string;
      canViewSensitiveFields: boolean;
      permissions: string[];
    };
    assert.equal(selfReport.maxConfidentialityLevel, 'public');
    assert.equal(selfReport.canViewSensitiveFields, false);

    // Admin simulates prodLead accessing dept-sales (denied) vs dept-prod (allowed)
    const simDeniedDept = await apiReq(baseUrl, 'POST', '/api/rbac/simulate-access', execToken, {
      userId: 'usr-lin',
      targetType: 'department',
      departmentId: 'dept-sales',
      mode: 'read',
    });
    assert.equal(simDeniedDept.status, 200);
    assert.equal((simDeniedDept.data.result as { allowed: boolean }).allowed, false);

    const simAllowedDept = await apiReq(baseUrl, 'POST', '/api/rbac/simulate-access', execToken, {
      userId: 'usr-lin',
      targetType: 'department',
      departmentId: 'dept-prod',
      mode: 'write',
    });
    assert.equal(simAllowedDept.status, 200);
    assert.equal((simAllowedDept.data.result as { allowed: boolean }).allowed, true);

    // Admin simulates prodLead checking field:sensitive_read (allowed) vs org:manage (denied)
    const simSensitive = await apiReq(baseUrl, 'POST', '/api/rbac/simulate-access', execToken, {
      userId: 'usr-lin',
      targetType: 'permission',
      permission: 'field:sensitive_read',
    });
    assert.equal(simSensitive.status, 200);
    assert.equal((simSensitive.data.result as { allowed: boolean }).allowed, true);
  });
});

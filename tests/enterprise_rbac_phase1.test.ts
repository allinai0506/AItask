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

describe('Enterprise RBAC Phase 1 (6-Tier Scopes, Multi-Level Dept Tree, Multi-Role, SoD, Fine-Grained Permissions)', () => {
  let server: http.Server;
  let baseUrl = '';
  let execToken = '';
  let prodLeadToken = '';
  let salesLeadToken = '';
  let sampleProjectId = '';

  const testPwd = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
  const createdPassword = 'HAFlow#Phase1!2026';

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
    const projects = (boot.data.projects as Array<{ id: string }>) || [];
    assert.ok(projects.length > 0, 'Seed must include at least one project');
    sampleProjectId = projects[0].id;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1. Built-in role edits persisted to DB take effect immediately on authorization', async () => {
    const beforeMe = await apiReq(baseUrl, 'GET', '/api/auth/me', prodLeadToken);
    assert.equal(beforeMe.status, 200);
    const origPerms = (beforeMe.data.permissions as string[]) || [];
    assert.ok(origPerms.includes('risk:scan'), 'DEPT_LEAD should initially have risk:scan');

    // Remove risk:scan from built-in DEPT_LEAD (role-dept-lead)
    const strippedPerms = origPerms.filter((p) => p !== 'risk:scan');
    const patchRes = await apiReq(baseUrl, 'PATCH', '/api/rbac/roles/role-dept-lead', execToken, {
      permissions: strippedPerms,
    });
    assert.equal(patchRes.status, 200);

    // Immediately blocked on POST /api/risks/scan
    const deniedScan = await apiReq(baseUrl, 'POST', '/api/risks/scan', prodLeadToken, {});
    assert.equal(deniedScan.status, 403, 'Built-in role edit must take effect immediately');

    // Verify /api/bootstrap roles returns canonical PermissionAction codes
    const bootRes = await apiReq(baseUrl, 'GET', '/api/bootstrap', execToken);
    assert.equal(bootRes.status, 200);
    const roles = bootRes.data.roles as Array<{ id: string; permissions: string[] }>;
    const leadRole = roles.find((r) => r.id === 'role-dept-lead');
    assert.ok(leadRole);
    assert.ok(!leadRole.permissions.includes('risk:scan'));
    assert.ok(leadRole.permissions.includes('workitem:read'));

    // Restore original permissions for subsequent tests
    const restoreRes = await apiReq(baseUrl, 'PATCH', '/api/rbac/roles/role-dept-lead', execToken, {
      permissions: origPerms,
    });
    assert.equal(restoreRes.status, 200);
    const allowedScan = await apiReq(baseUrl, 'POST', '/api/risks/scan', prodLeadToken, {});
    assert.equal(allowedScan.status, 200);
  });

  it('2. Multi-level department tree supports parentDepartmentId, rejects cycles & parent deletion, and powers dept_and_sub scope', async () => {
    const buRes = await apiReq(baseUrl, 'POST', '/api/departments', execToken, {
      name: '华东事业部',
      code: 'BU-EAST',
      capacityHoursPerWeek: 300,
    });
    assert.equal(buRes.status, 201);
    const buId = String((buRes.data.department as Record<string, unknown>).id);

    const subRes = await apiReq(baseUrl, 'POST', '/api/departments', execToken, {
      name: '华东交付中心',
      code: 'BU-EAST-DEL',
      parentDepartmentId: buId,
      capacityHoursPerWeek: 200,
    });
    assert.equal(subRes.status, 201);
    const subId = String((subRes.data.department as Record<string, unknown>).id);

    const leafRes = await apiReq(baseUrl, 'POST', '/api/departments', execToken, {
      name: '上海现场实施组',
      code: 'BU-EAST-SH',
      parentDepartmentId: subId,
      capacityHoursPerWeek: 120,
    });
    assert.equal(leafRes.status, 201);
    const leafId = String((leafRes.data.department as Record<string, unknown>).id);

    // Cycle detection: cannot set BU-EAST's parent to its own descendant BU-EAST-SH
    const cycleRes = await apiReq(baseUrl, 'PATCH', `/api/departments/${buId}`, execToken, {
      parentDepartmentId: leafId,
    });
    assert.equal(cycleRes.status, 400);

    // Cannot delete parent department while it still has child departments
    const delParentRes = await apiReq(baseUrl, 'DELETE', `/api/departments/${buId}`, execToken);
    assert.equal(delParentRes.status, 409);

    // Create BU Director role with dept_and_sub data scope
    const roleRes = await apiReq(baseUrl, 'POST', '/api/rbac/roles', execToken, {
      name: '事业部总经理',
      code: 'BU_DIRECTOR_TEST',
      dataScope: 'dept_and_sub',
      permissions: ['workitem:read', 'workitem:write', 'project:read', 'analytics:department', 'analytics:self'],
    });
    assert.equal(roleRes.status, 201);
    const buRoleId = String((roleRes.data.role as Record<string, unknown>).id);

    // Create BU Director in buId and leaf engineer in leafId
    const dirRes = await apiReq(baseUrl, 'POST', '/api/users', execToken, {
      name: '华东总',
      email: 'east.dir@huachen-tech.cn',
      title: '事业部总经理',
      departmentId: buId,
      roleIds: [buRoleId],
      initialPassword: createdPassword,
    });
    assert.equal(dirRes.status, 201);

    const leafUserRes = await apiReq(baseUrl, 'POST', '/api/users', execToken, {
      name: '上海工程师',
      email: 'sh.eng@huachen-tech.cn',
      title: '实施工程师',
      departmentId: leafId,
      roleIds: ['role-ic'],
      initialPassword: createdPassword,
    });
    assert.equal(leafUserRes.status, 201);
    const leafUserId = String((leafUserRes.data.user as Record<string, unknown>).id);

    // Create a work item in leafId with full 7 elements
    const wiRes = await apiReq(baseUrl, 'POST', '/api/workitems', execToken, {
      title: '上海客户机房割接实施',
      objective: '完成华东子部门现场割接并确保核心链路零中断',
      departmentId: leafId,
      ownerId: leafUserId,
      priority: 'P1',
      startDate: '2026-12-05',
      dueDate: '2026-12-20',
      acceptanceCriteria: '割接零中断且客户签收报告归档',
      projectId: sampleProjectId,
    });
    assert.equal(wiRes.status, 201, `Work item create failed: ${JSON.stringify(wiRes.data)}`);
    const leafWorkItemId = String(wiRes.data.id);

    const dirToken = await loginAs(baseUrl, 'east.dir@huachen-tech.cn', createdPassword);

    // BU Director CAN read leaf descendant work item & leaf department dashboard
    const readLeafWi = await apiReq(baseUrl, 'GET', `/api/workitems/${leafWorkItemId}`, dirToken);
    assert.equal(readLeafWi.status, 200);
    const leafDash = await apiReq(baseUrl, 'GET', `/api/dashboards/department?departmentId=${leafId}`, dirToken);
    assert.equal(leafDash.status, 200);

    // BU Director CANNOT access unrelated dept-sales dashboard
    const salesDash = await apiReq(baseUrl, 'GET', '/api/dashboards/department?departmentId=dept-sales', dirToken);
    assert.equal(salesDash.status, 403);
  });

  it('3. custom_departments scope validates non-empty selection and enforces exact cross-department boundaries', async () => {
    const badRole = await apiReq(baseUrl, 'POST', '/api/rbac/roles', execToken, {
      name: '无效跨部门角色',
      code: 'BAD_CUSTOM_DEPTS',
      dataScope: 'custom_departments',
      customDepartmentIds: [],
      permissions: ['workitem:read'],
    });
    assert.equal(badRole.status, 400);

    const customRoleRes = await apiReq(baseUrl, 'POST', '/api/rbac/roles', execToken, {
      name: '销研联合经理',
      code: 'SALES_RD_MGR',
      dataScope: 'custom_departments',
      customDepartmentIds: ['dept-sales', 'dept-rd'],
      permissions: ['workitem:read', 'project:read', 'analytics:department', 'analytics:self'],
    });
    assert.equal(customRoleRes.status, 201);
    const customRoleId = String((customRoleRes.data.role as Record<string, unknown>).id);

    // Assign to user residing in dept-prod
    const uRes = await apiReq(baseUrl, 'POST', '/api/users', execToken, {
      name: '跨部门督办员',
      email: 'cross.dept@huachen-tech.cn',
      title: '运营督办',
      departmentId: 'dept-prod',
      roleIds: [customRoleId],
      initialPassword: createdPassword,
    });
    assert.equal(uRes.status, 201);
    const token = await loginAs(baseUrl, 'cross.dept@huachen-tech.cn', createdPassword);

    // Allowed: dept-sales and dept-rd dashboards
    assert.equal((await apiReq(baseUrl, 'GET', '/api/dashboards/department?departmentId=dept-sales', token)).status, 200);
    assert.equal((await apiReq(baseUrl, 'GET', '/api/dashboards/department?departmentId=dept-rd', token)).status, 200);

    // Denied: unrelated dept-prod dashboard (not in customDepartmentIds!)
    assert.equal((await apiReq(baseUrl, 'GET', '/api/dashboards/department?departmentId=dept-prod', token)).status, 403);
  });

  it('4. Strict self and project scopes block same-department colleagues tasks (Gap #2 fix)', async () => {
    const selfRoleRes = await apiReq(baseUrl, 'POST', '/api/rbac/roles', execToken, {
      name: '严格仅本人角色',
      code: 'STRICT_SELF_ONLY',
      dataScope: 'self',
      permissions: ['workitem:read', 'workitem:write', 'project:read', 'analytics:self'],
    });
    assert.equal(selfRoleRes.status, 201);
    const selfRoleId = String((selfRoleRes.data.role as Record<string, unknown>).id);

    const projRoleRes = await apiReq(baseUrl, 'POST', '/api/rbac/roles', execToken, {
      name: '严格项目专员',
      code: 'STRICT_PROJECT_ONLY',
      dataScope: 'project',
      permissions: ['workitem:read', 'workitem:write', 'project:read', 'analytics:self'],
    });
    assert.equal(projRoleRes.status, 201);
    const projRoleId = String((projRoleRes.data.role as Record<string, unknown>).id);

    // Three colleagues in the exact same department (dept-sales)
    const colA = await apiReq(baseUrl, 'POST', '/api/users', execToken, {
      name: '销售同事甲',
      email: 'sales.a@huachen-tech.cn',
      title: '大客户专员',
      departmentId: 'dept-sales',
      roleIds: [selfRoleId],
      initialPassword: createdPassword,
    });
    assert.equal(colA.status, 201);
    const colAId = String((colA.data.user as Record<string, unknown>).id);

    const colB = await apiReq(baseUrl, 'POST', '/api/users', execToken, {
      name: '销售同事乙',
      email: 'sales.b@huachen-tech.cn',
      title: '大客户专员',
      departmentId: 'dept-sales',
      roleIds: [selfRoleId],
      initialPassword: createdPassword,
    });
    assert.equal(colB.status, 201);

    const colC = await apiReq(baseUrl, 'POST', '/api/users', execToken, {
      name: '销售同事丙',
      email: 'sales.c@huachen-tech.cn',
      title: '项目专员',
      departmentId: 'dept-sales',
      roleIds: [projRoleId],
      initialPassword: createdPassword,
    });
    assert.equal(colC.status, 201);

    // Create a work item in dept-sales owned by Colleague A (project without B or C as member)
    const wiRes = await apiReq(baseUrl, 'POST', '/api/workitems', execToken, {
      title: '同事甲专属机密报价核算任务',
      objective: '独立完成大客户专项报价测算与风险审核',
      departmentId: 'dept-sales',
      ownerId: colAId,
      priority: 'P2',
      startDate: '2026-12-05',
      dueDate: '2026-12-22',
      acceptanceCriteria: '报价单审核归档完成',
      projectId: sampleProjectId,
    });
    assert.equal(wiRes.status, 201, `Work item create failed: ${JSON.stringify(wiRes.data)}`);
    const privateWiId = String(wiRes.data.id);

    const tokenA = await loginAs(baseUrl, 'sales.a@huachen-tech.cn', createdPassword);
    const tokenB = await loginAs(baseUrl, 'sales.b@huachen-tech.cn', createdPassword);
    const tokenC = await loginAs(baseUrl, 'sales.c@huachen-tech.cn', createdPassword);

    // Colleague A can read their own task
    assert.equal((await apiReq(baseUrl, 'GET', `/api/workitems/${privateWiId}`, tokenA)).status, 200);

    // Same-department Colleague B (strict self) MUST be denied (403) and not see it in bootstrap
    assert.equal((await apiReq(baseUrl, 'GET', `/api/workitems/${privateWiId}`, tokenB)).status, 403);
    const bootB = await apiReq(baseUrl, 'GET', '/api/bootstrap', tokenB);
    const bItems = (bootB.data.workItems as Array<{ id: string }>) || [];
    assert.ok(!bItems.some((w) => w.id === privateWiId), 'Strict self user must not see same-dept colleague task');

    // Same-department Colleague C (strict project, not member of sampleProjectId) MUST also be denied (403)
    assert.equal((await apiReq(baseUrl, 'GET', `/api/workitems/${privateWiId}`, tokenC)).status, 403);
  });

  it('5. Custom enterprise-scope role receives full signals, audit logs, and strategic dashboard (Gap #3 fix)', async () => {
    const auditorRole = await apiReq(baseUrl, 'POST', '/api/rbac/roles', execToken, {
      name: '独立安全审计员',
      code: 'SEC_AUDITOR_TEST',
      dataScope: 'enterprise',
      permissions: ['audit:read', 'signal:read', 'discovery:read', 'analytics:enterprise', 'analytics:self', 'data:export'],
    });
    assert.equal(auditorRole.status, 201);
    const auditorRoleId = String((auditorRole.data.role as Record<string, unknown>).id);

    const auditorUser = await apiReq(baseUrl, 'POST', '/api/users', execToken, {
      name: '独立审计员',
      email: 'auditor@huachen-tech.cn',
      title: '合规审计官',
      departmentId: 'dept-sales',
      roleIds: [auditorRoleId],
      initialPassword: createdPassword,
    });
    assert.equal(auditorUser.status, 201);
    const auditorToken = await loginAs(baseUrl, 'auditor@huachen-tech.cn', createdPassword);

    // Strategic dashboard must succeed for custom enterprise role
    const stratRes = await apiReq(baseUrl, 'GET', '/api/dashboards/strategic', auditorToken);
    assert.equal(stratRes.status, 200);

    // Bootstrap must include cross-department signals and enterprise audit logs
    const bootExec = await apiReq(baseUrl, 'GET', '/api/bootstrap', execToken);
    const bootAud = await apiReq(baseUrl, 'GET', '/api/bootstrap', auditorToken);
    assert.equal(bootAud.status, 200);
    assert.equal(
      (bootAud.data.signals as unknown[]).length,
      (bootExec.data.signals as unknown[]).length,
      'Custom enterprise role must see all enterprise signals'
    );
    assert.ok((bootAud.data.events as unknown[]).length > 0, 'Custom enterprise auditor must see audit logs');
  });

  it('6. Multi-role assignment grants union of permissions & scopes via PATCH /users/:id/roles', async () => {
    const roleA = await apiReq(baseUrl, 'POST', '/api/rbac/roles', execToken, {
      name: '知识管理员测试',
      code: 'KNOWLEDGE_ADMIN_TEST',
      dataScope: 'department',
      permissions: ['knowledge:read', 'knowledge:write', 'analytics:self'],
    });
    assert.equal(roleA.status, 201);
    const roleAId = String((roleA.data.role as Record<string, unknown>).id);

    const roleB = await apiReq(baseUrl, 'POST', '/api/rbac/roles', execToken, {
      name: '文档编辑员测试',
      code: 'DOC_EDITOR_TEST',
      dataScope: 'custom_departments',
      customDepartmentIds: ['dept-sales'],
      permissions: ['doc:read', 'doc:write', 'connector:read', 'analytics:self'],
    });
    assert.equal(roleB.status, 201);
    const roleBId = String((roleB.data.role as Record<string, unknown>).id);

    const multiUser = await apiReq(baseUrl, 'POST', '/api/users', execToken, {
      name: '复合岗位专员',
      email: 'multi.role@huachen-tech.cn',
      title: '知识与文档专员',
      departmentId: 'dept-prod',
      roleIds: [roleAId],
      initialPassword: createdPassword,
    });
    assert.equal(multiUser.status, 201);
    const multiUserId = String((multiUser.data.user as Record<string, unknown>).id);
    const multiToken = await loginAs(baseUrl, 'multi.role@huachen-tech.cn', createdPassword);

    // Initially only has knowledge:read/write, NOT doc:read
    assert.equal((await apiReq(baseUrl, 'GET', '/api/knowledge/documents', multiToken)).status, 200);
    assert.equal((await apiReq(baseUrl, 'GET', '/api/doc-studio/overview', multiToken)).status, 403);

    // Grant second role via PATCH /users/:id/roles
    const assignRes = await apiReq(baseUrl, 'PATCH', `/api/users/${multiUserId}/roles`, execToken, {
      roleIds: [roleAId, roleBId],
    });
    assert.equal(assignRes.status, 200);
    assert.equal((assignRes.data.roles as unknown[]).length, 2);

    // Immediately gains doc:read & connector:read via union without re-login!
    const meRes = await apiReq(baseUrl, 'GET', '/api/auth/me', multiToken);
    assert.equal(meRes.status, 200);
    assert.equal((meRes.data.roles as unknown[]).length, 2);
    const perms = meRes.data.permissions as string[];
    assert.ok(perms.includes('knowledge:write'));
    assert.ok(perms.includes('doc:write'));
    assert.ok(perms.includes('connector:read'));

    assert.equal((await apiReq(baseUrl, 'GET', '/api/doc-studio/overview', multiToken)).status, 200);
  });

  it('7. Separation of Duties (三员分立) separates org:manage from role:manage cleanly', async () => {
    const sysAdminRole = await apiReq(baseUrl, 'POST', '/api/rbac/roles', execToken, {
      name: '系统运维管理员测试',
      code: 'SOD_SYS_ADMIN',
      dataScope: 'enterprise',
      permissions: ['org:manage', 'analytics:self'],
    });
    assert.equal(sysAdminRole.status, 201);
    const sysAdminRoleId = String((sysAdminRole.data.role as Record<string, unknown>).id);

    const secOfficerRole = await apiReq(baseUrl, 'POST', '/api/rbac/roles', execToken, {
      name: '安全保密员测试',
      code: 'SOD_SEC_OFFICER',
      dataScope: 'enterprise',
      permissions: ['role:manage', 'analytics:self'],
    });
    assert.equal(secOfficerRole.status, 201);
    const secOfficerRoleId = String((secOfficerRole.data.role as Record<string, unknown>).id);

    const sysUser = await apiReq(baseUrl, 'POST', '/api/users', execToken, {
      name: '系统管理员小王',
      email: 'sod.sys@huachen-tech.cn',
      title: '系统运维管理员',
      departmentId: 'dept-rd',
      roleIds: [sysAdminRoleId],
      initialPassword: createdPassword,
    });
    assert.equal(sysUser.status, 201);
    const sysUserId = String((sysUser.data.user as Record<string, unknown>).id);

    const secUser = await apiReq(baseUrl, 'POST', '/api/users', execToken, {
      name: '安全保密员小李',
      email: 'sod.sec@huachen-tech.cn',
      title: '安全保密员',
      departmentId: 'dept-rd',
      roleIds: [secOfficerRoleId],
      initialPassword: createdPassword,
    });
    assert.equal(secUser.status, 201);

    const sysToken = await loginAs(baseUrl, 'sod.sys@huachen-tech.cn', createdPassword);
    const secToken = await loginAs(baseUrl, 'sod.sec@huachen-tech.cn', createdPassword);

    // SYS_ADMIN CAN create departments and edit member title
    const createDeptRes = await apiReq(baseUrl, 'POST', '/api/departments', sysToken, {
      name: '平台基础设施组',
      code: 'INFRA-OPS',
    });
    assert.equal(createDeptRes.status, 201);

    const editTitleRes = await apiReq(baseUrl, 'PATCH', `/api/users/${sysUserId}`, sysToken, {
      title: '资深系统运维管理员',
    });
    assert.equal(editTitleRes.status, 200);

    // SYS_ADMIN CANNOT create roles or escalate their own role via PATCH /users/:id or /users/:id/roles
    const sysCreateRole = await apiReq(baseUrl, 'POST', '/api/rbac/roles', sysToken, {
      name: '越权角色',
      code: 'ESCALATE_TEST',
      dataScope: 'enterprise',
      permissions: ['org:manage', 'role:manage'],
    });
    assert.equal(sysCreateRole.status, 403);

    const sysEscalateSelf = await apiReq(baseUrl, 'PATCH', `/api/users/${sysUserId}`, sysToken, {
      roleIds: ['role-exec'],
    });
    assert.equal(sysEscalateSelf.status, 403);

    const sysEscalateEndpoint = await apiReq(baseUrl, 'PATCH', `/api/users/${sysUserId}/roles`, sysToken, {
      roleIds: ['role-exec'],
    });
    assert.equal(sysEscalateEndpoint.status, 403);

    // SECURITY_OFFICER CAN create roles and assign roles, but CANNOT create departments
    const secCreateRole = await apiReq(baseUrl, 'POST', '/api/rbac/roles', secToken, {
      name: '合规专员',
      code: 'COMPLIANCE_SPEC',
      dataScope: 'department',
      permissions: ['workitem:read', 'knowledge:read'],
    });
    assert.equal(secCreateRole.status, 201);

    const secCreateDept = await apiReq(baseUrl, 'POST', '/api/departments', secToken, {
      name: '未授权新建部门',
      code: 'UNAUTH-DEPT',
    });
    assert.equal(secCreateDept.status, 403);

    // Confirm salesLead still isolated and healthy
    assert.equal((await apiReq(baseUrl, 'GET', '/api/auth/me', salesLeadToken)).status, 200);
  });
});

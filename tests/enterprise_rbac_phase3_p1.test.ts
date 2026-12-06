import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import { EnterpriseLLMClient } from '../server/llm/llmClient';

async function startTempServer() {
  const { app, db } = createHAFlowApp({ dbPath: ':memory:', llmClient: new EnterpriseLLMClient() });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    db,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}

async function login(baseUrl: string, identifier: string, password: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password }),
  });
  const text = await res.text();
  assert.equal(res.status, 200, `Login failed for ${identifier}: ${text}`);
  return (JSON.parse(text) as { token: string }).token;
}

test('Enterprise RBAC Phase 3 P1: SoD Hard Block, Org Enhancement, External Isolation, JML Cleanup & Scoped Role Binding', async () => {
  const testPwd = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
  const { baseUrl, db, close } = await startTempServer();

  const authHeaders = (token: string) => ({
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  });

  try {
    const execToken = await login(baseUrl, 'usr-shen', testPwd);

    // -------------------------------------------------------------------------
    // 1. BUILT-IN 3-OFFICER SoD HARD BLOCK + CUSTOM SoD CRUD
    // -------------------------------------------------------------------------
    const sodListRes = await fetch(`${baseUrl}/api/rbac/sod-rules`, {
      headers: { Authorization: `Bearer ${execToken}` },
    });
    assert.equal(sodListRes.status, 200);
    const sodList = (await sodListRes.json()) as {
      rules: Array<{ id: string; isSystem: boolean; leftValue: string; rightValue: string }>;
    };
    assert.ok(sodList.rules.length >= 3, 'Expected 3 built-in three-officer SoD rules');

    // Built-in rule cannot be deleted
    const builtinRule = sodList.rules.find((r) => r.isSystem);
    assert.ok(builtinRule);
    const delBuiltinRes = await fetch(`${baseUrl}/api/rbac/sod-rules/${builtinRule.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${execToken}` },
    });
    assert.equal(delBuiltinRes.status, 400);

    // Create two custom roles: Security Secrecy Officer (role:manage) & Security Auditor (audit:read)
    const secRoleRes = await fetch(`${baseUrl}/api/rbac/roles`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        name: '安全保密员',
        code: 'SEC_OFFICER',
        description: '仅管理角色与授权',
        dataScope: 'enterprise',
        permissions: ['workitem:read', 'role:manage'],
      }),
    });
    assert.equal(secRoleRes.status, 201);
    const secRoleId = ((await secRoleRes.json()) as { role: { id: string } }).role.id;

    const audRoleRes = await fetch(`${baseUrl}/api/rbac/roles`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        name: '安全审计员',
        code: 'AUD_OFFICER',
        description: '仅查看只追加审计日志',
        dataScope: 'enterprise',
        permissions: ['workitem:read', 'audit:read'],
      }),
    });
    assert.equal(audRoleRes.status, 201);
    const audRoleId = ((await audRoleRes.json()) as { role: { id: string } }).role.id;

    // Create a clean test user
    const depts = db.getDepartments();
    const deptA = depts[0];
    const deptB = depts[1] || depts[0];
    assert.ok(deptA && deptB);

    const createUserRes = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        name: '赵合规',
        initialPassword: 'CompliancePass123!',
        email: 'zhao.compliance@haflow.cn',
        title: '合规专员',
        departmentId: deptA.id,
        roleId: secRoleId,
      }),
    });
    assert.equal(createUserRes.status, 201);
    const complianceUser = ((await createUserRes.json()) as { user: { id: string } }).user;

    // Attempt to assign BOTH SEC_OFFICER (role:manage) and AUD_OFFICER (audit:read) -> 409 SOD_CONFLICT
    const conflictPatchRes = await fetch(`${baseUrl}/api/users/${complianceUser.id}/roles`, {
      method: 'PATCH',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        roleGrants: [
          { roleId: secRoleId, expiresAt: null },
          { roleId: audRoleId, expiresAt: null },
        ],
      }),
    });
    assert.equal(conflictPatchRes.status, 409);
    const conflictBody = (await conflictPatchRes.json()) as { code: string; violations: unknown[] };
    assert.equal(conflictBody.code, 'SOD_CONFLICT');
    assert.ok(conflictBody.violations.length >= 1);

    // Custom role_pair SoD rule CRUD
    const roleBuyerRes = await fetch(`${baseUrl}/api/rbac/roles`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        name: '采购制单员',
        code: 'PROC_BUYER',
        description: '发起采购任务',
        dataScope: 'department',
        permissions: ['workitem:read', 'workitem:write'],
      }),
    });
    assert.equal(roleBuyerRes.status, 201);
    const buyerRoleId = ((await roleBuyerRes.json()) as { role: { id: string } }).role.id;

    const rolePayRes = await fetch(`${baseUrl}/api/rbac/roles`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        name: '财务付款复核员',
        code: 'FIN_PAYER',
        description: '审批付款验收',
        dataScope: 'department',
        permissions: ['workitem:read', 'workitem:accept'],
      }),
    });
    assert.equal(rolePayRes.status, 201);
    const payerRoleId = ((await rolePayRes.json()) as { role: { id: string } }).role.id;

    const createCustomSodRes = await fetch(`${baseUrl}/api/rbac/sod-rules`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        name: '采购制单与付款复核互斥',
        description: '防止自采自付',
        ruleType: 'role_pair',
        leftValue: buyerRoleId,
        rightValue: payerRoleId,
        enabled: true,
      }),
    });
    assert.equal(createCustomSodRes.status, 201);
    const customSodId = ((await createCustomSodRes.json()) as { rule: { id: string } }).rule.id;

    // Assigning buyer + payer triggers custom SoD 409
    const customConflictRes = await fetch(`${baseUrl}/api/users/${complianceUser.id}/roles`, {
      method: 'PATCH',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        roleGrants: [
          { roleId: buyerRoleId, expiresAt: null },
          { roleId: payerRoleId, expiresAt: null },
        ],
      }),
    });
    assert.equal(customConflictRes.status, 409);

    // Disable custom SoD rule -> assignment succeeds -> delete custom rule works
    const disableRes = await fetch(`${baseUrl}/api/rbac/sod-rules/${customSodId}`, {
      method: 'PATCH',
      headers: authHeaders(execToken),
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(disableRes.status, 200);

    const allowAfterDisableRes = await fetch(`${baseUrl}/api/users/${complianceUser.id}/roles`, {
      method: 'PATCH',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        roleGrants: [
          { roleId: buyerRoleId, expiresAt: null },
          { roleId: payerRoleId, expiresAt: null },
        ],
      }),
    });
    assert.equal(allowAfterDisableRes.status, 200);

    const delCustomRes = await fetch(`${baseUrl}/api/rbac/sod-rules/${customSodId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${execToken}` },
    });
    assert.equal(delCustomRes.status, 200);

    // -------------------------------------------------------------------------
    // 2. ORG ENHANCEMENT (SECONDARY DEPTS, DIRECT MANAGER CYCLE, EXTERNAL ISOLATION)
    // -------------------------------------------------------------------------
    // Create external contractor reporting to usr-lin
    const extRes = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        name: '外包测试顾问',
        initialPassword: 'ExternalPass123!',
        email: 'ext.vendor@partner.cn',
        title: '驻场交付顾问',
        departmentId: deptA.id,
        secondaryDepartmentIds: deptB.id !== deptA.id ? [deptB.id] : [],
        directManagerId: 'usr-lin',
        employmentType: 'external',
        roleId: 'role-ic',
      }),
    });
    assert.equal(extRes.status, 201);
    const extUser = ((await extRes.json()) as {
      user: { id: string; email: string; employmentType: string; directManagerId: string };
    }).user;
    assert.equal(extUser.employmentType, 'external');
    assert.equal(extUser.directManagerId, 'usr-lin');

    // Direct manager self-cycle must be rejected (400)
    const selfMgrRes = await fetch(`${baseUrl}/api/users/${extUser.id}`, {
      method: 'PATCH',
      headers: authHeaders(execToken),
      body: JSON.stringify({ directManagerId: extUser.id }),
    });
    assert.equal(selfMgrRes.status, 400);

    // External contractor directory isolation in /api/bootstrap: cannot enumerate all company staff
    const extToken = await login(baseUrl, extUser.email, 'ExternalPass123!');
    const extBootRes = await fetch(`${baseUrl}/api/bootstrap`, {
      headers: { Authorization: `Bearer ${extToken}` },
    });
    assert.equal(extBootRes.status, 200);
    const extBoot = (await extBootRes.json()) as { users: Array<{ id: string }> };
    const extVisibleIds = new Set(extBoot.users.map((u) => u.id));
    assert.ok(extVisibleIds.has(extUser.id), 'External user should see self');
    assert.ok(extVisibleIds.has('usr-lin'), 'External user should see direct manager');
    assert.ok(
      extBoot.users.length < db.getUsers().length,
      `Expected external contractor directory isolation, got ${extBoot.users.length} of ${db.getUsers().length}`
    );

    // -------------------------------------------------------------------------
    // 3. JML TRANSFER / DEACTIVATION DERIVED ACCESS PREVIEW & ONE-CLICK CLEANUP
    // -------------------------------------------------------------------------
    const sampleWorkItem = db.getWorkItems()[0];
    assert.ok(sampleWorkItem);
    const aclRes = await fetch(`${baseUrl}/api/rbac/resource-acls`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        resourceType: 'workitem',
        resourceId: sampleWorkItem.id,
        subjectType: 'user',
        subjectId: extUser.id,
        effect: 'allow',
        accessLevel: 'read',
        reason: '项目临时查阅',
      }),
    });
    assert.equal(aclRes.status, 201);

    const previewRes = await fetch(`${baseUrl}/api/users/${extUser.id}/derived-access`, {
      headers: { Authorization: `Bearer ${execToken}` },
    });
    assert.equal(previewRes.status, 200);
    const preview = (await previewRes.json()) as {
      summary: { activeResourceAllowlistCount: number };
    };
    assert.ok(preview.summary.activeResourceAllowlistCount >= 1);

    // Deactivate with cleanupDerivedAccess: true -> revokes allowlist ACL automatically
    const jmlRes = await fetch(`${baseUrl}/api/users/${extUser.id}`, {
      method: 'PATCH',
      headers: authHeaders(execToken),
      body: JSON.stringify({ active: false, cleanupDerivedAccess: true }),
    });
    assert.equal(jmlRes.status, 200);
    const jmlBody = (await jmlRes.json()) as {
      jmlCleanup?: { deletedResourceAllowlistCount: number };
    };
    assert.ok((jmlBody.jmlCleanup?.deletedResourceAllowlistCount || 0) >= 1);

    const afterPreviewRes = await fetch(`${baseUrl}/api/users/${extUser.id}/derived-access`, {
      headers: { Authorization: `Bearer ${execToken}` },
    });
    assert.equal(afterPreviewRes.status, 200);
    const afterPreview = (await afterPreviewRes.json()) as {
      summary: { activeResourceAllowlistCount: number };
    };
    assert.equal(afterPreview.summary.activeResourceAllowlistCount, 0);

    // -------------------------------------------------------------------------
    // 4. SCOPED ROLE BINDING (SAME ROLE, DIFFERENT DEPARTMENT SCOPE PER USER)
    // -------------------------------------------------------------------------
    const deptNorthRes = await fetch(`${baseUrl}/api/departments`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({ name: '华北销售部', code: 'SALES-NORTH', parentDepartmentId: null }),
    });
    assert.equal(deptNorthRes.status, 201);
    const deptNorthId = ((await deptNorthRes.json()) as { department: { id: string } }).department.id;

    const deptEastRes = await fetch(`${baseUrl}/api/departments`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({ name: '华东销售部', code: 'SALES-EAST', parentDepartmentId: null }),
    });
    assert.equal(deptEastRes.status, 201);
    const deptEastId = ((await deptEastRes.json()) as { department: { id: string } }).department.id;

    const regionalLeadRes = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        name: '王华北',
        initialPassword: 'RegionalLead123!',
        email: 'wang.north@haflow.cn',
        title: '华北大区负责人',
        departmentId: deptNorthId,
        roleGrants: [{ roleId: 'role-dept-lead', expiresAt: null, scopeDepartmentIds: [deptNorthId] }],
      }),
    });
    assert.equal(regionalLeadRes.status, 201);
    const regionalLead = ((await regionalLeadRes.json()) as { user: { id: string } }).user;

    // Simulate access: allowed to manage deptNorth, denied for deptEast
    const simNorthRes = await fetch(`${baseUrl}/api/rbac/simulate-access`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        userId: regionalLead.id,
        targetType: 'department',
        mode: 'write',
        departmentId: deptNorthId,
      }),
    });
    assert.equal(simNorthRes.status, 200);
    assert.equal(((await simNorthRes.json()) as { result: { allowed: boolean } }).result.allowed, true);

    const simEastRes = await fetch(`${baseUrl}/api/rbac/simulate-access`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        userId: regionalLead.id,
        targetType: 'department',
        mode: 'read',
        departmentId: deptEastId,
      }),
    });
    assert.equal(simEastRes.status, 200);
    assert.equal(((await simEastRes.json()) as { result: { allowed: boolean } }).result.allowed, false);

    // Effective access report surfaces scopeDepartmentNames
    const effRes = await fetch(`${baseUrl}/api/rbac/effective-access/${regionalLead.id}`, {
      headers: { Authorization: `Bearer ${execToken}` },
    });
    assert.equal(effRes.status, 200);
    const effBody = (await effRes.json()) as {
      report: { activeRoles: Array<{ scopeDepartmentNames?: string[] }> };
    };
    assert.ok(effBody.report.activeRoles.some((r) => (r.scopeDepartmentNames || []).includes('华北销售部')));
  } finally {
    await close();
  }
});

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
  const data = JSON.parse(text) as { token: string };
  return data.token;
}

test('Enterprise RBAC Phase 2 Complete: Subsidiary Sub-Admin, Resource ACL & ABAC, Dual-Control Approvals & Quarterly Recertification', async () => {
  const testPwd = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
  const { baseUrl, db, close } = await startTempServer();

  try {
    const execToken = await login(baseUrl, 'usr-shen', testPwd);
    const prodLeadToken = await login(baseUrl, 'usr-lin', testPwd);

    const authHeaders = (token: string) => ({
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    });

    // Locate an active MEMBER user from seed data
    const allUsers = db.getUsers();
    const memberUser = allUsers.find((u) => u.active && u.roleId === 'role-ic');
    assert.ok(memberUser, 'Expected an active MEMBER user in seed');
    const memberToken = await login(baseUrl, memberUser.id, testPwd);

    // =========================================================================
    // 1. SUBSIDIARY / SCOPED DELEGATED SUB-ADMIN
    // =========================================================================
    const subRootRes = await fetch(`${baseUrl}/api/departments`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        name: '华南智能制造子公司',
        code: 'SUB-SOUTH',
        parentDepartmentId: null,
      }),
    });
    assert.equal(subRootRes.status, 201);
    const subRootId = ((await subRootRes.json()) as { department: { id: string } }).department.id;

    // Create a user inside the subsidiary who will be delegated as sub-admin
    const subAdminUserRes = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        name: '周子管',
        initialPassword: 'SubAdminPassword123!',
        email: 'zhou.subadmin@haflow.cn',
        title: '华南子公司人事与运营主管',
        departmentId: subRootId,
        roleId: 'role-ic',
      }),
    });
    assert.equal(subAdminUserRes.status, 201);
    const subAdminUser = ((await subAdminUserRes.json()) as { user: { id: string; email: string } }).user;
    const subAdminToken = await login(baseUrl, subAdminUser.email, 'SubAdminPassword123!');

    // Before delegation: cannot create child department under subsidiary
    const preDelegateCreate = await fetch(`${baseUrl}/api/departments`, {
      method: 'POST',
      headers: authHeaders(subAdminToken),
      body: JSON.stringify({ name: '华南交付一组', code: 'SUB-SOUTH-D1', parentDepartmentId: subRootId }),
    });
    assert.equal(preDelegateCreate.status, 403);

    // Reject delegating global EXECUTIVE in allowedRoleIds
    const badSubAdminRes = await fetch(`${baseUrl}/api/rbac/sub-admins`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        userId: subAdminUser.id,
        scopeRootDepartmentIds: [subRootId],
        allowedRoleIds: ['role-exec'],
      }),
    });
    assert.equal(badSubAdminRes.status, 400);

    // Delegate as valid Subsidiary Sub-Admin
    const createSubAdminRes = await fetch(`${baseUrl}/api/rbac/sub-admins`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        userId: subAdminUser.id,
        scopeRootDepartmentIds: [subRootId],
        canManageDepartments: true,
        canManageUsers: true,
        canAssignRoles: true,
        maxAssignableClearance: 'confidential',
        notes: '华南子公司独立组织与人员管理委派',
      }),
    });
    assert.equal(createSubAdminRes.status, 201);
    const subAdminRecordId = ((await createSubAdminRes.json()) as { subAdmin: { id: string } }).subAdmin.id;

    // Verify /api/auth/me exposes active subAdminScope
    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${subAdminToken}` },
    });
    assert.equal(meRes.status, 200);
    const meJson = (await meRes.json()) as { subAdminScope: { scopeRootDepartmentIds: string[] } | null };
    assert.ok(meJson.subAdminScope);
    assert.ok(meJson.subAdminScope.scopeRootDepartmentIds.includes(subRootId));

    // Sub-admin CAN create a child department inside subsidiary subtree
    const childDeptRes = await fetch(`${baseUrl}/api/departments`, {
      method: 'POST',
      headers: authHeaders(subAdminToken),
      body: JSON.stringify({ name: '华南交付一组', code: 'SUB-SOUTH-D1', parentDepartmentId: subRootId }),
    });
    assert.equal(childDeptRes.status, 201);
    const childDeptId = ((await childDeptRes.json()) as { department: { id: string } }).department.id;

    // Sub-admin CANNOT create a top-level department or department under HQ (outside subtree)
    const outsideDeptRes = await fetch(`${baseUrl}/api/departments`, {
      method: 'POST',
      headers: authHeaders(subAdminToken),
      body: JSON.stringify({ name: '越权总部部门', code: 'HACK-HQ', parentDepartmentId: null }),
    });
    assert.equal(outsideDeptRes.status, 403);

    // Sub-admin CANNOT delete the scope root department itself
    const deleteRootRes = await fetch(`${baseUrl}/api/departments/${subRootId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${subAdminToken}` },
    });
    assert.equal(deleteRootRes.status, 403);

    // Sub-admin CAN create a new member inside child department
    const subMemberRes = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: authHeaders(subAdminToken),
      body: JSON.stringify({
        name: '吴华南',
        initialPassword: 'SouthUser123!',
        email: 'wu.south@haflow.cn',
        title: '华南实施工程师',
        departmentId: childDeptId,
        roleId: 'role-ic',
      }),
    });
    assert.equal(subMemberRes.status, 201);
    const subMemberId = ((await subMemberRes.json()) as { user: { id: string } }).user.id;

    // Sub-admin CANNOT create user outside subsidiary
    const outsideUserRes = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: authHeaders(subAdminToken),
      body: JSON.stringify({
        name: '越权外部门员工',
        initialPassword: 'HackUser123!',
        email: 'hack@haflow.cn',
        title: '工程师',
        departmentId: 'dept-prod',
        roleId: 'role-ic',
      }),
    });
    assert.equal(outsideUserRes.status, 403);

    // Sub-admin CANNOT escalate a subsidiary user to EXECUTIVE
    const escalateRoleRes = await fetch(`${baseUrl}/api/users/${subMemberId}/roles`, {
      method: 'PATCH',
      headers: authHeaders(subAdminToken),
      body: JSON.stringify({ roleIds: ['role-exec'] }),
    });
    assert.equal(escalateRoleRes.status, 403);

    // Sub-admin CANNOT self-assign roles
    const selfAssignRes = await fetch(`${baseUrl}/api/users/${subAdminUser.id}/roles`, {
      method: 'PATCH',
      headers: authHeaders(subAdminToken),
      body: JSON.stringify({ roleIds: ['role-ic'] }),
    });
    assert.equal(selfAssignRes.status, 403);

    // Sub-admin CANNOT modify an outside-subtree user
    const outsideModifyRes = await fetch(`${baseUrl}/api/users/${memberUser.id}/roles`, {
      method: 'PATCH',
      headers: authHeaders(subAdminToken),
      body: JSON.stringify({ roleIds: ['role-ic'] }),
    });
    assert.equal(outsideModifyRes.status, 403);

    // Create a custom department-scoped role (no audit:read, confidential clearance) that sub-admin CAN assign
    const subLeadRoleRes = await fetch(`${baseUrl}/api/rbac/roles`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        name: '子公司项目小组长',
        code: 'SUB_TEAM_LEAD',
        description: '仅管辖本部门及下级子部门的业务小组长',
        dataScope: 'dept_and_sub',
        maxConfidentialityLevel: 'confidential',
        permissions: ['workitem:read', 'workitem:write', 'project:read', 'project:write', 'analytics:department'],
      }),
    });
    assert.equal(subLeadRoleRes.status, 201);
    const subLeadRoleId = ((await subLeadRoleRes.json()) as { role: { id: string } }).role.id;

    // Sub-admin CAN assign non-privileged business role to member in subtree
    const assignSubLeadRes = await fetch(`${baseUrl}/api/users/${subMemberId}/roles`, {
      method: 'PATCH',
      headers: authHeaders(subAdminToken),
      body: JSON.stringify({ roleIds: [subLeadRoleId] }),
    });
    assert.equal(assignSubLeadRes.status, 200);

    // Revoke sub-admin -> immediately loses ability to create departments
    const revokeSubRes = await fetch(`${baseUrl}/api/rbac/sub-admins/${subAdminRecordId}/revoke`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({}),
    });
    assert.equal(revokeSubRes.status, 200);

    const postRevokeDept = await fetch(`${baseUrl}/api/departments`, {
      method: 'POST',
      headers: authHeaders(subAdminToken),
      body: JSON.stringify({ name: '撤销后新建部门', code: 'SUB-REVOKED', parentDepartmentId: subRootId }),
    });
    assert.equal(postRevokeDept.status, 403);

    // =========================================================================
    // 2. RESOURCE ACL (ALLOWLIST / DENYLIST) & STRUCTURED ABAC POLICY ENGINE
    // =========================================================================
    // Find a dept-prod workitem that memberUser does NOT own/assign
    const prodWorkItem = db
      .getWorkItems()
      .find((w) => w.departmentId === 'dept-prod' && w.ownerId !== memberUser.id && w.assigneeId !== memberUser.id);
    assert.ok(prodWorkItem, 'Expected a dept-prod workitem not owned by memberUser');

    // Confirm memberUser cannot edit this dept-prod workitem initially
    const beforeAclPatch = await fetch(`${baseUrl}/api/workitems/${prodWorkItem.id}`, {
      method: 'PATCH',
      headers: authHeaders(memberToken),
      body: JSON.stringify({ status: prodWorkItem.status }),
    });
    assert.equal(beforeAclPatch.status, 403);

    // Add explicit Resource ACL ALLOW (write) for memberUser on that workitem
    const allowAclRes = await fetch(`${baseUrl}/api/rbac/resource-acls`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        resourceType: 'workitem',
        resourceId: prodWorkItem.id,
        subjectType: 'user',
        subjectId: memberUser.id,
        effect: 'allow',
        accessLevel: 'write',
        reason: '跨部门联合攻坚临时白名单特例放行',
      }),
    });
    assert.equal(allowAclRes.status, 201);
    const allowAclId = ((await allowAclRes.json()) as { rule: { id: string } }).rule.id;

    // Now memberUser sees the workitem in bootstrap AND can write to it!
    const memberBootAfterAllow = await fetch(`${baseUrl}/api/bootstrap`, {
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    assert.equal(memberBootAfterAllow.status, 200);
    const bootJson = (await memberBootAfterAllow.json()) as { workItems: Array<{ id: string }> };
    assert.ok(bootJson.workItems.some((w) => w.id === prodWorkItem.id), 'Allowlisted workitem must appear in bootstrap');

    const afterAclPatch = await fetch(`${baseUrl}/api/workitems/${prodWorkItem.id}`, {
      method: 'PATCH',
      headers: authHeaders(memberToken),
      body: JSON.stringify({ status: prodWorkItem.status }),
    });
    assert.equal(afterAclPatch.status, 200);

    // Add explicit Resource ACL DENY against usr-lin (DEPT_LEAD of dept-prod) -> Deny MUST override department ownership!
    const denyAclRes = await fetch(`${baseUrl}/api/rbac/resource-acls`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        resourceType: 'workitem',
        resourceId: prodWorkItem.id,
        subjectType: 'user',
        subjectId: 'usr-lin',
        effect: 'deny',
        accessLevel: 'read',
        reason: '利益回避黑名单隔离',
      }),
    });
    assert.equal(denyAclRes.status, 201);
    const denyAclId = ((await denyAclRes.json()) as { rule: { id: string } }).rule.id;

    const leadBootAfterDeny = await fetch(`${baseUrl}/api/bootstrap`, {
      headers: { Authorization: `Bearer ${prodLeadToken}` },
    });
    const leadBootJson = (await leadBootAfterDeny.json()) as { workItems: Array<{ id: string }> };
    assert.equal(
      leadBootJson.workItems.some((w) => w.id === prodWorkItem.id),
      false,
      'Explicit Resource DENY must override DEPT_LEAD department access'
    );

    // Verify Live Access Simulator explains the ACL deny
    const simDenyRes = await fetch(`${baseUrl}/api/rbac/simulate-access`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        userId: 'usr-lin',
        targetType: 'workitem',
        mode: 'read',
        workItemId: prodWorkItem.id,
      }),
    });
    assert.equal(simDenyRes.status, 200);
    const simDenyJson = (await simDenyRes.json()) as { result: { allowed: boolean; reasons: string[] } };
    assert.equal(simDenyJson.result.allowed, false);
    assert.ok(simDenyJson.result.reasons.some((r) => r.includes('黑名单')));

    // Test Knowledge Document Resource ACL DENY + Simulator knowledge_doc support
    const docsRes = await fetch(`${baseUrl}/api/knowledge/documents`, {
      headers: { Authorization: `Bearer ${execToken}` },
    });
    assert.equal(docsRes.status, 200);
    const docsJson = (await docsRes.json()) as { documents: Array<{ id: string; title: string }> };
    if (docsJson.documents.length > 0) {
      const targetDoc = docsJson.documents[0];
      const docDenyRes = await fetch(`${baseUrl}/api/rbac/resource-acls`, {
        method: 'POST',
        headers: authHeaders(execToken),
        body: JSON.stringify({
          resourceType: 'knowledge_doc',
          resourceId: targetDoc.id,
          subjectType: 'user',
          subjectId: memberUser.id,
          effect: 'deny',
          accessLevel: 'read',
          reason: '涉密文档黑名单隔离',
        }),
      });
      assert.equal(docDenyRes.status, 201);
      const docDenyId = ((await docDenyRes.json()) as { rule: { id: string } }).rule.id;

      const memberDocsRes = await fetch(`${baseUrl}/api/knowledge/documents`, {
        headers: { Authorization: `Bearer ${memberToken}` },
      });
      const memberDocsJson = (await memberDocsRes.json()) as { documents: Array<{ id: string }> };
      assert.equal(memberDocsJson.documents.some((d) => d.id === targetDoc.id), false);

      const simDocRes = await fetch(`${baseUrl}/api/rbac/simulate-access`, {
        method: 'POST',
        headers: authHeaders(execToken),
        body: JSON.stringify({
          userId: memberUser.id,
          targetType: 'knowledge_doc',
          mode: 'read',
          knowledgeDocId: targetDoc.id,
        }),
      });
      assert.equal(simDocRes.status, 200);
      const simDocJson = (await simDocRes.json()) as { result: { allowed: boolean } };
      assert.equal(simDocJson.result.allowed, false);

      await fetch(`${baseUrl}/api/rbac/resource-acls/${docDenyId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${execToken}` },
      });
    }

    // Remove the explicit deny ACL on prodWorkItem, then test Structured ABAC DENY policy
    await fetch(`${baseUrl}/api/rbac/resource-acls/${denyAclId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${execToken}` },
    });

    const abacRes = await fetch(`${baseUrl}/api/rbac/abac-policies`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        name: '禁止部门负责人编辑产研核心任务（ABAC 策略测试）',
        description: '测试 ABAC 结构化策略拦截',
        resourceType: 'workitem',
        effect: 'deny',
        priority: 10,
        conditions: {
          userRoleCodes: ['DEPT_LEAD'],
          resourceDepartmentIds: ['dept-prod'],
          accessModes: ['write'],
        },
      }),
    });
    assert.equal(abacRes.status, 201);
    const abacPolicyId = ((await abacRes.json()) as { policy: { id: string } }).policy.id;

    // Now usr-lin (DEPT_LEAD) is blocked from editing dept-prod workitems by ABAC deny!
    const leadWriteBlocked = await fetch(`${baseUrl}/api/workitems/${prodWorkItem.id}`, {
      method: 'PATCH',
      headers: authHeaders(prodLeadToken),
      body: JSON.stringify({ status: prodWorkItem.status }),
    });
    assert.equal(leadWriteBlocked.status, 403);

    // Disable ABAC policy -> access restored immediately
    const disableAbacRes = await fetch(`${baseUrl}/api/rbac/abac-policies/${abacPolicyId}`, {
      method: 'PATCH',
      headers: authHeaders(execToken),
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(disableAbacRes.status, 200);

    const leadWriteRestored = await fetch(`${baseUrl}/api/workitems/${prodWorkItem.id}`, {
      method: 'PATCH',
      headers: authHeaders(prodLeadToken),
      body: JSON.stringify({ status: prodWorkItem.status }),
    });
    assert.equal(leadWriteRestored.status, 200);

    // =========================================================================
    // 3. DUAL-CONTROL PERMISSION CHANGE APPROVALS & QUARTERLY RECERTIFICATION
    // =========================================================================
    // Create a second admin with role:manage to act as the Four-Eyes reviewer
    const secAdminRes = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        name: '王安全官',
        initialPassword: 'SecAdminPass123!',
        email: 'wang.sec@haflow.cn',
        title: '首席信息安全官',
        departmentId: 'dept-prod',
        roleId: 'role-exec',
      }),
    });
    assert.equal(secAdminRes.status, 201);
    const secAdminToken = await login(baseUrl, 'wang.sec@haflow.cn', 'SecAdminPass123!');

    // Enable strict dual-control for high-risk permission changes
    const enableDualRes = await fetch(`${baseUrl}/api/rbac/governance-settings`, {
      method: 'PATCH',
      headers: authHeaders(execToken),
      body: JSON.stringify({ requireDualApprovalForHighRisk: true }),
    });
    assert.equal(enableDualRes.status, 200);

    // Direct high-risk role assignment (granting EXECUTIVE to memberUser) must now return 409 APPROVAL_REQUIRED
    const blockedDirectGrant = await fetch(`${baseUrl}/api/users/${memberUser.id}/roles`, {
      method: 'PATCH',
      headers: authHeaders(execToken),
      body: JSON.stringify({ roleIds: ['role-ic', 'role-exec'] }),
    });
    assert.equal(blockedDirectGrant.status, 409);
    const blockedJson = (await blockedDirectGrant.json()) as { code: string };
    assert.equal(blockedJson.code, 'APPROVAL_REQUIRED');

    // Submit a Dual-Control Permission Change Request (requester = usr-shen)
    const pcrRes = await fetch(`${baseUrl}/api/rbac/change-requests`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        requestType: 'assign_user_roles',
        reason: '年度大促期间临时授予成员系统应急管理员角色',
        payload: {
          userId: memberUser.id,
          roleGrants: [
            { roleId: 'role-ic', expiresAt: null },
            { roleId: 'role-exec', expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString() },
          ],
        },
      }),
    });
    assert.equal(pcrRes.status, 201);
    const pcrId = ((await pcrRes.json()) as { request: { id: string; riskLevel: string } }).request.id;

    // Four-Eyes Invariant: Requester (usr-shen) CANNOT approve their own request -> 403!
    const selfApproveRes = await fetch(`${baseUrl}/api/rbac/change-requests/${pcrId}/review`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({ decision: 'approved', comment: '尝试自批' }),
    });
    assert.equal(selfApproveRes.status, 403);

    // Second admin (wang.sec) approves -> atomically executes role grant!
    const peerApproveRes = await fetch(`${baseUrl}/api/rbac/change-requests/${pcrId}/review`, {
      method: 'POST',
      headers: authHeaders(secAdminToken),
      body: JSON.stringify({ decision: 'approved', comment: '已核实业务工单与限时 7 天，批准生效' }),
    });
    assert.equal(peerApproveRes.status, 200);
    const peerApproveJson = (await peerApproveRes.json()) as { request: { status: string; executedAt: string | null } };
    assert.equal(peerApproveJson.request.status, 'approved');
    assert.ok(peerApproveJson.request.executedAt);

    // Verify memberUser now effectively has role:manage via the approved temporary EXECUTIVE grant
    const memReportRes = await fetch(`${baseUrl}/api/rbac/effective-access/${memberUser.id}`, {
      headers: { Authorization: `Bearer ${execToken}` },
    });
    const memReportJson = (await memReportRes.json()) as { report: { permissions: string[] } };
    assert.ok(memReportJson.report.permissions.includes('role:manage'));

    // Launch a Quarterly Access Recertification Campaign
    const campaignRes = await fetch(`${baseUrl}/api/rbac/access-reviews`, {
      method: 'POST',
      headers: authHeaders(execToken),
      body: JSON.stringify({
        title: '2026-Q4 高危权限与白名单合规复核',
        quarter: '2026-Q4',
        scopeType: 'all_privileged',
      }),
    });
    assert.equal(campaignRes.status, 201);
    const campaignData = (await campaignRes.json()) as {
      campaign: { id: string; totalItems: number; status: string };
      items: Array<{ id: string; userId: string; itemType: string; targetRefId: string; riskFlags: string[] }>;
    };
    assert.ok(campaignData.items.length >= 2);

    // Verify snapshot includes both memberUser's temporary EXECUTIVE grant AND resource ACL allowlist
    const memExecItem = campaignData.items.find(
      (i) => i.userId === memberUser.id && i.itemType === 'role_grant' && i.targetRefId === 'role-exec'
    );
    const memAclItem = campaignData.items.find(
      (i) => i.userId === memberUser.id && i.itemType === 'resource_acl' && i.targetRefId === allowAclId
    );
    assert.ok(memExecItem, 'Recertification must snapshot memberUser temporary EXECUTIVE role grant');
    assert.ok(memExecItem.riskFlags.includes('高危管理权'));
    assert.ok(memAclItem, 'Recertification must snapshot memberUser resource allowlist');

    // One-click REVOKE memberUser's temporary EXECUTIVE grant + resource ACL allowlist
    const revokeRoleItemRes = await fetch(
      `${baseUrl}/api/rbac/access-reviews/${campaignData.campaign.id}/items/${memExecItem.id}/decide`,
      {
        method: 'POST',
        headers: authHeaders(secAdminToken),
        body: JSON.stringify({ decision: 'revoked', comment: '大促已结束，立即回收临时高管权限' }),
      }
    );
    assert.equal(revokeRoleItemRes.status, 200);
    const revokeRoleItemJson = (await revokeRoleItemRes.json()) as { item: { revokedExecuted: boolean } };
    assert.equal(revokeRoleItemJson.item.revokedExecuted, true);

    const revokeAclItemRes = await fetch(
      `${baseUrl}/api/rbac/access-reviews/${campaignData.campaign.id}/items/${memAclItem.id}/decide`,
      {
        method: 'POST',
        headers: authHeaders(secAdminToken),
        body: JSON.stringify({ decision: 'revoked', comment: '清理过期跨部门白名单' }),
      }
    );
    assert.equal(revokeAclItemRes.status, 200);

    // Verify real revocations took effect immediately!
    const memReportAfterRevoke = await fetch(`${baseUrl}/api/rbac/effective-access/${memberUser.id}`, {
      headers: { Authorization: `Bearer ${execToken}` },
    });
    const memAfterJson = (await memReportAfterRevoke.json()) as { report: { permissions: string[] } };
    assert.equal(memAfterJson.report.permissions.includes('role:manage'), false, 'Revoked EXECUTIVE grant must disappear immediately');

    const memPatchAfterAclRevoke = await fetch(`${baseUrl}/api/workitems/${prodWorkItem.id}`, {
      method: 'PATCH',
      headers: authHeaders(memberToken),
      body: JSON.stringify({ status: prodWorkItem.status }),
    });
    assert.equal(memPatchAfterAclRevoke.status, 403, 'Revoked Resource ACL must immediately re-block cross-dept write');

    // Retain all remaining items -> campaign must auto-complete
    const remainingItems = campaignData.items.filter((i) => i.id !== memExecItem.id && i.id !== memAclItem.id);
    let lastCampaignStatus = 'in_progress';
    for (const item of remainingItems) {
      const r = await fetch(
        `${baseUrl}/api/rbac/access-reviews/${campaignData.campaign.id}/items/${item.id}/decide`,
        {
          method: 'POST',
          headers: authHeaders(secAdminToken),
          body: JSON.stringify({ decision: 'retained', comment: '核查确认保留' }),
        }
      );
      assert.equal(r.status, 200);
      const j = (await r.json()) as { campaign: { status: string } };
      lastCampaignStatus = j.campaign.status;
    }
    assert.equal(lastCampaignStatus, 'completed', 'Campaign must auto-complete once all items are decided');
  } finally {
    await close();
  }
});

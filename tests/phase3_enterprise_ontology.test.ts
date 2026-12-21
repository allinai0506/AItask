import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import { buildCapabilityContextFromAuth } from '../server/agents/capabilityContracts';
import type { AuthContext } from '../server/security/auditAndRbac';

function makeTempDbPath(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  return path.join(dir, 'haflow.sqlite');
}

function loginTestUser(appCtx: ReturnType<typeof createHAFlowApp>, userId: string): AuthContext {
  const user = appCtx.db.getUsers().find((u) => u.id === userId);
  assert.ok(user, `Expected seeded user ${userId}`);
  const s = appCtx.security.createSessionForUser(user, { authMethod: 'test_session' });
  assert.equal(s.ok, true, `Expected active session for ${userId}`);
  return { user: s.user, role: s.role, roles: s.roles, permissions: s.permissions, token: s.token };
}

test('Phase 3: migration 036 seeds 7 core enterprise objects & 9 relations with BFS traversal', () => {
  const appCtx = createHAFlowApp({ dbPath: makeTempDbPath('haflow-p3-ontology') });
  try {
    const execAuth = loginTestUser(appCtx, 'usr-shen');
    const snapshot = appCtx.enterpriseOntology.getGraphSnapshot(execAuth);
    assert.equal(snapshot.stats.builtinObjectCount, 7);
    assert.equal(snapshot.stats.relationCount, 9);

    const keys = snapshot.objects.map((o) => o.objectKey);
    for (const k of ['contract', 'purchase_order', 'supplier', 'invoice', 'payment', 'project', 'approval_request']) {
      assert.ok(keys.includes(k), `Expected core object ${k}`);
    }

    const trav = appCtx.enterpriseOntology.traverseObject(execAuth, { objectKey: 'contract', maxDepth: 2 });
    const reachable = trav.reachableObjects.map((o) => o.objectKey);
    assert.ok(reachable.includes('supplier'));
    assert.ok(reachable.includes('invoice'));
    assert.ok(reachable.includes('payment'));
    assert.ok(reachable.includes('approval_request'), 'Depth-2 traversal from contract should reach approval_request via payment');

    const promptCtx = appCtx.enterpriseOntology.buildPromptContext(execAuth, ['contract', 'payment']);
    assert.ok(promptCtx.includes('contract【合同】'));
    assert.ok(promptCtx.includes('payment【付款申请】'));
    assert.ok(promptCtx.includes('contract_has_payment') || promptCtx.includes('触发付款申请'));
  } finally {
    appCtx.db.close();
  }
});

test('Phase 3: custom object/relation CRUD, RBAC 403, builtin protection, and confidentiality isolation', () => {
  const appCtx = createHAFlowApp({ dbPath: makeTempDbPath('haflow-p3-rbac') });
  try {
    const execAuth = loginTestUser(appCtx, 'usr-shen');
    const memberUser = appCtx.db.getUsers().find((u) => {
      const r = appCtx.db.getRoles().find((role) => role.id === u.roleId);
      return r?.code === 'MEMBER' && u.active;
    });
    assert.ok(memberUser, 'Expected seeded MEMBER user');
    const memberAuth = loginTestUser(appCtx, memberUser.id);

    // 1. MEMBER cannot mutate ontology schema (403)
    assert.throws(
      () => appCtx.enterpriseOntology.upsertObjectType(memberAuth, { objectKey: 'secret_deal', displayName: '秘密交易' }),
      /权限不足/
    );

    // 2. Builtin core objects cannot be deleted
    assert.throws(
      () => appCtx.enterpriseOntology.deleteObjectType(execAuth, 'contract'),
      /系统内置/
    );

    // 3. EXECUTIVE creates a top_secret object + relation + concrete instance links
    const customObj = appCtx.enterpriseOntology.upsertObjectType(execAuth, {
      objectKey: 'equity_agreement',
      displayName: '股权合作协议',
      category: '战略与法务',
      confidentialityLevel: 'top_secret',
      attributes: [
        { key: 'agreementNo', label: '协议编号', dataType: 'string', required: true },
        { key: 'valuationWan', label: '估值金额', dataType: 'currency', unit: '万元' },
      ],
      lifecycleStates: ['起草中', '董事会审议', '生效中'],
      sourceBindings: [{ systemKey: 'weaver_e9', sourceType: 'weaver_e9_form', refKey: 'wf_equity_e9' }],
    });
    assert.equal(customObj.confidentialityLevel, 'top_secret');

    appCtx.enterpriseOntology.upsertRelation(execAuth, {
      relationKey: 'contract_linked_equity',
      displayName: '关联股权协议',
      fromObjectKey: 'contract',
      toObjectKey: 'equity_agreement',
      cardinality: '1:N',
    });

    appCtx.enterpriseOntology.upsertObjectLink(execAuth, {
      relationKey: 'contract_has_invoice',
      fromObjectKey: 'contract',
      fromEntityId: 'HT-2026-018',
      toObjectKey: 'invoice',
      toEntityId: 'FP-2026-099',
      confidentialityLevel: 'public',
    });
    appCtx.enterpriseOntology.upsertObjectLink(execAuth, {
      relationKey: 'contract_linked_equity',
      fromObjectKey: 'contract',
      fromEntityId: 'HT-2026-018',
      toObjectKey: 'equity_agreement',
      toEntityId: 'EQ-2026-001',
      confidentialityLevel: 'top_secret',
    });

    // 4. Confidentiality isolation: MEMBER (public) MUST NOT see top_secret object, relation, or link
    const memberSnap = appCtx.enterpriseOntology.getGraphSnapshot(memberAuth);
    assert.ok(!memberSnap.objects.some((o) => o.objectKey === 'equity_agreement'));
    assert.ok(!memberSnap.relations.some((r) => r.relationKey === 'contract_linked_equity'));
    const memberTrav = appCtx.enterpriseOntology.traverseObject(memberAuth, {
      objectKey: 'contract',
      entityId: 'HT-2026-018',
      maxDepth: 1,
    });
    assert.equal(memberTrav.instanceLinks.length, 1);
    assert.equal(memberTrav.instanceLinks[0].toEntityId, 'FP-2026-099');

    // EXECUTIVE sees both public & top_secret links
    const execTrav = appCtx.enterpriseOntology.traverseObject(execAuth, {
      objectKey: 'contract',
      entityId: 'HT-2026-018',
      maxDepth: 1,
    });
    assert.equal(execTrav.instanceLinks.length, 2);

    // Deleting custom object cascades cleanly
    const del = appCtx.enterpriseOntology.deleteObjectType(execAuth, 'equity_agreement');
    assert.equal(del.deleted, true);
    assert.equal(appCtx.enterpriseOntology.getObjectType('equity_agreement', execAuth), null);
  } finally {
    appCtx.db.close();
  }
});

test('Phase 3: haflow.ontology.inspect MCP tool works across McpBridgeService and UnifiedCapabilityBus', async () => {
  const appCtx = createHAFlowApp({ dbPath: makeTempDbPath('haflow-p3-mcp') });
  try {
    const execAuth = loginTestUser(appCtx, 'usr-shen');

    // Direct MCP invoke
    const mcpRes = await appCtx.mcpBridge.invokeTool(
      'haflow.ontology.inspect',
      { objectKey: 'payment', maxDepth: 1 },
      execAuth
    );
    assert.equal(mcpRes.executed, true);
    const trav = mcpRes.data as { reachableObjects: Array<{ objectKey: string }> };
    assert.ok(trav.reachableObjects.some((o) => o.objectKey === 'contract'));
    assert.ok(trav.reachableObjects.some((o) => o.objectKey === 'invoice'));

    // Via UnifiedCapabilityBus (same tool visible & executable for GoalAgent / DAG)
    const busCtx = buildCapabilityContextFromAuth(execAuth, appCtx.security, { callerChannel: 'goal_agent' });
    const busCatalog = appCtx.capabilityBus.listCapabilities(busCtx);
    assert.ok(busCatalog.some((c) => c.name === 'haflow.ontology.inspect'));

    const busRes = await appCtx.capabilityBus.invoke('haflow.ontology.inspect', {}, busCtx);
    assert.equal(busRes.status, 'succeeded');
    const stats = (busRes.data as { stats: { objectCount: number; relationCount: number } }).stats;
    assert.equal(stats.objectCount, 7);
    assert.equal(stats.relationCount, 9);
  } finally {
    appCtx.db.close();
  }
});

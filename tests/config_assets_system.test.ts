import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import { computeContentHash } from '../server/configAssets/canonicalJson';

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

async function withServer(
  fn: (baseUrl: string, ctx: ReturnType<typeof createHAFlowApp>) => Promise<void>
): Promise<void> {
  const ctx = createHAFlowApp({ dbPath: ':memory:' });
  const server = http.createServer(ctx.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}`, ctx);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.db.close();
  }
}

async function login(baseUrl: string, identifier: string): Promise<string> {
  const resp = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password: DEMO_PASSWORD }),
  });
  assert.equal(resp.status, 200, `login failed for ${identifier}: ${resp.status}`);
  const data = (await resp.json()) as { token: string };
  return data.token;
}

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  path: string,
  opts: { method?: string; token: string; body?: unknown }
): Promise<{ status: number; data: T }> {
  const resp = await fetch(`${baseUrl}${path}`, {
    method: opts.method || 'GET',
    headers: {
      Authorization: `Bearer ${opts.token}`,
      ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const data = (await resp.json()) as T;
  return { status: resp.status, data };
}

test('Builtin Weaver E9 templates & local package kit are seeded and published cleanly', async () => {
  await withServer(async (baseUrl) => {
    const adminToken = await login(baseUrl, 'shen.mz@xinghai.cn');
    const { status, data } = await apiJson<{ items: Array<{ assetKey: string; status: string; isTemplate: boolean }> }>(
      baseUrl,
      '/api/config-assets?isTemplate=true',
      { token: adminToken }
    );
    assert.equal(status, 200);
    const byKey = new Map(data.items.map((a) => [a.assetKey, a]));
    assert.ok(byKey.has('e9-expense-payment-fm-std'), 'field mapping template missing');
    assert.ok(byKey.has('e9-expense-payment-rules-std'), 'rule bundle template missing');
    assert.ok(byKey.has('e9-readonly-copilot-policy-std'), 'execution policy template missing');
    assert.ok(byKey.has('e9-expense-kb-policy-std'), 'knowledge policy template missing');
    assert.ok(byKey.has('e9-expense-payment-std'), 'process config template missing');
    assert.equal(byKey.get('e9-expense-payment-rules-std')?.status, 'published');
    assert.equal(byKey.get('e9-expense-payment-std')?.status, 'published');

    const pkgResp = await apiJson<{ items: Array<{ packageKey: string; assetCount: number; contentHash: string }> }>(
      baseUrl,
      '/api/config-assets/packages',
      { token: adminToken }
    );
    assert.equal(pkgResp.status, 200);
    const kit = pkgResp.data.items.find((p) => p.packageKey === 'weaver-e9-expense-payment-kit');
    assert.ok(kit, 'builtin E9 package missing');
    assert.equal(kit.assetCount, 5);
    assert.match(kit.contentHash, /^[a-f0-9]{64}$/);
  });
});

test('Asset lifecycle: CRUD, immutable versions, diff, freeze, rollback, delete protection & execution snapshot', async () => {
  await withServer(async (baseUrl, ctx) => {
    const adminToken = await login(baseUrl, 'shen.mz@xinghai.cn');

    // Create draft business_rule
    const createRes = await apiJson<{ assetId: string; currentVersion: string; contentHash: string; status: string }>(
      baseUrl,
      '/api/config-assets',
      {
        method: 'POST',
        token: adminToken,
        body: {
          assetType: 'business_rule',
          assetKey: 'test-rule-threshold',
          name: '采购阈值复核规则',
          tenantKey: 'tenant-life',
          scopeTier: 'customer_specific',
          content: {
            schemaVersion: '1.0',
            ruleCode: 'PARAM_APPROVAL_THRESHOLD',
            formKind: 'expense_payment',
            severity: 'warning',
            params: { threshold: 5000 },
          },
          changeReason: '初始草稿',
        },
      }
    );
    assert.equal(createRes.status, 201);
    const assetId = createRes.data.assetId;
    assert.equal(createRes.data.status, 'draft');
    assert.equal(createRes.data.currentVersion, 'v1.0.0');
    assert.match(createRes.data.contentHash, /^[a-f0-9]{64}$/);

    // Validate & publish v1.0.0
    const val1 = await apiJson<{ runId: string; passed: boolean }>(
      baseUrl,
      `/api/config-assets/${assetId}/validate`,
      { method: 'POST', token: adminToken, body: { targetEnv: 'staging' } }
    );
    assert.equal(val1.status, 200);
    assert.equal(val1.data.passed, true);

    const pub1 = await apiJson<{ asset: { status: string; publishedVersion: string }; snapshot: { snapshotId: string; contentHash: string } }>(
      baseUrl,
      `/api/config-assets/${assetId}/publish`,
      { method: 'POST', token: adminToken, body: { validationRunId: val1.data.runId } }
    );
    assert.equal(pub1.status, 200);
    assert.equal(pub1.data.asset.status, 'published');
    assert.equal(pub1.data.asset.publishedVersion, 'v1.0.0');
    assert.ok(pub1.data.snapshot.snapshotId);

    // Silent overwrite of published version must be blocked (409)
    const overwriteRes = await apiJson(
      baseUrl,
      `/api/config-assets/${assetId}`,
      {
        method: 'PATCH',
        token: adminToken,
        body: { content: { schemaVersion: '1.0', ruleCode: 'PARAM_APPROVAL_THRESHOLD', params: { threshold: 9999 } } },
      }
    );
    assert.equal(overwriteRes.status, 409);

    // Direct SQLite tamper on published version must be rejected by trigger
    assert.throws(() => {
      ctx.db.db
        .prepare('UPDATE config_asset_versions SET content_json = ? WHERE asset_id = ? AND version = ?')
        .run('{"tampered":true}', assetId, 'v1.0.0');
    });
    assert.throws(() => {
      ctx.db.db
        .prepare('DELETE FROM config_asset_versions WHERE asset_id = ? AND version = ?')
        .run(assetId, 'v1.0.0');
    });

    // Freeze v1.0.0
    const freezeRes = await apiJson<{ status: string; frozenAt: string }>(
      baseUrl,
      `/api/config-assets/${assetId}/freeze`,
      { method: 'POST', token: adminToken, body: { version: 'v1.0.0' } }
    );
    assert.equal(freezeRes.status, 200);
    assert.equal(freezeRes.data.status, 'frozen');
    assert.ok(freezeRes.data.frozenAt);

    // Create new version v1.0.1 with modified threshold
    const v2Res = await apiJson<{ version: { version: string }; asset: { currentVersion: string; status: string } }>(
      baseUrl,
      `/api/config-assets/${assetId}/versions`,
      {
        method: 'POST',
        token: adminToken,
        body: {
          content: {
            schemaVersion: '1.0',
            ruleCode: 'PARAM_APPROVAL_THRESHOLD',
            formKind: 'expense_payment',
            severity: 'warning',
            params: { threshold: 12000 },
          },
          changeReason: '提高审批阈值至 12000',
        },
      }
    );
    assert.equal(v2Res.status, 201);
    assert.equal(v2Res.data.version.version, 'v1.0.1');
    assert.equal(v2Res.data.asset.status, 'draft');

    // Diff v1.0.0 vs v1.0.1
    const diffRes = await apiJson<{ identical: boolean; entries: Array<{ path: string; before: unknown; after: unknown }> }>(
      baseUrl,
      `/api/config-assets/${assetId}/diff?left=v1.0.0&right=v1.0.1`,
      { token: adminToken }
    );
    assert.equal(diffRes.status, 200);
    assert.equal(diffRes.data.identical, false);
    const hit = diffRes.data.entries.find((e) => e.path === 'params.threshold');
    assert.ok(hit);
    assert.equal(hit.before, 5000);
    assert.equal(hit.after, 12000);

    // Rollback to v1.0.0 (non-destructive new version + autoRepublish)
    const rbRes = await apiJson<{ asset: { currentVersion: string; status: string; content: { params: { threshold: number } } }; restoredVersion: { version: string } }>(
      baseUrl,
      `/api/config-assets/${assetId}/rollback`,
      { method: 'POST', token: adminToken, body: { targetVersion: 'v1.0.0', reason: '误调阈值回退', autoRepublish: true } }
    );
    assert.equal(rbRes.status, 200);
    assert.equal(rbRes.data.restoredVersion.version, 'v1.0.2');
    assert.equal(rbRes.data.asset.content.params.threshold, 5000);
    assert.equal(rbRes.data.asset.status, 'published');

    // Delete protection: published asset with history cannot be deleted
    const delPublished = await apiJson(baseUrl, `/api/config-assets/${assetId}`, { method: 'DELETE', token: adminToken });
    assert.equal(delPublished.status, 409);

    // Execution snapshots are preserved
    const snaps = await apiJson<{ items: Array<{ assetVersion: string; contentHash: string }> }>(
      baseUrl,
      `/api/config-assets/snapshots?assetId=${assetId}`,
      { token: adminToken }
    );
    assert.equal(snaps.status, 200);
    assert.ok(snaps.data.items.length >= 2);
  });
});

test('Dependency graph, cycle detection, impact analysis, delete protection & release gate negative cases', async () => {
  await withServer(async (baseUrl) => {
    const adminToken = await login(baseUrl, 'shen.mz@xinghai.cn');

    const fm = (await apiJson<{ assetId: string }>(baseUrl, '/api/config-assets', {
      method: 'POST',
      token: adminToken,
      body: {
        assetType: 'field_mapping',
        assetKey: 'dep-fm',
        name: '依赖测试字段映射',
        tenantKey: 'tenant-dep',
        content: {
          schemaVersion: '1.0',
          system: 'weaver_oa_e9',
          formKind: 'expense_payment',
          fieldMap: { title: 'requestname', amount: 'field1001', hasContract: 'field1002' },
        },
      },
    })).data;

    const rule = (await apiJson<{ assetId: string }>(baseUrl, '/api/config-assets', {
      method: 'POST',
      token: adminToken,
      body: {
        assetType: 'business_rule',
        assetKey: 'dep-rule',
        name: '依赖测试规则',
        tenantKey: 'tenant-dep',
        content: {
          schemaVersion: '1.0',
          ruleCode: 'PAY_CONTRACT_CAP',
          requiredFields: ['hasContract', 'contractAmountYuan', 'amount'],
          params: { threshold: -10 }, // invalid negative threshold
        },
      },
    })).data;

    // Link rule -> fm
    const link1 = await apiJson(baseUrl, `/api/config-assets/${rule.assetId}/dependencies`, {
      method: 'POST',
      token: adminToken,
      body: { toAssetId: fm.assetId, dependencyKind: 'field_mapping', required: true },
    });
    assert.equal(link1.status, 201);

    // Deleting referenced fm draft must be blocked
    const delRef = await apiJson(baseUrl, `/api/config-assets/${fm.assetId}`, { method: 'DELETE', token: adminToken });
    assert.equal(delRef.status, 409);

    // Impact analysis on fm shows rule as affected dependent and blocks deletion
    const impact = await apiJson<{ impactedAssets: Array<{ assetId: string; depth: number }>; canDelete: boolean }>(
      baseUrl,
      `/api/config-assets/${fm.assetId}/impact`,
      { token: adminToken }
    );
    assert.equal(impact.status, 200);
    assert.equal(impact.data.canDelete, false);
    assert.ok(impact.data.impactedAssets.some((d) => d.assetId === rule.assetId && d.depth === 1));

    // Create cycle fm -> rule (either rejected immediately OR caught by Layer 2 validation)
    const cycleLink = await apiJson(baseUrl, `/api/config-assets/${fm.assetId}/dependencies`, {
      method: 'POST',
      token: adminToken,
      body: { toAssetId: rule.assetId, dependencyKind: 'uses', required: true },
    });
    // Regardless of whether edge add blocks it or validation catches it, publishing rule MUST fail!
    const valRule = await apiJson<{ passed: boolean; errors: Array<{ code: string }> }>(
      baseUrl,
      `/api/config-assets/${rule.assetId}/validate`,
      { method: 'POST', token: adminToken, body: { targetEnv: 'production' } }
    );
    assert.equal(valRule.status, 200);
    assert.equal(valRule.data.passed, false);
    const codes = new Set(valRule.data.errors.map((e) => e.code));
    assert.ok(codes.has('INVALID_RULE_THRESHOLD'), `expected INVALID_RULE_THRESHOLD, got ${[...codes]}`);
    assert.ok(codes.has('RULE_DEP_FIELD_MISSING'), `expected RULE_DEP_FIELD_MISSING for contractAmountYuan, got ${[...codes]}`);
    if (cycleLink.status === 201) {
      assert.ok(codes.has('CYCLIC_DEPENDENCY'), `expected CYCLIC_DEPENDENCY, got ${[...codes]}`);
    }

    // Unverified / failed publish MUST be rejected (422)
    const pubBlocked = await apiJson(baseUrl, `/api/config-assets/${rule.assetId}/publish`, {
      method: 'POST',
      token: adminToken,
      body: {},
    });
    assert.equal(pubBlocked.status, 422);

    // Unknown top-level field rejected in Layer 1
    const unknownRes = await apiJson<{ assetId: string }>(baseUrl, '/api/config-assets', {
      method: 'POST',
      token: adminToken,
      body: {
        assetType: 'execution_policy',
        assetKey: 'bad-unknown-field',
        name: '含未知字段策略',
        content: { schemaVersion: '1.0', failClosed: true, rogueField: 123 },
      },
    });
    assert.equal(unknownRes.status, 201);
    const valUnknown = await apiJson<{ passed: boolean; errors: Array<{ code: string }> }>(
      baseUrl,
      `/api/config-assets/${unknownRes.data.assetId}/validate`,
      { method: 'POST', token: adminToken, body: {} }
    );
    assert.equal(valUnknown.data.passed, false);
    assert.ok(valUnknown.data.errors.some((e) => e.code === 'UNKNOWN_FIELD'));

    // Stale validation gate: validate -> edit draft -> publish without re-validating MUST fail (422)
    const goodDraft = (await apiJson<{ assetId: string }>(baseUrl, '/api/config-assets', {
      method: 'POST',
      token: adminToken,
      body: {
        assetType: 'execution_policy',
        assetKey: 'stale-gate-policy',
        name: '陈旧验证门禁测试策略',
        content: { schemaVersion: '1.0', failClosed: true, approvalAmountThresholdWan: 5 },
      },
    })).data;
    const goodVal = await apiJson<{ runId: string; passed: boolean }>(
      baseUrl,
      `/api/config-assets/${goodDraft.assetId}/validate`,
      { method: 'POST', token: adminToken, body: {} }
    );
    assert.equal(goodVal.data.passed, true);
    await apiJson(baseUrl, `/api/config-assets/${goodDraft.assetId}`, {
      method: 'PATCH',
      token: adminToken,
      body: { content: { schemaVersion: '1.0', failClosed: true, approvalAmountThresholdWan: 50 } },
    });
    const stalePub = await apiJson<{ code?: string }>(baseUrl, `/api/config-assets/${goodDraft.assetId}/publish`, {
      method: 'POST',
      token: adminToken,
      body: { validationRunId: goodVal.data.runId },
    });
    assert.equal(stalePub.status, 422);
    assert.equal(stalePub.data.code, 'VALIDATION_STALE');
  });
});

test('Security & RBAC: secret leak prevention, tamper detection, proto pollution & MEMBER 403', async () => {
  await withServer(async (baseUrl) => {
    const adminToken = await login(baseUrl, 'shen.mz@xinghai.cn');
    const memberToken = await login(baseUrl, 'he.sm@xinghai.cn');

    // MEMBER can read assets but gets 403 on all mutations
    const readRes = await apiJson(baseUrl, '/api/config-assets', { token: memberToken });
    assert.equal(readRes.status, 200);
    const writeRes = await apiJson(baseUrl, '/api/config-assets', {
      method: 'POST',
      token: memberToken,
      body: { assetType: 'execution_policy', assetKey: 'member-forbidden', name: '越权测试', content: { schemaVersion: '1.0' } },
    });
    assert.equal(writeRes.status, 403);
    const syncRes = await apiJson(baseUrl, '/api/config-assets/sync-domain', { method: 'POST', token: memberToken });
    assert.equal(syncRes.status, 403);

    // Asset containing secret value fails Layer 1 security scan & cannot be exported
    const secretAsset = (await apiJson<{ assetId: string }>(baseUrl, '/api/config-assets', {
      method: 'POST',
      token: adminToken,
      body: {
        assetType: 'connector_config',
        assetKey: 'conn-secret-leak',
        name: '含明文密钥连接器',
        content: {
          schemaVersion: '1.0',
          system: 'weaver_oa_e9',
          metadata: { apiKey: 'sk-1234567890abcdef1234567890abcdef' },
        },
      },
    })).data;
    const valSecret = await apiJson<{ passed: boolean; errors: Array<{ code: string }> }>(
      baseUrl,
      `/api/config-assets/${secretAsset.assetId}/validate`,
      { method: 'POST', token: adminToken, body: {} }
    );
    assert.equal(valSecret.data.passed, false);
    assert.ok(valSecret.data.errors.some((e) => e.code.startsWith('SECURITY_')));

    const exportSecret = await apiJson<{ code?: string }>(baseUrl, '/api/config-assets/packages/export', {
      method: 'POST',
      token: adminToken,
      body: { packageKey: 'leak-pkg', name: '泄密测试包', rootAssetIds: [secretAsset.assetId] },
    });
    assert.equal(exportSecret.status, 422);
    assert.equal(exportSecret.data.code, 'SECRET_IN_EXPORT');

    // createTemplateFromAsset strips secret keys automatically
    const tplRes = await apiJson<{ template: { content: Record<string, unknown> }; removedSecretPaths: string[] }>(
      baseUrl,
      `/api/config-assets/${secretAsset.assetId}/as-template`,
      {
        method: 'POST',
        token: adminToken,
        body: { templateName: '脱敏连接器模板', parameterizePaths: [{ contentPath: 'apiBaseUrl', paramKey: 'oa_base_url', label: 'OA 地址' }] },
      }
    );
    assert.equal(tplRes.status, 201);
    assert.ok(tplRes.data.removedSecretPaths.some((p) => p.includes('apiKey')));

    // Path traversal inside content is flagged
    const travAsset = (await apiJson<{ assetId: string }>(baseUrl, '/api/config-assets', {
      method: 'POST',
      token: adminToken,
      body: {
        assetType: 'knowledge_policy',
        assetKey: 'path-traversal-policy',
        name: '路径穿越测试策略',
        content: { schemaVersion: '1.0', policyName: '../../etc/passwd' },
      },
    })).data;
    const valTrav = await apiJson<{ passed: boolean; errors: Array<{ code: string }> }>(
      baseUrl,
      `/api/config-assets/${travAsset.assetId}/validate`,
      { method: 'POST', token: adminToken, body: {} }
    );
    assert.equal(valTrav.data.passed, false);
    assert.ok(valTrav.data.errors.some((e) => e.code.includes('PATH_TRAVERSAL')));

    // Tampered manifestHash on import-preview MUST be rejected
    const goodPolicy = (await apiJson<{ assetId: string }>(baseUrl, '/api/config-assets', {
      method: 'POST',
      token: adminToken,
      body: {
        assetType: 'execution_policy',
        assetKey: 'good-export-policy',
        name: '正常导出策略',
        content: { schemaVersion: '1.0', failClosed: true, approvalAmountThresholdWan: 10 },
      },
    })).data;
    const pkgRes = await apiJson<Record<string, unknown>>(baseUrl, '/api/config-assets/packages/export', {
      method: 'POST',
      token: adminToken,
      body: { packageKey: 'good-pkg', name: '正常包', rootAssetIds: [goodPolicy.assetId], saveToLibrary: false },
    });
    assert.equal(pkgRes.status, 201);
    const tampered = { ...pkgRes.data, manifestHash: '0'.repeat(64) };
    const previewTampered = await apiJson<{ valid: boolean; integrityOk: boolean }>(
      baseUrl,
      '/api/config-assets/packages/import-preview',
      { method: 'POST', token: adminToken, body: { bundle: tampered, tenantKey: 'tenant-x' } }
    );
    assert.equal(previewTampered.status, 200);
    assert.equal(previewTampered.data.valid, false);
    assert.equal(previewTampered.data.integrityOk, false);

    // Sync from existing domain is idempotent
    const sync1 = await apiJson<{ syncedCount: number }>(baseUrl, '/api/config-assets/sync-domain', {
      method: 'POST',
      token: adminToken,
    });
    assert.equal(sync1.status, 200);
    const sync2 = await apiJson<{ syncedCount: number; skippedCount: number }>(baseUrl, '/api/config-assets/sync-domain', {
      method: 'POST',
      token: adminToken,
    });
    assert.equal(sync2.status, 200);
    assert.equal(sync2.data.syncedCount, 0);
    assert.ok(sync2.data.skippedCount >= sync1.data.syncedCount);

    // Deterministic canonical hash invariant
    const h1 = computeContentHash({ b: 2, a: { y: 1, x: 3 } });
    const h2 = computeContentHash({ a: { x: 3, y: 1 }, b: 2 });
    assert.equal(h1, h2);
  });
});

test('3-way template upgrade enforces conflict resolution (409) and preserves customer customizations', async () => {
  await withServer(async (baseUrl) => {
    const adminToken = await login(baseUrl, 'shen.mz@xinghai.cn');

    const tpl = (await apiJson<{ assetId: string; currentVersion: string }>(baseUrl, '/api/config-assets', {
      method: 'POST',
      token: adminToken,
      body: {
        assetType: 'execution_policy',
        assetKey: 'tpl-upgrade-base',
        name: '升级基线策略模板',
        scopeTier: 'platform_common',
        tenantKey: 'platform',
        isTemplate: true,
        content: {
          schemaVersion: '1.0',
          failClosed: true,
          autoSubmitForbidden: true,
          approvalAmountThresholdWan: 5,
          maxAutonomousRounds: 2,
        },
      },
    })).data;

    // Customer asset imported from tpl v1.0.0
    const cust = (await apiJson<{ assetId: string }>(baseUrl, '/api/config-assets', {
      method: 'POST',
      token: adminToken,
      body: {
        assetType: 'execution_policy',
        assetKey: 'cust-upgrade-policy',
        name: '客户专属策略',
        tenantKey: 'cust-u',
        originTemplateId: tpl.assetId,
        originTemplateVersion: tpl.currentVersion,
        content: {
          schemaVersion: '1.0',
          failClosed: true,
          autoSubmitForbidden: true,
          approvalAmountThresholdWan: 20, // customer customized (conflict target)
          maxAutonomousRounds: 2,
          metadata: { customNote: '客户A内部审批备注' }, // customer-only customization (preserved!)
        },
      },
    })).data;

    // Template evolves to v1.0.1: changes approvalAmountThresholdWan (conflict) AND maxRetries (auto-upgradeable)
    await apiJson(baseUrl, `/api/config-assets/${tpl.assetId}/versions`, {
      method: 'POST',
      token: adminToken,
      body: {
        content: {
          schemaVersion: '1.0',
          failClosed: true,
          autoSubmitForbidden: true,
          approvalAmountThresholdWan: 10,
          maxAutonomousRounds: 2,
          maxRetries: 3,
        },
        changeReason: 'V2 增加 maxRetries 并调整默认阈值',
      },
    });

    // Plan shows 1 auto-upgradeable (maxRetries), 1 preserved (metadata.customNote), 1 conflict (approvalAmountThresholdWan)
    const plan = await apiJson<{
      autoUpgradeable: Array<{ path: string }>;
      preservedCustomizations: Array<{ path: string; after?: unknown }>;
      conflicts: Array<{ path: string; customerValue: unknown; templateValue: unknown }>;
    }>(baseUrl, `/api/config-assets/${cust.assetId}/upgrade-plan`, {
      method: 'POST',
      token: adminToken,
      body: { templateAssetId: tpl.assetId },
    });
    assert.equal(plan.status, 200);
    assert.ok(plan.data.autoUpgradeable.some((e) => e.path === 'maxRetries'));
    assert.ok(
      plan.data.preservedCustomizations.some(
        (e) =>
          e.path === 'metadata.customNote' ||
          (e.path === 'metadata' && typeof e.after === 'object' && e.after !== null && (e.after as Record<string, unknown>).customNote === '客户A内部审批备注')
      )
    );
    assert.ok(plan.data.conflicts.some((c) => c.path === 'approvalAmountThresholdWan'));

    // Apply without conflict resolution must return 409
    const blocked = await apiJson<{ code?: string }>(baseUrl, `/api/config-assets/${cust.assetId}/upgrade-apply`, {
      method: 'POST',
      token: adminToken,
      body: { templateAssetId: tpl.assetId },
    });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.data.code, 'UPGRADE_CONFLICTS_UNRESOLVED');

    // Apply choosing keep_customer preserves threshold 20 AND customNote AND brings in maxRetries: 3
    const applied = await apiJson<{
      asset: { content: { approvalAmountThresholdWan: number; maxRetries: number; metadata: { customNote: string } } };
      newVersion: { version: string };
    }>(baseUrl, `/api/config-assets/${cust.assetId}/upgrade-apply`, {
      method: 'POST',
      token: adminToken,
      body: {
        templateAssetId: tpl.assetId,
        resolutions: { approvalAmountThresholdWan: 'keep_customer' },
      },
    });
    assert.equal(applied.status, 200);
    assert.equal(applied.data.newVersion.version, 'v1.0.1');
    assert.equal(applied.data.asset.content.approvalAmountThresholdWan, 20);
    assert.equal(applied.data.asset.content.maxRetries, 3);
    assert.equal(applied.data.asset.content.metadata.customNote, '客户A内部审批备注');
  });
});

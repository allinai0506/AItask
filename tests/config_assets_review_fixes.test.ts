import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import { computeContentHash, scanConfigSecurityIssues, stripSecretsForTemplate } from '../server/configAssets/canonicalJson';
import type { ConfigPackageBundle } from '../src/types/domain';

const ACTOR = { id: 'usr-shen', name: '沈明哲' };

function withTempSqlite(fn: (ctx: ReturnType<typeof createHAFlowApp>, dbFile: string) => void | Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-cfg-review-'));
  const dbFile = path.join(dir, 'test.sqlite');
  const ctx = createHAFlowApp({ dbPath: dbFile });
  const cleanup = () => {
    try { ctx.db.close(); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  };
  try {
    const res = fn(ctx, dbFile);
    if (res && typeof (res as Promise<void>).then === 'function') {
      return (res as Promise<void>).finally(cleanup);
    }
    cleanup();
  } catch (err) {
    cleanup();
    throw err;
  }
}

test('Review Fix #1: publishAsset() is fully atomic in SQLite (fault injection on execution snapshot rolls back all status changes)', () => {
  withTempSqlite((ctx) => {
    const svc = ctx.configAssets;
    const db = ctx.db.db;

    const asset = svc.createAsset(
      {
        assetType: 'execution_policy',
        assetKey: 'atomic-publish-policy',
        name: '原子发布测试策略',
        tenantKey: 'tenant-atomic',
        content: { schemaVersion: '1.0', failClosed: true, approvalAmountThresholdWan: 5 },
      },
      ACTOR
    );
    const val1 = svc.validateAsset(asset.assetId, { actor: ACTOR });
    assert.equal(val1.passed, true);
    const pub1 = svc.publishAsset(asset.assetId, { validationRunId: val1.runId }, ACTOR);
    assert.equal(pub1.asset.publishedVersion, 'v1.0.0');

    const v2 = svc.createNewVersion(
      asset.assetId,
      {
        content: { schemaVersion: '1.0', failClosed: true, approvalAmountThresholdWan: 15 },
        changeReason: '调整阈值准备发布 v1.0.1',
      },
      ACTOR
    );
    const val2 = svc.validateAsset(asset.assetId, { actor: ACTOR });
    assert.equal(val2.passed, true);

    const snapCountBefore = svc.listExecutionSnapshots(asset.assetId).length;

    // Inject real SQLite failure during final step (execution snapshot insert)
    db.exec(`
      CREATE TRIGGER trg_fault_exec_snapshot
      BEFORE INSERT ON config_execution_snapshots
      WHEN NEW.execution_ref = 'publish:v1.0.1'
      BEGIN
        SELECT RAISE(ABORT, 'INJECTED_SNAPSHOT_FAIL');
      END;
    `);

    assert.throws(
      () => svc.publishAsset(asset.assetId, { validationRunId: val2.runId }, ACTOR),
      /INJECTED_SNAPSHOT_FAIL/
    );

    // Everything MUST have rolled back atomically!
    const afterFailAsset = svc.getAssetById(asset.assetId)!;
    const versions = svc.listVersions(asset.assetId);
    const ver1 = versions.find((v) => v.version === 'v1.0.0')!;
    const ver2 = versions.find((v) => v.version === 'v1.0.1')!;
    assert.equal(afterFailAsset.publishedVersion, 'v1.0.0');
    assert.equal(ver1.status, 'published', 'prior published version must NOT become superseded on rollback');
    assert.equal(ver2.status, 'validated', 'failed publish version must stay validated');
    assert.equal(svc.listExecutionSnapshots(asset.assetId).length, snapCountBefore);

    // Remove injected fault -> publish now succeeds cleanly
    db.exec('DROP TRIGGER trg_fault_exec_snapshot;');
    const pub2 = svc.publishAsset(asset.assetId, { validationRunId: val2.runId }, ACTOR);
    assert.equal(pub2.asset.publishedVersion, 'v1.0.1');
    assert.equal(svc.listVersions(asset.assetId).find((v) => v.version === 'v1.0.0')!.status, 'superseded');
    assert.equal(svc.listVersions(asset.assetId).find((v) => v.version === 'v1.0.1')!.status, 'published');
    assert.equal(v2.version.version, 'v1.0.1');
  });
});

test('Review Fix #2: captureExecutionSnapshot() pulls root & deps strictly from single immutable version rows (never mixes publishedVersion with currentVersion hash)', () => {
  withTempSqlite((ctx) => {
    const svc = ctx.configAssets;

    const depB = svc.createAsset(
      {
        assetType: 'field_mapping',
        assetKey: 'snap-dep-b',
        name: '字段映射 B',
        tenantKey: 'tenant-snap',
        parameters: [{ key: 'amt_field', label: '金额字段', type: 'field', required: true }],
        parameterBindings: { amt_field: 'field1001' },
        content: {
          schemaVersion: '1.0',
          system: 'weaver_oa_e9',
          formKind: 'expense_payment',
          fieldMap: { title: 'requestname', amount: '{{amt_field}}' },
        },
      },
      ACTOR
    );
    const valB1 = svc.validateAsset(depB.assetId, { actor: ACTOR });
    assert.equal(valB1.passed, true);
    const pubB1 = svc.publishAsset(depB.assetId, { validationRunId: valB1.runId }, ACTOR);
    const hashB1 = pubB1.version.contentHash;

    const rootA = svc.createAsset(
      {
        assetType: 'process_config',
        assetKey: 'snap-root-a',
        name: '流程配置 A',
        tenantKey: 'tenant-snap',
        parameters: [{ key: 'threshold', label: '阈值', type: 'number', required: true }],
        parameterBindings: { threshold: 5000 },
        content: {
          schemaVersion: '1.0',
          system: 'weaver_oa_e9',
          formKind: 'expense_payment',
          thresholds: { approvalThresholdYuan: '{{threshold}}' },
          enabledRules: ['PAY_CONTRACT_CAP'],
        },
      },
      ACTOR
    );
    svc.addDependency({ fromAssetId: rootA.assetId, toAssetId: depB.assetId, dependencyKind: 'field_mapping', required: true });
    const valA1 = svc.validateAsset(rootA.assetId, { actor: ACTOR });
    assert.equal(valA1.passed, true);
    const pubA1 = svc.publishAsset(rootA.assetId, { validationRunId: valA1.runId }, ACTOR);
    const hashA1 = pubA1.version.contentHash;

    // Now advance BOTH B and A to NEW draft versions (publishedVersion stays v1.0.0, currentVersion becomes v1.0.1!)
    const vB2 = svc.createNewVersion(
      depB.assetId,
      {
        parameterBindings: { amt_field: 'field9999' },
        changeReason: 'B 草稿变更金额字段',
      },
      ACTOR
    );
    assert.notEqual(vB2.version.contentHash, hashB1);

    const vA2 = svc.createNewVersion(
      rootA.assetId,
      {
        parameterBindings: { threshold: 88888 },
        changeReason: 'A 草稿变更阈值',
      },
      ACTOR
    );
    assert.notEqual(vA2.version.contentHash, hashA1);

    // Capture snapshot for A@v1.0.0 -> MUST match A@v1.0.0 AND B@v1.0.0 hashes & bindings verbatim!
    const snapA1 = svc.captureExecutionSnapshot(rootA.assetId, { version: 'v1.0.0', executionRef: 'trace-a1', actorName: ACTOR.name });
    assert.equal(snapA1.assetVersion, 'v1.0.0');
    assert.equal(snapA1.contentHash, hashA1);
    assert.equal(snapA1.parameterBindings.threshold, 5000);
    const depSnapB = snapA1.resolvedDependencies.find((d) => d.assetId === depB.assetId)!;
    assert.ok(depSnapB);
    assert.equal(depSnapB.version, 'v1.0.0');
    assert.equal(depSnapB.contentHash, hashB1);
    assert.notEqual(depSnapB.contentHash, vB2.version.contentHash);

    // Capture snapshot for A@v1.0.1 -> B still resolves to publishedVersion v1.0.0 with v1.0.0's exact hash (never v1.0.1's hash!)
    const snapA2 = svc.captureExecutionSnapshot(rootA.assetId, { version: 'v1.0.1', executionRef: 'trace-a2', actorName: ACTOR.name });
    assert.equal(snapA2.assetVersion, 'v1.0.1');
    assert.equal(snapA2.contentHash, vA2.version.contentHash);
    assert.equal(snapA2.parameterBindings.threshold, 88888);
    const depSnapBOnA2 = snapA2.resolvedDependencies.find((d) => d.assetId === depB.assetId)!;
    assert.equal(depSnapBOnA2.version, 'v1.0.0');
    assert.equal(depSnapBOnA2.contentHash, hashB1);

    // Nonexistent version MUST fail-closed (no silent fallback to config_assets.content)
    assert.throws(
      () => svc.captureExecutionSnapshot(rootA.assetId, { version: 'v9.9.9', executionRef: 'missing' }),
      (err: Error & { code?: string }) => err.code === 'VERSION_SNAPSHOT_MISSING'
    );
  });
});

test('Review Fix #3: applyPackageImport() is atomic across assets, new versions, and dependencies (real SQLite fault injection)', () => {
  withTempSqlite((ctx) => {
    const svc = ctx.configAssets;
    const db = ctx.db.db;

    // Build reusable 3-asset bundle
    const fm = svc.createAsset(
      {
        assetType: 'field_mapping',
        assetKey: 'fault-fm',
        name: '导入回滚测试字段映射',
        scopeTier: 'industry_template',
        tenantKey: 'platform',
        isTemplate: true,
        content: { schemaVersion: '1.0', system: 'weaver_oa_e9', formKind: 'expense_payment', fieldMap: { title: 'requestname', amount: 'field1001' } },
      },
      ACTOR
    );
    const rule = svc.createAsset(
      {
        assetType: 'rule_bundle',
        assetKey: 'fault-rule',
        name: '导入回滚测试规则包',
        scopeTier: 'industry_template',
        tenantKey: 'platform',
        isTemplate: true,
        content: { schemaVersion: '1.0', formKind: 'expense_payment', rules: [{ ruleCode: 'PAY_CONTRACT_CAP' }] },
      },
      ACTOR
    );
    const proc = svc.createAsset(
      {
        assetType: 'process_config',
        assetKey: 'fault-proc',
        name: '导入回滚测试流程',
        scopeTier: 'industry_template',
        tenantKey: 'platform',
        isTemplate: true,
        content: { schemaVersion: '1.0', system: 'weaver_oa_e9', formKind: 'expense_payment', enabledRules: ['PAY_CONTRACT_CAP'] },
      },
      ACTOR
    );
    svc.addDependency({ fromAssetId: rule.assetId, toAssetId: fm.assetId, dependencyKind: 'field_mapping', required: true });
    svc.addDependency({ fromAssetId: proc.assetId, toAssetId: rule.assetId, dependencyKind: 'rule_source', required: true });

    const bundle = svc.exportPackage(
      {
        packageKey: 'fault-import-kit',
        name: '原子导入测试包',
        version: 'v1.0.0',
        scopeTier: 'industry_template',
        rootAssetIds: [proc.assetId],
        mode: 'with_dependencies',
        saveToLibrary: false,
      },
      ACTOR
    );
    assert.equal(bundle.assets.length, 3);

    // Fault A: fail on inserting 2nd asset ('fault-rule')
    db.exec(`
      CREATE TRIGGER trg_fault_second_asset
      BEFORE INSERT ON config_assets
      WHEN NEW.tenant_key = 't-fault-a' AND NEW.asset_key = 'fault-rule'
      BEGIN
        SELECT RAISE(ABORT, 'INJECTED_ASSET2_FAIL');
      END;
    `);
    assert.throws(
      () => svc.applyPackageImport(bundle, { tenantKey: 't-fault-a', actor: ACTOR }),
      /INJECTED_ASSET2_FAIL/
    );
    assert.equal(svc.listAssets({ tenantKey: 't-fault-a' }).length, 0, 'partial asset from fault-a must roll back');
    db.exec('DROP TRIGGER trg_fault_second_asset;');

    // Fault B: fail on restoring dependencies after all 3 assets were inserted
    db.exec(`
      CREATE TRIGGER trg_fault_dep_restore
      BEFORE INSERT ON config_asset_dependencies
      BEGIN
        SELECT RAISE(ABORT, 'INJECTED_DEP_FAIL');
      END;
    `);
    assert.throws(
      () => svc.applyPackageImport(bundle, { tenantKey: 't-fault-b', actor: ACTOR }),
      /INJECTED_DEP_FAIL/
    );
    assert.equal(svc.listAssets({ tenantKey: 't-fault-b' }).length, 0, 'all 3 assets must roll back when dependency insert fails');

    // Fault C: conflictStrategy='new_version' on existing tenant asset rolls back new version when dep fails
    db.exec('DROP TRIGGER trg_fault_dep_restore;');
    svc.applyPackageImport(bundle, { tenantKey: 't-fault-c', actor: ACTOR });
    const beforeProc = svc.getAssetByKey('t-fault-c', 'process_config', 'fault-proc')!;
    assert.equal(beforeProc.currentVersion, 'v1.0.0');

    db.exec(`
      CREATE TRIGGER trg_fault_dep_restore_c
      BEFORE INSERT ON config_asset_dependencies
      BEGIN
        SELECT RAISE(ABORT, 'INJECTED_DEP_FAIL_C');
      END;
    `);
    assert.throws(
      () => svc.applyPackageImport(bundle, { tenantKey: 't-fault-c', conflictStrategy: 'new_version', actor: ACTOR }),
      /INJECTED_DEP_FAIL_C/
    );
    const afterProc = svc.getAssetByKey('t-fault-c', 'process_config', 'fault-proc')!;
    assert.equal(afterProc.currentVersion, 'v1.0.0', 'existing asset must NOT advance to v1.0.1 on rolled-back import');
    assert.equal(svc.listVersions(afterProc.assetId).length, 1);
    db.exec('DROP TRIGGER trg_fault_dep_restore_c;');

    // Fault D: bundle with dangling required dependency rolls back all created assets
    const danglingBundle: ConfigPackageBundle = {
      ...bundle,
      dependencies: [
        ...bundle.dependencies,
        {
          fromAssetKey: 'fault-proc',
          fromAssetType: 'process_config',
          toAssetKey: 'nonexistent-target',
          toAssetType: 'execution_policy',
          dependencyKind: 'policy_guard',
          required: true,
          minVersion: '',
          notes: '',
        },
      ],
    };
    danglingBundle.manifestHash = computeContentHash({
      format: danglingBundle.format,
      schemaVersion: danglingBundle.schemaVersion,
      packageKey: danglingBundle.packageKey,
      version: danglingBundle.version,
      rootAssetRefs: danglingBundle.rootAssetRefs,
      assets: danglingBundle.assets,
      dependencies: danglingBundle.dependencies,
      externalParametersRequired: danglingBundle.externalParametersRequired,
    });
    assert.throws(
      () => svc.applyPackageImport(danglingBundle, { tenantKey: 't-fault-d', actor: ACTOR }),
      (err: Error & { code?: string }) => err.code === 'IMPORT_DEPENDENCY_MISSING'
    );
    assert.equal(svc.listAssets({ tenantKey: 't-fault-d' }).length, 0);
  });
});

test('Review Fix #4: createAsset() atomically rolls back config_assets when initial version insert fails', () => {
  withTempSqlite((ctx) => {
    const svc = ctx.configAssets;
    const db = ctx.db.db;

    db.exec(`
      CREATE TRIGGER trg_fault_init_version
      BEFORE INSERT ON config_asset_versions
      WHEN NEW.version = 'v1.0.0-fault'
      BEGIN
        SELECT RAISE(ABORT, 'INJECTED_INIT_VERSION_FAIL');
      END;
    `);

    assert.throws(
      () =>
        svc.createAsset(
          {
            assetType: 'execution_policy',
            assetKey: 'orphan-check-policy',
            name: '孤儿资产回滚测试',
            tenantKey: 'tenant-orphan',
            version: 'v1.0.0-fault',
            content: { schemaVersion: '1.0', failClosed: true },
          },
          ACTOR
        ),
      /INJECTED_INIT_VERSION_FAIL/
    );

    const orphan = svc.getAssetByKey('tenant-orphan', 'execution_policy', 'orphan-check-policy');
    assert.equal(orphan, null, 'config_assets row must NOT persist when initial version insert fails');
    const orphanCount = (db.prepare('SELECT COUNT(*) AS cnt FROM config_assets WHERE tenant_key = ?').get('tenant-orphan') as { cnt: number }).cnt;
    assert.equal(orphanCount, 0);
  });
});

test('Review Fix #5: validation binds full transitive dependency graph hash and invalidates upstream on any dep change/add/remove/publish', () => {
  withTempSqlite((ctx) => {
    const svc = ctx.configAssets;

    const leafC = svc.createAsset(
      {
        assetType: 'field_mapping',
        assetKey: 'chain-c',
        name: '底层字段映射 C',
        tenantKey: 'tenant-chain',
        content: {
          schemaVersion: '1.0',
          system: 'weaver_oa_e9',
          formKind: 'expense_payment',
          fieldMap: { title: 'requestname', amount: 'field1001', hasContract: 'field1002', contractAmountYuan: 'field1003' },
        },
      },
      ACTOR
    );
    const midB = svc.createAsset(
      {
        assetType: 'rule_bundle',
        assetKey: 'chain-b',
        name: '中间规则包 B',
        tenantKey: 'tenant-chain',
        content: {
          schemaVersion: '1.0',
          formKind: 'expense_payment',
          rules: [{ ruleCode: 'PAY_CONTRACT_CAP', requiredFields: ['hasContract', 'contractAmountYuan', 'amount'] }],
        },
      },
      ACTOR
    );
    const topA = svc.createAsset(
      {
        assetType: 'process_config',
        assetKey: 'chain-a',
        name: '顶层流程 A',
        tenantKey: 'tenant-chain',
        content: { schemaVersion: '1.0', system: 'weaver_oa_e9', formKind: 'expense_payment', enabledRules: ['PAY_CONTRACT_CAP'] },
      },
      ACTOR
    );

    svc.addDependency({ fromAssetId: midB.assetId, toAssetId: leafC.assetId, dependencyKind: 'field_mapping', required: true });
    svc.addDependency({ fromAssetId: topA.assetId, toAssetId: midB.assetId, dependencyKind: 'rule_source', required: true });
    svc.addDependency({ fromAssetId: topA.assetId, toAssetId: leafC.assetId, dependencyKind: 'field_mapping', required: true });

    const valA1 = svc.validateAsset(topA.assetId, { actor: ACTOR });
    assert.equal(valA1.passed, true);
    assert.match(valA1.dependencyGraphHash || '', /^[a-f0-9]{64}$/);
    assert.equal(svc.getAssetById(topA.assetId)!.status, 'validated');

    // Modify transitive dependency C -> MUST immediately invalidate A's validated status AND block publish with VALIDATION_DEP_STALE!
    svc.updateAssetDraft(
      leafC.assetId,
      {
        content: {
          schemaVersion: '1.0',
          system: 'weaver_oa_e9',
          formKind: 'expense_payment',
          fieldMap: { title: 'requestname', amount: 'field2001', hasContract: 'field2002', contractAmountYuan: 'field2003' },
        },
      },
      ACTOR
    );
    assert.equal(svc.getAssetById(topA.assetId)!.status, 'draft', 'transitive upstream A must revert to draft when C changes');
    const verA = svc.listVersions(topA.assetId)[0];
    assert.equal(verA.validationRunId, null);
    assert.throws(
      () => svc.publishAsset(topA.assetId, { validationRunId: valA1.runId }, ACTOR),
      (err: Error & { code?: string }) => err.code === 'VALIDATION_DEP_STALE'
    );

    // Re-validate A -> remove transitive edge B -> C -> MUST invalidate A and block publish!
    const valA2 = svc.validateAsset(topA.assetId, { actor: ACTOR });
    assert.equal(valA2.passed, true);
    assert.notEqual(valA2.dependencyGraphHash, valA1.dependencyGraphHash);

    svc.removeDependency(midB.assetId, leafC.assetId, 'field_mapping');
    assert.equal(svc.getAssetById(topA.assetId)!.status, 'draft', 'removing transitive edge must invalidate A');
    assert.throws(
      () => svc.publishAsset(topA.assetId, { validationRunId: valA2.runId }, ACTOR),
      (err: Error & { code?: string }) => err.code === 'VALIDATION_DEP_STALE'
    );

    // Restore edge, validate A & C, publish C -> publishing C changes its published status/graph hash and invalidates A!
    svc.addDependency({ fromAssetId: midB.assetId, toAssetId: leafC.assetId, dependencyKind: 'field_mapping', required: true });
    const valC = svc.validateAsset(leafC.assetId, { actor: ACTOR });
    assert.equal(valC.passed, true);
    const valA3 = svc.validateAsset(topA.assetId, { actor: ACTOR });
    assert.equal(valA3.passed, true);
    svc.publishAsset(leafC.assetId, { validationRunId: valC.runId }, ACTOR);
    assert.equal(svc.getAssetById(topA.assetId)!.status, 'draft', 'publishing leaf C must invalidate upstream A');
    assert.throws(
      () => svc.publishAsset(topA.assetId, { validationRunId: valA3.runId }, ACTOR),
      (err: Error & { code?: string }) => err.code === 'VALIDATION_DEP_STALE'
    );

    // Re-validate A against newly published C -> publish A succeeds cleanly!
    const valA4 = svc.validateAsset(topA.assetId, { actor: ACTOR });
    assert.equal(valA4.passed, true);
    const pubA = svc.publishAsset(topA.assetId, { validationRunId: valA4.runId }, ACTOR);
    assert.equal(pubA.asset.status, 'published');
    assert.ok(pubA.snapshot.resolvedDependencies.some((d) => d.assetId === leafC.assetId && d.version === 'v1.0.0'));
  });
});

test('Review Fix #6: nested credentials, JSON-in-string secrets, customer/org/PII data & depth-bypass are blocked/stripped while safe fieldMap keys survive', () => {
  withTempSqlite((ctx) => {
    const svc = ctx.configAssets;

    const fakeJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IlRlc3QifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const messyCustomerAsset = svc.createAsset(
      {
        assetType: 'field_mapping',
        assetKey: 'pii-and-secrets-fm',
        name: '含敏感信息客户映射',
        description: '联系邮箱 finance@xinghai-customer.cn 用于客户核对',
        scopeTier: 'customer_specific',
        tenantKey: 'customer-dirty',
        content: {
          schemaVersion: '1.0',
          system: 'weaver_oa_e9',
          formKind: 'expense_payment',
          fieldMap: {
            title: 'requestname',
            amount: 'field1001',
            bankAccount: 'field1005', // safe semantic field name!
            phone: '{{contact_phone_field}}', // safe placeholder!
          },
          metadata: {
            customerName: '星海示例科技有限公司',
            orgName: '财务结算中心',
            contactEmail: 'admin@secret-corp.cn',
            mobile: '13812345678',
            unifiedCreditCode: '91310000MA1FL8XQ4W',
            bankAccount: '6222021001123456789',
            internalHost: 'http://192.168.10.22:8080',
            oauth: { clientSecret: 'nested-oauth-secret-value' },
            headers: { 'X-API-Key': 'super-secret-header' },
            embeddedJson: JSON.stringify({ apiKey: 'sk-1234567890abcdef1234567890abcdef', note: 'hidden' }),
            bearerRaw: `Bearer ${fakeJwt}`,
            webhookWithSig: 'https://hooks.example.com/e9?token=abcdef123456',
          },
        },
      },
      ACTOR
    );

    // Raw export as reusable package MUST be blocked with 422 SECRET_IN_EXPORT
    assert.throws(
      () =>
        svc.exportPackage(
          {
            packageKey: 'dirty-raw',
            name: '未脱敏脏包',
            scopeTier: 'industry_template',
            rootAssetIds: [messyCustomerAsset.assetId],
            saveToLibrary: false,
          },
          ACTOR
        ),
      (err: Error & { code?: string }) => err.code === 'SECRET_IN_EXPORT'
    );

    // Customer-data-only asset MUST be blocked from reusable export with CUSTOMER_DATA_IN_EXPORT
    const piiOnly = svc.createAsset(
      {
        assetType: 'execution_policy',
        assetKey: 'pii-only-policy',
        name: '含客户名策略',
        scopeTier: 'industry_template',
        tenantKey: 'platform',
        content: {
          schemaVersion: '1.0',
          failClosed: true,
          metadata: { customerName: '某某真实客户集团', contactEmail: 'boss@realclient.com' },
        },
      },
      ACTOR
    );
    assert.throws(
      () =>
        svc.exportPackage(
          {
            packageKey: 'pii-only-pkg',
            name: '含客户数据复用包',
            scopeTier: 'industry_template',
            rootAssetIds: [piiOnly.assetId],
            saveToLibrary: false,
          },
          ACTOR
        ),
      (err: Error & { code?: string }) => err.code === 'CUSTOMER_DATA_IN_EXPORT'
    );

    // Deeply nested object (>14 levels in export scan, <=16 on save) MUST NOT bypass exportPackage
    let deep: Record<string, unknown> = { secretValue: 'hidden-deep' };
    for (let i = 0; i < 13; i++) deep = { nested: deep };
    const deepAsset = svc.createAsset(
      {
        assetType: 'execution_policy',
        assetKey: 'deep-nested-policy',
        name: '深层嵌套绕过测试',
        scopeTier: 'industry_template',
        tenantKey: 'platform',
        content: { schemaVersion: '1.0', metadata: deep },
      },
      ACTOR
    );
    assert.throws(
      () =>
        svc.exportPackage(
          {
            packageKey: 'deep-pkg',
            name: '深层绕过包',
            scopeTier: 'industry_template',
            rootAssetIds: [deepAsset.assetId],
            saveToLibrary: false,
          },
          ACTOR
        ),
      (err: Error & { code?: string }) => err.code === 'SECRET_IN_EXPORT'
    );

    // Beyond sanitizeJsonInput maxDepth (16) is rejected immediately at creation
    let tooDeep: Record<string, unknown> = { secretValue: 'too-deep' };
    for (let i = 0; i < 17; i++) tooDeep = { nested: tooDeep };
    assert.throws(() =>
      svc.createAsset(
        {
          assetType: 'execution_policy',
          assetKey: 'too-deep-policy',
          name: '超深嵌套拒绝测试',
          content: { schemaVersion: '1.0', metadata: tooDeep },
        },
        ACTOR
      )
    );

    // createTemplateFromAsset strips ALL secrets, embedded JSON secrets, customer/org/PII, and description PII
    // while keeping safe fieldMap entries untouched!
    const tplRes = svc.createTemplateFromAsset(messyCustomerAsset.assetId, {
      templateKey: 'clean-from-dirty',
      templateName: '脱敏后标准映射模板',
      description: messyCustomerAsset.description,
      actor: ACTOR,
    });
    assert.ok(tplRes.removedSecretPaths.some((p) => p.includes('oauth')));
    assert.ok(tplRes.removedSecretPaths.some((p) => p.includes('X-API-Key')));
    assert.ok(tplRes.removedSecretPaths.some((p) => p.includes('embeddedJson')));
    assert.ok(tplRes.removedCustomerDataPaths.some((p) => p.includes('customerName')));
    assert.ok(tplRes.removedCustomerDataPaths.some((p) => p.includes('orgName')));
    assert.ok(tplRes.removedCustomerDataPaths.some((p) => p.includes('contactEmail')));
    assert.ok(tplRes.removedCustomerDataPaths.some((p) => p.includes('mobile')));
    assert.ok(tplRes.removedCustomerDataPaths.some((p) => p.includes('bankAccount')));
    assert.ok(tplRes.removedCustomerDataPaths.some((p) => p.includes('internalHost')));
    assert.ok(tplRes.removedCustomerDataPaths.some((p) => p.includes('description')));

    const cleanedFm = tplRes.template.content.fieldMap as Record<string, string>;
    assert.equal(cleanedFm.bankAccount, 'field1005', 'safe fieldMap semantic mapping must be preserved');
    assert.equal(cleanedFm.phone, '{{contact_phone_field}}', 'safe placeholder in fieldMap must be preserved');

    const serializedTpl = JSON.stringify(tplRes.template);
    for (const leaked of [
      '星海示例科技有限公司',
      '财务结算中心',
      'admin@secret-corp.cn',
      'finance@xinghai-customer.cn',
      '13812345678',
      '91310000MA1FL8XQ4W',
      '6222021001123456789',
      '192.168.10.22',
      'nested-oauth-secret-value',
      'super-secret-header',
      'sk-1234567890abcdef1234567890abcdef',
      fakeJwt,
      'abcdef123456',
    ]) {
      assert.equal(serializedTpl.includes(leaked), false, `template leaked sensitive value: ${leaked}`);
    }

    // Now the sanitized template exports cleanly as an industry_template package!
    const cleanBundle = svc.exportPackage(
      {
        packageKey: 'clean-after-strip',
        name: '脱敏后标准包',
        scopeTier: 'industry_template',
        rootAssetIds: [tplRes.template.assetId],
        saveToLibrary: false,
      },
      ACTOR
    );
    assert.equal(cleanBundle.assets.length, 1);

    // previewPackageImport rejects validly-signed reusable bundle containing customer PII
    const dirtyAssetEntry = {
      ...cleanBundle.assets[0],
      content: { ...cleanBundle.assets[0].content, metadata: { customerName: '非法夹带客户公司' } },
    };
    dirtyAssetEntry.contentHash = computeContentHash({ content: dirtyAssetEntry.content, parameters: dirtyAssetEntry.parameters });
    const signedDirtyBundle: ConfigPackageBundle = { ...cleanBundle, assets: [dirtyAssetEntry] };
    signedDirtyBundle.manifestHash = computeContentHash({
      format: signedDirtyBundle.format,
      schemaVersion: signedDirtyBundle.schemaVersion,
      packageKey: signedDirtyBundle.packageKey,
      version: signedDirtyBundle.version,
      rootAssetRefs: signedDirtyBundle.rootAssetRefs,
      assets: signedDirtyBundle.assets,
      dependencies: signedDirtyBundle.dependencies,
      externalParametersRequired: signedDirtyBundle.externalParametersRequired,
    });
    const previewDirty = svc.previewPackageImport(signedDirtyBundle, { tenantKey: 'customer-z' });
    assert.equal(previewDirty.valid, false);
    assert.ok(previewDirty.securityErrors.some((e) => e.includes('customerName')));

    // Sanity check direct helper scan on secretEnvVar containing a literal secret value
    const directFindings = scanConfigSecurityIssues(
      { secretEnvVar: 'sk-1234567890abcdef1234567890abcdef' },
      { includeCustomerData: true }
    );
    assert.ok(directFindings.some((f) => f.kind === 'secret_value'));
    const directStrip = stripSecretsForTemplate({ metadata: { headers: { Authorization: `Bearer ${fakeJwt}` } } });
    assert.ok(directStrip.removedSecretPaths.some((p) => p.includes('Authorization')));
  });
});

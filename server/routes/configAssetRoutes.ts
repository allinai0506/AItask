import express, { Router } from 'express';
import {
  ConfigAssetScopeTier,
  ConfigAssetStatus,
  ConfigAssetType,
} from '../../src/types/domain';
import { ConfigAssetService } from '../configAssets/configAssetService';
import { SecurityService } from '../security/auditAndRbac';
import { auditHuman, handleRouteError } from './integrationAndAnalyticsRoutes';

function wrapConfigAsset(fn: (req: express.Request, res: express.Response) => unknown): express.RequestHandler {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err && typeof err === 'object' && 'statusCode' in err && typeof (err as { statusCode?: unknown }).statusCode === 'number') {
        const e = err as Error & {
          statusCode: number;
          code?: string;
          preview?: unknown;
          finding?: unknown;
          unresolved?: unknown;
          plan?: unknown;
          validationRun?: unknown;
          validatedDependencyGraphHash?: string;
          currentDependencyGraphHash?: string;
        };
        res.status(e.statusCode).json({
          error: e.message || String(err),
          ...(e.code ? { code: e.code } : {}),
          ...(e.preview !== undefined ? { preview: e.preview } : {}),
          ...(e.finding !== undefined ? { finding: e.finding } : {}),
          ...(e.unresolved !== undefined ? { unresolved: e.unresolved } : {}),
          ...(e.plan !== undefined ? { plan: e.plan } : {}),
          ...(e.validationRun !== undefined ? { validationRun: e.validationRun } : {}),
          ...(e.validatedDependencyGraphHash !== undefined ? { validatedDependencyGraphHash: e.validatedDependencyGraphHash } : {}),
          ...(e.currentDependencyGraphHash !== undefined ? { currentDependencyGraphHash: e.currentDependencyGraphHash } : {}),
        });
        return;
      }
      handleRouteError(err, res);
    }
  };
}

export function createConfigAssetRouter(params: {
  security: SecurityService;
  configAssets: ConfigAssetService;
}): Router {
  const { security, configAssets } = params;
  const router = express.Router();
  const auth = security.requireAuth;
  const orgAdmin = security.requirePermission('org:manage');

  const actorOf = (req: express.Request) => ({
    id: req.auth!.user.id,
    name: req.auth!.user.name,
  });

  // ---- List & Read ----

  router.get('/config-assets', auth, wrapConfigAsset((req, res) => {
    const assets = configAssets.listAssets({
      assetType: typeof req.query.assetType === 'string' && req.query.assetType ? (req.query.assetType as ConfigAssetType) : undefined,
      scopeTier: typeof req.query.scopeTier === 'string' && req.query.scopeTier ? (req.query.scopeTier as ConfigAssetScopeTier) : undefined,
      status: typeof req.query.status === 'string' && req.query.status ? (req.query.status as ConfigAssetStatus) : undefined,
      tenantKey: typeof req.query.tenantKey === 'string' && req.query.tenantKey ? req.query.tenantKey : undefined,
      isTemplate: req.query.isTemplate === '1' || req.query.isTemplate === 'true' ? true : req.query.isTemplate === '0' || req.query.isTemplate === 'false' ? false : undefined,
      category: typeof req.query.category === 'string' && req.query.category ? req.query.category : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
    });
    res.json({ items: assets });
  }));

  router.get('/config-assets/packages', auth, wrapConfigAsset((req, res) => {
    res.json({
      items: configAssets.listPackages({
        category: typeof req.query.category === 'string' && req.query.category ? req.query.category : undefined,
        scopeTier: typeof req.query.scopeTier === 'string' && req.query.scopeTier ? (req.query.scopeTier as ConfigAssetScopeTier) : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
      }),
    });
  }));

  router.get('/config-assets/packages/:packageId', auth, wrapConfigAsset((req, res) => {
    const bundle = configAssets.getPackageBundle(req.params.packageId);
    if (!bundle) {
      res.status(404).json({ error: '未找到指定配置包' });
      return;
    }
    res.json(bundle);
  }));

  router.get('/config-assets/snapshots', auth, wrapConfigAsset((req, res) => {
    const assetId = typeof req.query.assetId === 'string' && req.query.assetId ? req.query.assetId : undefined;
    res.json({ items: configAssets.listExecutionSnapshots(assetId) });
  }));

  router.get('/config-assets/compare', auth, wrapConfigAsset((req, res) => {
    const leftId = String(req.query.leftAssetId || '').trim();
    const rightId = String(req.query.rightAssetId || '').trim();
    if (!leftId || !rightId) {
      res.status(400).json({ error: '缺少必填参数 leftAssetId 或 rightAssetId' });
      return;
    }
    res.json(configAssets.compareAssets(leftId, rightId));
  }));

  router.get('/config-assets/:assetId', auth, wrapConfigAsset((req, res) => {
    const asset = configAssets.getAssetById(req.params.assetId);
    if (!asset) {
      res.status(404).json({ error: '未找到指定配置资产' });
      return;
    }
    res.json({
      asset,
      versions: configAssets.listVersions(asset.assetId),
      dependencies: configAssets.getDependencies(asset.assetId),
      dependents: configAssets.getDependents(asset.assetId),
      validationRuns: configAssets.listValidationRuns(asset.assetId),
      impact: configAssets.analyzeImpact(asset.assetId),
    });
  }));

  router.get('/config-assets/:assetId/versions', auth, wrapConfigAsset((req, res) => {
    res.json({ items: configAssets.listVersions(req.params.assetId) });
  }));

  router.get('/config-assets/:assetId/diff', auth, wrapConfigAsset((req, res) => {
    const left = String(req.query.left || '').trim();
    const right = String(req.query.right || '').trim();
    if (!left || !right) {
      res.status(400).json({ error: '缺少 left 或 right 版本参数' });
      return;
    }
    res.json(configAssets.diffVersions(req.params.assetId, left, right));
  }));

  router.get('/config-assets/:assetId/dependencies', auth, wrapConfigAsset((req, res) => {
    res.json({
      dependencies: configAssets.getDependencies(req.params.assetId),
      dependents: configAssets.getDependents(req.params.assetId),
    });
  }));

  router.get('/config-assets/:assetId/impact', auth, wrapConfigAsset((req, res) => {
    res.json(configAssets.analyzeImpact(req.params.assetId));
  }));

  router.get('/config-assets/:assetId/validations', auth, wrapConfigAsset((req, res) => {
    res.json({ items: configAssets.listValidationRuns(req.params.assetId) });
  }));

  // ---- Create / Update / Sync (require org:manage) ----

  router.post('/config-assets/sync-domain', auth, orgAdmin, wrapConfigAsset((req, res) => {
    const result = configAssets.syncFromExistingDomain(actorOf(req));
    auditHuman(
      security,
      req,
      '系统集成',
      'System',
      'config-assets-sync',
      '同步现有系统配置纳入统一资产管理',
      `${req.auth!.user.name} 执行配置资产幂等同步：新增 ${result.syncedCount} 项，跳过已存在 ${result.skippedCount} 项。`
    );
    res.json(result);
  }));

  router.post('/config-assets', auth, orgAdmin, wrapConfigAsset((req, res) => {
    const b = req.body || {};
    const created = configAssets.createAsset(b, actorOf(req));
    auditHuman(
      security,
      req,
      '权限变更',
      'System',
      created.assetId,
      '创建配置资产',
      `${req.auth!.user.name} 创建配置资产「${created.name}」（${created.assetType}/${created.assetKey}，租户：${created.tenantKey}，版本：${created.currentVersion}）。`
    );
    res.status(201).json(created);
  }));

  router.patch('/config-assets/:assetId', auth, orgAdmin, wrapConfigAsset((req, res) => {
    const existing = configAssets.getAssetById(req.params.assetId);
    const body = req.body || {};
    const isE9Asset = Boolean(
      existing &&
      (existing.assetKey.startsWith('e9.process.') ||
        existing.assetKey.startsWith('e9.mapping.') ||
        existing.assetKey.startsWith('e9.rules.'))
    );
    if (isE9Asset) {
      const hasPrecondition =
        typeof body.expectedRevisionSeq === 'number' ||
        (typeof body.expectedContentHash === 'string' && body.expectedContentHash.trim() !== '') ||
        (typeof body.expectedVersion === 'string' && body.expectedVersion.trim() !== '');
      if (!hasPrecondition) {
        res.status(428).json({
          error: '修改泛微 E9 配置资产必须携带版本基线信息（expectedRevisionSeq / expectedContentHash / expectedVersion），已拒绝无条件覆盖。',
          code: 'E9_REVISION_PRECONDITION_REQUIRED',
        });
        return;
      }
    }
    const updated = configAssets.updateAssetDraft(req.params.assetId, body, actorOf(req));
    auditHuman(
      security,
      req,
      '权限变更',
      'System',
      updated.assetId,
      '更新配置资产草稿',
      `${req.auth!.user.name} 更新配置资产「${updated.name}」（版本 ${updated.currentVersion}，序号 ${updated.revisionSeq ?? 1}，摘要 ${updated.contentHash.slice(0, 12)}）。`
    );
    res.json(updated);
  }));

  router.post('/config-assets/:assetId/versions', auth, orgAdmin, wrapConfigAsset((req, res) => {
    const result = configAssets.createNewVersion(req.params.assetId, req.body || {}, actorOf(req));
    auditHuman(
      security,
      req,
      '权限变更',
      'System',
      result.asset.assetId,
      '创建配置资产新版本',
      `${req.auth!.user.name} 为「${result.asset.name}」创建新版本 ${result.version.version}，原因：${result.version.changeReason}`
    );
    res.status(201).json(result);
  }));

  router.post('/config-assets/:assetId/freeze', auth, orgAdmin, wrapConfigAsset((req, res) => {
    const version = String(req.body?.version || '').trim();
    if (!version) { res.status(400).json({ error: '缺少必填参数 version' }); return; }
    const frozen = configAssets.freezeVersion(req.params.assetId, version, actorOf(req));
    auditHuman(
      security,
      req,
      '权限变更',
      'System',
      frozen.assetId,
      '冻结配置资产版本',
      `${req.auth!.user.name} 冻结资产 ${frozen.assetId} 版本 ${frozen.version}（快照 ${frozen.versionId}）。`
    );
    res.json(frozen);
  }));

  router.post('/config-assets/:assetId/rollback', auth, orgAdmin, wrapConfigAsset((req, res) => {
    const targetVersion = String(req.body?.targetVersion || '').trim();
    if (!targetVersion) { res.status(400).json({ error: '缺少必填参数 targetVersion' }); return; }
    const result = configAssets.rollbackToVersion(
      req.params.assetId,
      targetVersion,
      {
        reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
        autoRepublish: Boolean(req.body?.autoRepublish),
      },
      actorOf(req)
    );
    auditHuman(
      security,
      req,
      '权限变更',
      'System',
      result.asset.assetId,
      '回滚配置资产版本',
      `${req.auth!.user.name} 将「${result.asset.name}」回滚至历史版本 ${result.sourceVersion.version}（新版本 ${result.restoredVersion.version}）。`
    );
    res.json(result);
  }));

  router.post('/config-assets/:assetId/deprecate', auth, orgAdmin, wrapConfigAsset((req, res) => {
    const updated = configAssets.deprecateAsset(
      req.params.assetId,
      String(req.body?.reason || ''),
      actorOf(req)
    );
    auditHuman(
      security,
      req,
      '权限变更',
      'System',
      updated.assetId,
      '废弃配置资产',
      `${req.auth!.user.name} 废弃配置资产「${updated.name}」。`
    );
    res.json(updated);
  }));

  router.delete('/config-assets/:assetId', auth, orgAdmin, wrapConfigAsset((req, res) => {
    const result = configAssets.deleteAsset(req.params.assetId);
    auditHuman(
      security,
      req,
      '权限变更',
      'System',
      result.assetId,
      '删除配置资产',
      `${req.auth!.user.name} 删除无引用的草稿配置资产 ${result.assetId}。`
    );
    res.json(result);
  }));

  // ---- Dependency Graph Mutations ----

  router.post('/config-assets/:assetId/dependencies', auth, orgAdmin, wrapConfigAsset((req, res) => {
    const b = req.body || {};
    const edge = configAssets.addDependency({
      fromAssetId: req.params.assetId,
      toAssetId: String(b.toAssetId || ''),
      dependencyKind: b.dependencyKind,
      required: b.required,
      minVersion: b.minVersion,
      notes: b.notes,
    });
    res.status(201).json(edge);
  }));

  router.delete('/config-assets/:assetId/dependencies/:toAssetId', auth, orgAdmin, wrapConfigAsset((req, res) => {
    configAssets.removeDependency(
      req.params.assetId,
      req.params.toAssetId,
      typeof req.query.dependencyKind === 'string' && req.query.dependencyKind
        ? (req.query.dependencyKind as never)
        : undefined
    );
    res.json({ ok: true });
  }));

  // ---- 5-Layer Validation, Release Gate & Execution Snapshot ----

  router.post('/config-assets/:assetId/validate', auth, orgAdmin, wrapConfigAsset((req, res) => {
    const b = req.body || {};
    const run = configAssets.validateAsset(req.params.assetId, {
      actor: actorOf(req),
      targetSystemSchema: b.targetSystemSchema,
      baselineSchema: b.baselineSchema,
      targetSystemVersion: typeof b.targetSystemVersion === 'string' ? b.targetSystemVersion : undefined,
      targetEnv: b.targetEnv === 'staging' ? 'staging' : 'production',
      customTestCases: Array.isArray(b.customTestCases) ? b.customTestCases : undefined,
    });
    auditHuman(
      security,
      req,
      'Agent执行',
      'System',
      run.assetId,
      '执行配置资产五层自动验证',
      `${req.auth!.user.name} 对 ${run.assetId} (${run.assetVersion}) 执行五层校验：${run.passed ? '通过' : `阻断（${run.summary.errorCount} 项错误）`}。`,
      run.passed ? '成功' : '失败'
    );
    res.json(run);
  }));

  router.post('/config-assets/:assetId/publish', auth, orgAdmin, wrapConfigAsset((req, res) => {
    const targetAsset = configAssets.getAssetById(req.params.assetId);
    if (
      targetAsset &&
      (targetAsset.assetKey.startsWith('e9.process.') ||
        targetAsset.assetKey.startsWith('e9.mapping.') ||
        targetAsset.assetKey.startsWith('e9.rules.'))
    ) {
      res.status(422).json({
        error: '泛微 E9 流程配置、字段映射与业务规则禁止绕过发布质量门禁直接发布，请在「泛微 E9 零代码实施工作台」通过必测验收校验后经发布批次原子发布。',
        code: 'E9_PUBLISH_REQUIRES_WORKBENCH_GATE',
      });
      return;
    }
    const result = configAssets.publishAsset(
      req.params.assetId,
      { validationRunId: typeof req.body?.validationRunId === 'string' ? req.body.validationRunId : undefined },
      actorOf(req)
    );
    auditHuman(
      security,
      req,
      '权限变更',
      'System',
      result.asset.assetId,
      '发布配置资产至生产',
      `${req.auth!.user.name} 发布「${result.asset.name}」版本 ${result.version.version}（摘要 ${result.version.contentHash.slice(0, 12)}，运行快照 ${result.snapshot.snapshotId}）。`
    );
    res.json(result);
  }));

  router.post('/config-assets/:assetId/snapshot', auth, orgAdmin, wrapConfigAsset((req, res) => {
    const snap = configAssets.captureExecutionSnapshot(req.params.assetId, {
      version: typeof req.body?.version === 'string' ? req.body.version : undefined,
      executionRef: typeof req.body?.executionRef === 'string' ? req.body.executionRef : undefined,
      actorName: req.auth!.user.name,
    });
    res.status(201).json(snap);
  }));

  // ---- Cross-Customer Packages, Template Abstraction & Upgrade ----

  router.post('/config-assets/packages/export', auth, orgAdmin, wrapConfigAsset((req, res) => {
    const bundle = configAssets.exportPackage(req.body || {}, actorOf(req));
    auditHuman(
      security,
      req,
      '系统集成',
      'System',
      bundle.packageId,
      '导出配置资产包',
      `${req.auth!.user.name} 导出配置包「${bundle.name}」${bundle.version}（包含 ${bundle.assets.length} 项资产，SHA-256: ${bundle.manifestHash.slice(0, 12)}，无凭据）。`
    );
    res.status(201).json(bundle);
  }));

  router.post('/config-assets/packages/import-preview', auth, orgAdmin, wrapConfigAsset((req, res) => {
    const b = req.body || {};
    const preview = configAssets.previewPackageImport(b.bundle, {
      tenantKey: typeof b.tenantKey === 'string' ? b.tenantKey : 'default',
      parameterBindings: b.parameterBindings && typeof b.parameterBindings === 'object' ? b.parameterBindings : {},
    });
    res.json(preview);
  }));

  router.post('/config-assets/packages/import', auth, orgAdmin, wrapConfigAsset((req, res) => {
    const b = req.body || {};
    const result = configAssets.applyPackageImport(b.bundle, {
      tenantKey: typeof b.tenantKey === 'string' ? b.tenantKey : 'default',
      parameterBindings: b.parameterBindings && typeof b.parameterBindings === 'object' ? b.parameterBindings : {},
      conflictStrategy: b.conflictStrategy,
      actor: actorOf(req),
    });
    auditHuman(
      security,
      req,
      '系统集成',
      'System',
      String(b.bundle?.packageId || 'imported-package'),
      '导入跨客户配置包',
      `${req.auth!.user.name} 向租户「${b.tenantKey || 'default'}」导入配置包，新增/更新 ${result.importedAssets.length} 项资产，跳过 ${result.skippedKeys.length} 项。`
    );
    res.status(201).json(result);
  }));

  router.post('/config-assets/:assetId/as-template', auth, orgAdmin, wrapConfigAsset((req, res) => {
    const result = configAssets.createTemplateFromAsset(req.params.assetId, {
      ...(req.body || {}),
      actor: actorOf(req),
    });
    auditHuman(
      security,
      req,
      '系统集成',
      'System',
      result.template.assetId,
      '从客户资产脱敏沉淀模板',
      `${req.auth!.user.name} 基于 ${req.params.assetId} 生成可复用模板「${result.template.name}」（移除敏感字段 ${result.removedSecretPaths.length} 处）。`
    );
    res.status(201).json(result);
  }));

  router.post('/config-assets/:assetId/upgrade-plan', auth, orgAdmin, wrapConfigAsset((req, res) => {
    const templateAssetId = String(req.body?.templateAssetId || '').trim();
    if (!templateAssetId) { res.status(400).json({ error: '缺少必填参数 templateAssetId' }); return; }
    res.json(configAssets.planTemplateUpgrade(req.params.assetId, templateAssetId));
  }));

  router.post('/config-assets/:assetId/upgrade-apply', auth, orgAdmin, wrapConfigAsset((req, res) => {
    const templateAssetId = String(req.body?.templateAssetId || '').trim();
    if (!templateAssetId) { res.status(400).json({ error: '缺少必填参数 templateAssetId' }); return; }
    const result = configAssets.applyTemplateUpgrade(req.params.assetId, templateAssetId, {
      resolutions: req.body?.resolutions,
      changeReason: typeof req.body?.changeReason === 'string' ? req.body.changeReason : undefined,
      actor: actorOf(req),
    });
    auditHuman(
      security,
      req,
      '权限变更',
      'System',
      result.asset.assetId,
      '升级配置资产至新模板版本',
      `${req.auth!.user.name} 将「${result.asset.name}」基于模板 ${templateAssetId} 升级至新版本 ${result.newVersion.version}。`
    );
    res.json(result);
  }));

  return router;
}

import crypto from 'node:crypto';
import {
  ConfigAsset,
  ConfigAssetDependency,
  ConfigAssetScopeTier,
  ConfigAssetStatus,
  ConfigAssetType,
  ConfigAssetVersion,
  ConfigCompatibilitySpec,
  ConfigDependencyKind,
  ConfigDependencySnapshotNode,
  ConfigDiffEntry,
  ConfigDiffResult,
  ConfigExecutionSnapshot,
  ConfigImpactReport,
  ConfigPackageAssetEntry,
  ConfigPackageBundle,
  ConfigPackageDependencyEntry,
  ConfigPackageImportPreview,
  ConfigPackageSummary,
  ConfigParameterSpec,
  ConfigTemplateUpgradePlan,
  ConfigValidationRun,
} from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { AuthContext, SecurityService } from '../security/auditAndRbac';
import {
  bumpMinorVersion,
  bumpPatchVersion,
  canonicalJsonStringify,
  compareSemverLike,
  computeContentHash,
  computeStructuredDiff,
  resolveParameterPlaceholders,
  sanitizeJsonInput,
  scanConfigSecurityIssues,
  stripSecretsForTemplate,
} from './canonicalJson';
import {
  runFiveLayerValidation,
  TargetSystemSchemaSnapshot,
} from './configValidationEngine';

const httpErr = (msg: string, statusCode: number, extra?: Record<string, unknown>) =>
  Object.assign(new Error(msg), { statusCode, ...extra });

const makeId = (prefix: string) => `${prefix}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const VALID_TYPES = new Set<ConfigAssetType>([
  'workflow_template',
  'process_config',
  'field_mapping',
  'business_rule',
  'rule_bundle',
  'skill',
  'knowledge_policy',
  'connector_config',
  'execution_policy',
  'permission_policy',
  'acceptance_rule',
]);

const VALID_SCOPE_TIERS = new Set<ConfigAssetScopeTier>([
  'platform_common',
  'industry_template',
  'customer_specific',
]);

const VALID_DEP_KINDS = new Set<ConfigDependencyKind>([
  'uses',
  'field_mapping',
  'rule_source',
  'knowledge_ref',
  'skill_binding',
  'connector_ref',
  'policy_guard',
  'acceptance_check',
]);

export interface ConfigAssetEnvProvider {
  isLlmConfigured: () => boolean;
  getConnectorHealth?: () => Record<string, { configured: boolean; available: boolean; message?: string }>;
}

export class ConfigAssetService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService,
    private readonly envProvider: ConfigAssetEnvProvider
  ) {}

  // ---- Row Mappers ----

  private mapAssetRow(r: Record<string, unknown>): ConfigAsset {
    return {
      assetId: String(r.asset_id),
      assetType: String(r.asset_type) as ConfigAssetType,
      assetKey: String(r.asset_key),
      name: String(r.name),
      description: String(r.description || ''),
      scopeTier: String(r.scope_tier) as ConfigAssetScopeTier,
      tenantKey: String(r.tenant_key || 'default'),
      owner: String(r.owner || 'system'),
      category: String(r.category || '通用配置'),
      tags: safeJsonParse<string[]>(r.tags_json, []),
      compatibility: safeJsonParse<ConfigCompatibilitySpec>(r.compatibility_json, {}),
      parameters: safeJsonParse<ConfigParameterSpec[]>(r.parameters_json, []),
      parameterBindings: safeJsonParse<Record<string, string | number | boolean>>(r.parameter_bindings_json, {}),
      sourceTable: r.source_table ? String(r.source_table) : null,
      sourceRefId: r.source_ref_id ? String(r.source_ref_id) : null,
      currentVersion: String(r.current_version || 'v1.0.0'),
      publishedVersion: r.published_version ? String(r.published_version) : null,
      content: safeJsonParse<Record<string, unknown>>(r.content_json, {}),
      contentHash: String(r.content_hash),
      status: String(r.status) as ConfigAssetStatus,
      isTemplate: Boolean(Number(r.is_template || 0)),
      originPackageId: r.origin_package_id ? String(r.origin_package_id) : null,
      originTemplateId: r.origin_template_id ? String(r.origin_template_id) : null,
      originTemplateVersion: r.origin_template_version ? String(r.origin_template_version) : null,
      createdBy: String(r.created_by || 'system'),
      updatedBy: String(r.updated_by || 'system'),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      publishedAt: r.published_at ? String(r.published_at) : null,
      revisionSeq: Number(r.revision_seq ?? 1),
    };
  }

  private mapVersionRow(r: Record<string, unknown>): ConfigAssetVersion {
    return {
      versionId: String(r.version_id),
      assetId: String(r.asset_id),
      version: String(r.version),
      content: safeJsonParse<Record<string, unknown>>(r.content_json, {}),
      contentHash: String(r.content_hash),
      parameters: safeJsonParse<ConfigParameterSpec[]>(r.parameters_json, []),
      parameterBindings: safeJsonParse<Record<string, string | number | boolean>>(r.parameter_bindings_json, {}),
      compatibility: safeJsonParse<ConfigCompatibilitySpec>(r.compatibility_json, {}),
      dependenciesSnapshot: safeJsonParse<ConfigAssetDependency[]>(r.dependencies_snapshot_json, []),
      changeReason: String(r.change_reason || ''),
      status: String(r.status) as ConfigAssetVersion['status'],
      validationRunId: r.validation_run_id ? String(r.validation_run_id) : null,
      validationHash: r.validation_hash ? String(r.validation_hash) : null,
      createdBy: String(r.created_by || 'system'),
      createdAt: String(r.created_at),
      publishedBy: r.published_by ? String(r.published_by) : null,
      publishedAt: r.published_at ? String(r.published_at) : null,
      frozenAt: r.frozen_at ? String(r.frozen_at) : null,
    };
  }

  private mapValidationRow(r: Record<string, unknown>): ConfigValidationRun {
    return {
      runId: String(r.run_id),
      assetId: String(r.asset_id),
      assetVersion: String(r.asset_version),
      contentHash: String(r.content_hash),
      dependencyGraphHash: r.dependency_graph_hash ? String(r.dependency_graph_hash) : '',
      dependencyGraphSnapshot: safeJsonParse<ConfigDependencySnapshotNode[]>(r.dependency_graph_json, []),
      targetEnv: (String(r.target_env || 'production') === 'staging' ? 'staging' : 'production'),
      passed: Boolean(Number(r.passed || 0)),
      layers: safeJsonParse(r.layers_json, []),
      summary: safeJsonParse(r.summary_json, {
        totalLayers: 0,
        passedLayers: 0,
        errorCount: 0,
        warningCount: 0,
        testCaseTotal: 0,
        testCasePassed: 0,
        driftCount: 0,
      }),
      errors: safeJsonParse(r.errors_json, []),
      warnings: safeJsonParse(r.warnings_json, []),
      testCaseResults: safeJsonParse(r.test_case_results_json, []),
      actorId: String(r.actor_id || 'system'),
      actorName: String(r.actor_name || 'system'),
      createdAt: String(r.created_at),
    };
  }

  private mapPackageRow(r: Record<string, unknown>): ConfigPackageSummary {
    const manifest = safeJsonParse<ConfigPackageBundle>(r.manifest_json, {} as ConfigPackageBundle);
    return {
      packageId: String(r.package_id),
      packageKey: String(r.package_key),
      name: String(r.name),
      description: String(r.description || ''),
      version: String(r.version),
      category: String(r.category || '通用配置包'),
      tags: safeJsonParse<string[]>(r.tags_json, []),
      scopeTier: String(r.scope_tier) as ConfigAssetScopeTier,
      rootAssetIds: safeJsonParse<string[]>(r.root_asset_ids_json, []),
      assetCount: Array.isArray(manifest.assets) ? manifest.assets.length : 0,
      contentHash: String(r.content_hash),
      status: String(r.status) as ConfigAssetStatus,
      createdBy: String(r.created_by || 'system'),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  private requireOrgManage(auth: AuthContext, actionLabel: string): void {
    if (!auth.permissions.includes('org:manage')) {
      throw httpErr(`权限不足：需要 org:manage 权限才能${actionLabel}`, 403);
    }
  }

  private getAssetOrThrow(assetId: string): ConfigAsset {
    const asset = this.getAssetById(assetId);
    if (!asset) throw httpErr(`未找到配置资产：${assetId}`, 404);
    return asset;
  }

  private computeHashPayload(asset: {
    content: Record<string, unknown>;
    parameters?: ConfigParameterSpec[];
    parameterBindings?: Record<string, unknown>;
  }): string {
    return computeContentHash({
      content: asset.content || {},
      parameters: asset.parameters || [],
      parameterBindings: asset.parameterBindings || {},
    });
  }

  /**
   * Resolves an exact immutable version row from config_asset_versions.
   * Never falls back to config_assets so version/content/hash/bindings stay strictly coupled.
   */
  private resolveImmutableVersionRow(assetId: string, version: string): ConfigAssetVersion {
    const row = this.db.db
      .prepare('SELECT * FROM config_asset_versions WHERE asset_id = ? AND version = ?')
      .get(assetId, version) as Record<string, unknown> | undefined;
    if (!row) {
      throw httpErr(`未找到资产 ${assetId} 对应的不可变版本记录：${version}`, 409, {
        code: 'VERSION_SNAPSHOT_MISSING',
      });
    }
    const ver = this.mapVersionRow(row);
    const recomputed = this.computeHashPayload({
      content: ver.content,
      parameters: ver.parameters,
      parameterBindings: ver.parameterBindings || {},
    });
    if (recomputed !== ver.contentHash) {
      throw httpErr(`资产 ${assetId} 版本 ${ver.version} 内容摘要校验失败（数据可能已被篡改）`, 409, {
        code: 'CONTENT_HASH_MISMATCH',
      });
    }
    return ver;
  }

  /**
   * Computes a deterministic snapshot and SHA-256 hash of the entire reachable dependency graph
   * (direct + transitive, cycle-safe). For every target asset, version/contentHash/status come
   * from a single authoritative config_asset_versions row (publishedVersion when set, else currentVersion).
   */
  private computeDependencyGraphSnapshot(rootAssetId: string): {
    hash: string;
    nodes: ConfigDependencySnapshotNode[];
    edges: Array<{
      fromAssetId: string;
      toAssetId: string;
      dependencyKind: ConfigDependencyKind;
      required: boolean;
      minVersion: string;
      targetVersion: string;
      targetContentHash: string;
      targetStatus: string;
    }>;
    missingAssetIds: string[];
  } {
    const nodes: ConfigDependencySnapshotNode[] = [];
    const edges: Array<{
      fromAssetId: string;
      toAssetId: string;
      dependencyKind: ConfigDependencyKind;
      required: boolean;
      minVersion: string;
      targetVersion: string;
      targetContentHash: string;
      targetStatus: string;
    }> = [];
    const missingAssetIds: string[] = [];
    const visitedAssets = new Set<string>([rootAssetId]);
    const queue: Array<{ assetId: string; depth: number }> = [{ assetId: rootAssetId, depth: 0 }];

    while (queue.length > 0) {
      const curr = queue.shift()!;
      if (curr.depth >= 12) continue;
      const deps = this.getDependencies(curr.assetId);
      for (const dep of deps) {
        const target = this.getAssetById(dep.toAssetId);
        if (!target) {
          missingAssetIds.push(dep.toAssetId);
          edges.push({
            fromAssetId: curr.assetId,
            toAssetId: dep.toAssetId,
            dependencyKind: dep.dependencyKind,
            required: dep.required,
            minVersion: dep.minVersion,
            targetVersion: 'missing',
            targetContentHash: '',
            targetStatus: 'missing',
          });
          continue;
        }
        const selectedVerName = target.publishedVersion || target.currentVersion;
        const selectedVer = this.resolveImmutableVersionRow(target.assetId, selectedVerName);
        edges.push({
          fromAssetId: curr.assetId,
          toAssetId: target.assetId,
          dependencyKind: dep.dependencyKind,
          required: dep.required,
          minVersion: dep.minVersion,
          targetVersion: selectedVer.version,
          targetContentHash: selectedVer.contentHash,
          targetStatus: target.status,
        });
        nodes.push({
          assetId: target.assetId,
          assetType: target.assetType,
          version: selectedVer.version,
          contentHash: selectedVer.contentHash,
          status: target.status,
          depth: curr.depth + 1,
          fromAssetId: curr.assetId,
          dependencyKind: dep.dependencyKind,
          required: dep.required,
          minVersion: dep.minVersion,
        });
        if (!visitedAssets.has(target.assetId)) {
          visitedAssets.add(target.assetId);
          queue.push({ assetId: target.assetId, depth: curr.depth + 1 });
        }
      }
    }

    const sortedEdges = [...edges].sort((a, b) =>
      `${a.fromAssetId}|${a.dependencyKind}|${a.toAssetId}`.localeCompare(`${b.fromAssetId}|${b.dependencyKind}|${b.toAssetId}`)
    );
    const sortedNodes = [...nodes].sort((a, b) =>
      `${a.depth}|${a.fromAssetId}|${a.dependencyKind}|${a.assetId}`.localeCompare(`${b.depth}|${b.fromAssetId}|${b.dependencyKind}|${b.assetId}`)
    );
    const hash = computeContentHash({ edges: sortedEdges, missingAssetIds: [...new Set(missingAssetIds)].sort() });
    return { hash, nodes: sortedNodes, edges: sortedEdges, missingAssetIds };
  }

  /**
   * Invalidates cached `validated` state on an asset and/or all transitive upstream dependents
   * whenever dependencies or referenced assets change.
   */
  private invalidateUpstreamValidations(
    changedAssetId: string,
    ts: string,
    includeSelf = false,
    excludeAssetIds?: ReadonlySet<string>
  ): void {
    const queue: string[] = [changedAssetId];
    const seen = new Set<string>([changedAssetId]);
    const targets: string[] = includeSelf ? [changedAssetId] : [];

    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (const edge of this.getDependents(curr)) {
        if (seen.has(edge.fromAssetId)) continue;
        seen.add(edge.fromAssetId);
        targets.push(edge.fromAssetId);
        queue.push(edge.fromAssetId);
      }
    }

    for (const targetId of targets) {
      if (excludeAssetIds?.has(targetId)) continue;
      this.db.db
        .prepare(`UPDATE config_assets SET status = CASE WHEN status = 'validated' THEN 'draft' ELSE status END, revision_seq = revision_seq + 1, updated_at = ? WHERE asset_id = ?`)
        .run(ts, targetId);
      this.db.db
        .prepare(
          `UPDATE config_asset_versions
           SET status = 'draft', validation_run_id = NULL, validation_hash = NULL
           WHERE asset_id = ? AND status = 'validated'`
        )
        .run(targetId);
    }
  }

  // ---- Query ----

  public listAssets(filters?: {
    assetType?: ConfigAssetType;
    scopeTier?: ConfigAssetScopeTier;
    status?: ConfigAssetStatus;
    tenantKey?: string;
    isTemplate?: boolean;
    category?: string;
    search?: string;
  }): ConfigAsset[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filters?.assetType) { clauses.push('asset_type = ?'); params.push(filters.assetType); }
    if (filters?.scopeTier) { clauses.push('scope_tier = ?'); params.push(filters.scopeTier); }
    if (filters?.status) { clauses.push('status = ?'); params.push(filters.status); }
    if (filters?.tenantKey) { clauses.push('tenant_key = ?'); params.push(filters.tenantKey); }
    if (filters?.isTemplate !== undefined) { clauses.push('is_template = ?'); params.push(filters.isTemplate ? 1 : 0); }
    if (filters?.category) { clauses.push('category = ?'); params.push(filters.category); }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.db
      .prepare(`SELECT * FROM config_assets ${where} ORDER BY updated_at DESC, name ASC`)
      .all(...params) as Record<string, unknown>[];
    let items = rows.map((r) => this.mapAssetRow(r));
    if (filters?.search?.trim()) {
      const q = filters.search.trim().toLowerCase();
      items = items.filter(
        (it) =>
          it.name.toLowerCase().includes(q) ||
          it.assetKey.toLowerCase().includes(q) ||
          it.description.toLowerCase().includes(q) ||
          it.tags.some((t) => t.toLowerCase().includes(q))
      );
    }
    return items;
  }

  public getAssetById(assetId: string): ConfigAsset | null {
    const row = this.db.db
      .prepare('SELECT * FROM config_assets WHERE asset_id = ?')
      .get(assetId) as Record<string, unknown> | undefined;
    return row ? this.mapAssetRow(row) : null;
  }

  public getAssetByKey(tenantKey: string, assetType: ConfigAssetType, assetKey: string): ConfigAsset | null {
    const row = this.db.db
      .prepare('SELECT * FROM config_assets WHERE tenant_key = ? AND asset_type = ? AND asset_key = ?')
      .get(tenantKey, assetType, assetKey) as Record<string, unknown> | undefined;
    return row ? this.mapAssetRow(row) : null;
  }

  // ---- Create / Update / Version Lifecycle ----

  public createAsset(
    input: {
      assetType: ConfigAssetType;
      assetKey: string;
      name: string;
      description?: string;
      scopeTier?: ConfigAssetScopeTier;
      tenantKey?: string;
      owner?: string;
      category?: string;
      tags?: string[];
      compatibility?: ConfigCompatibilitySpec;
      parameters?: ConfigParameterSpec[];
      parameterBindings?: Record<string, string | number | boolean>;
      sourceTable?: string | null;
      sourceRefId?: string | null;
      version?: string;
      content: Record<string, unknown>;
      isTemplate?: boolean;
      originPackageId?: string | null;
      originTemplateId?: string | null;
      originTemplateVersion?: string | null;
      changeReason?: string;
    },
    actor: { id: string; name: string }
  ): ConfigAsset {
    if (!VALID_TYPES.has(input.assetType)) {
      throw httpErr(`非法的配置资产类型：${String(input.assetType)}`, 400);
    }
    const assetKey = String(input.assetKey || '').trim();
    if (!assetKey || !/^[a-zA-Z0-9._:/-]+$/.test(assetKey)) {
      throw httpErr('assetKey 不能为空，且仅允许字母、数字、点、下划线、冒号、斜杠与连字符', 400);
    }
    const name = String(input.name || '').trim();
    if (!name) throw httpErr('资产名称不能为空', 400);

    const scopeTier: ConfigAssetScopeTier = VALID_SCOPE_TIERS.has(input.scopeTier as ConfigAssetScopeTier)
      ? (input.scopeTier as ConfigAssetScopeTier)
      : 'customer_specific';
    const tenantKey = String(input.tenantKey || 'default').trim() || 'default';

    const sanitizedContent = sanitizeJsonInput<Record<string, unknown>>(input.content || {});
    const sanitizedParams = sanitizeJsonInput<ConfigParameterSpec[]>(input.parameters || []);
    const sanitizedBindings = sanitizeJsonInput<Record<string, string | number | boolean>>(input.parameterBindings || {});
    const sanitizedCompat = sanitizeJsonInput<ConfigCompatibilitySpec>(input.compatibility || {});
    const contentHash = this.computeHashPayload({
      content: sanitizedContent,
      parameters: sanitizedParams,
      parameterBindings: sanitizedBindings,
    });

    const assetId = makeId('CFG');
    const version = String(input.version || 'v1.0.0').trim() || 'v1.0.0';
    const ts = nowTimestamp();

    return this.db.runInTransaction(() => {
      if (this.getAssetByKey(tenantKey, input.assetType, assetKey)) {
        throw httpErr(`租户「${tenantKey}」下已存在同类型同标识资产：${input.assetType}/${assetKey}`, 409);
      }

      try {
        this.db.db
          .prepare(
            `INSERT INTO config_assets (
              asset_id, asset_type, asset_key, name, description, scope_tier, tenant_key, owner,
              category, tags_json, compatibility_json, parameters_json, parameter_bindings_json,
              source_table, source_ref_id, current_version, published_version, content_json, content_hash,
              status, is_template, origin_package_id, origin_template_id, origin_template_version,
              created_by, updated_by, created_at, updated_at, published_at, revision_seq
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1)`
          )
          .run(
            assetId,
            input.assetType,
            assetKey,
            name,
            String(input.description || '').trim(),
            scopeTier,
            tenantKey,
            String(input.owner || actor.name || 'system').trim(),
            String(input.category || '通用配置').trim(),
            JSON.stringify(Array.isArray(input.tags) ? input.tags.map((t) => String(t).trim()).filter(Boolean) : []),
            JSON.stringify(sanitizedCompat),
            JSON.stringify(sanitizedParams),
            JSON.stringify(sanitizedBindings),
            input.sourceTable || null,
            input.sourceRefId || null,
            version,
            JSON.stringify(sanitizedContent),
            contentHash,
            input.isTemplate ? 1 : 0,
            input.originPackageId || null,
            input.originTemplateId || null,
            input.originTemplateVersion || null,
            actor.name,
            actor.name,
            ts,
            ts
          );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/UNIQUE constraint/i.test(msg)) {
          throw httpErr(`租户「${tenantKey}」下已存在同类型同标识资产：${input.assetType}/${assetKey}`, 409, {
            code: 'ASSET_ALREADY_EXISTS',
          });
        }
        throw err;
      }

      this.insertVersionRow({
        assetId,
        version,
        content: sanitizedContent,
        contentHash,
        parameters: sanitizedParams,
        parameterBindings: sanitizedBindings,
        compatibility: sanitizedCompat,
        dependenciesSnapshot: [],
        changeReason: String(input.changeReason || `初始创建版本 ${version}`).trim(),
        status: 'draft',
        createdBy: actor.name,
        createdAt: ts,
      });

      return this.getAssetOrThrow(assetId);
    });
  }

  private insertVersionRow(params: {
    assetId: string;
    version: string;
    content: Record<string, unknown>;
    contentHash: string;
    parameters: ConfigParameterSpec[];
    parameterBindings?: Record<string, string | number | boolean>;
    compatibility: ConfigCompatibilitySpec;
    dependenciesSnapshot: ConfigAssetDependency[];
    changeReason: string;
    status: ConfigAssetVersion['status'];
    createdBy: string;
    createdAt: string;
  }): ConfigAssetVersion {
    const versionId = makeId('CFV');
    this.db.db
      .prepare(
        `INSERT INTO config_asset_versions (
          version_id, asset_id, version, content_json, content_hash,
          parameters_json, parameter_bindings_json, compatibility_json, dependencies_snapshot_json,
          change_reason, status, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        versionId,
        params.assetId,
        params.version,
        JSON.stringify(params.content),
        params.contentHash,
        JSON.stringify(params.parameters),
        JSON.stringify(params.parameterBindings || {}),
        JSON.stringify(params.compatibility),
        JSON.stringify(params.dependenciesSnapshot),
        params.changeReason,
        params.status,
        params.createdBy,
        params.createdAt
      );
    return this.getVersionById(versionId)!;
  }

  public getVersionById(versionId: string): ConfigAssetVersion | null {
    const r = this.db.db
      .prepare('SELECT * FROM config_asset_versions WHERE version_id = ?')
      .get(versionId) as Record<string, unknown> | undefined;
    return r ? this.mapVersionRow(r) : null;
  }

  public listVersions(assetId: string): ConfigAssetVersion[] {
    this.getAssetOrThrow(assetId);
    const rows = this.db.db
      .prepare('SELECT * FROM config_asset_versions WHERE asset_id = ? ORDER BY rowid DESC')
      .all(assetId) as Record<string, unknown>[];
    return rows.map((r) => this.mapVersionRow(r));
  }

  /**
   * Updates an asset draft. If the current version is already published/frozen,
   * automatically forbids silent overwrite and instructs caller to create a new version.
   */
  public updateAssetDraft(
    assetId: string,
    patch: {
      name?: string;
      description?: string;
      category?: string;
      tags?: string[];
      compatibility?: ConfigCompatibilitySpec;
      parameters?: ConfigParameterSpec[];
      parameterBindings?: Record<string, string | number | boolean>;
      content?: Record<string, unknown>;
      changeReason?: string;
      expectedRevisionSeq?: number;
      expectedContentHash?: string;
      expectedVersion?: string;
    },
    actor: { id: string; name: string }
  ): ConfigAsset {
    return this.db.runInTransaction(() => {
      const asset = this.getAssetOrThrow(assetId);
      const currentSeq = Number(asset.revisionSeq ?? 1);
      if (typeof patch.expectedRevisionSeq === 'number' && patch.expectedRevisionSeq !== currentSeq) {
        throw httpErr(
          `配置资产已发生变化（预期序号 ${patch.expectedRevisionSeq}，当前序号 ${currentSeq}），已拒绝覆盖最新配置`,
          409,
          { code: 'CONFIG_VERSION_CONFLICT', currentVersion: asset.currentVersion, currentRevisionSeq: currentSeq, currentContentHash: asset.contentHash }
        );
      }
      if (patch.expectedVersion && patch.expectedVersion !== asset.currentVersion) {
        throw httpErr(
          `配置资产版本已变化（预期 ${patch.expectedVersion}，当前 ${asset.currentVersion}），已拒绝覆盖`,
          409,
          { code: 'CONFIG_VERSION_CONFLICT', currentVersion: asset.currentVersion, currentRevisionSeq: currentSeq, currentContentHash: asset.contentHash }
        );
      }
      if (patch.expectedContentHash && patch.expectedContentHash !== asset.contentHash) {
        throw httpErr(
          '配置资产内容已变化，已拒绝覆盖最新配置',
          409,
          { code: 'CONFIG_VERSION_CONFLICT', currentVersion: asset.currentVersion, currentRevisionSeq: currentSeq, currentContentHash: asset.contentHash }
        );
      }

      const curVerRow = this.db.db
        .prepare('SELECT * FROM config_asset_versions WHERE asset_id = ? AND version = ?')
        .get(assetId, asset.currentVersion) as Record<string, unknown> | undefined;
      const curVer = curVerRow ? this.mapVersionRow(curVerRow) : null;
      if (curVer && (curVer.status === 'published' || curVer.status === 'frozen' || curVer.status === 'superseded')) {
        throw httpErr(
          `当前版本 ${asset.currentVersion} 已${curVer.status === 'frozen' ? '冻结' : '发布'}，严禁静默覆盖；请先创建新版本再修改`,
          409,
          { code: 'IMMUTABLE_VERSION' }
        );
      }

      const nextContent = patch.content !== undefined
        ? sanitizeJsonInput<Record<string, unknown>>(patch.content)
        : asset.content;
      const nextParams = patch.parameters !== undefined
        ? sanitizeJsonInput<ConfigParameterSpec[]>(patch.parameters)
        : asset.parameters;
      const nextBindings = patch.parameterBindings !== undefined
        ? sanitizeJsonInput<Record<string, string | number | boolean>>(patch.parameterBindings)
        : asset.parameterBindings;
      const nextCompat = patch.compatibility !== undefined
        ? sanitizeJsonInput<ConfigCompatibilitySpec>(patch.compatibility)
        : asset.compatibility;

      const nextHash = this.computeHashPayload({
        content: nextContent,
        parameters: nextParams,
        parameterBindings: nextBindings,
      });
      const hashChanged = nextHash !== asset.contentHash;
      // Any content change invalidates previous validation!
      const nextStatus: ConfigAssetStatus = hashChanged ? 'draft' : asset.status;
      const ts = nowTimestamp();

      const info = this.db.db
        .prepare(
          `UPDATE config_assets SET
            name = ?, description = ?, category = ?, tags_json = ?,
            compatibility_json = ?, parameters_json = ?, parameter_bindings_json = ?,
            content_json = ?, content_hash = ?, status = ?, updated_by = ?, updated_at = ?,
            revision_seq = revision_seq + 1
           WHERE asset_id = ? AND revision_seq = ?`
        )
        .run(
          patch.name !== undefined ? String(patch.name).trim() || asset.name : asset.name,
          patch.description !== undefined ? String(patch.description).trim() : asset.description,
          patch.category !== undefined ? String(patch.category).trim() || asset.category : asset.category,
          patch.tags !== undefined ? JSON.stringify(patch.tags.map((t) => String(t).trim()).filter(Boolean)) : JSON.stringify(asset.tags),
          JSON.stringify(nextCompat),
          JSON.stringify(nextParams),
          JSON.stringify(nextBindings),
          JSON.stringify(nextContent),
          nextHash,
          nextStatus,
          actor.name,
          ts,
          assetId,
          currentSeq
        );
      if (Number(info.changes || 0) === 0) {
        throw httpErr('并发修改冲突：配置资产已被其他操作更新，请刷新后重试', 409, {
          code: 'CONFIG_VERSION_CONFLICT',
        });
      }

      if (curVer && curVer.status !== 'published' && curVer.status !== 'frozen' && curVer.status !== 'superseded') {
        const nextVerStatus: ConfigAssetVersion['status'] = hashChanged ? 'draft' : curVer.status;
        this.db.db
          .prepare(
            `UPDATE config_asset_versions SET
              content_json = ?, content_hash = ?, parameters_json = ?, parameter_bindings_json = ?,
              compatibility_json = ?, dependencies_snapshot_json = ?, change_reason = ?, status = ?,
              validation_run_id = CASE WHEN ? = 1 THEN NULL ELSE validation_run_id END,
              validation_hash = CASE WHEN ? = 1 THEN NULL ELSE validation_hash END
             WHERE version_id = ?`
          )
          .run(
            JSON.stringify(nextContent),
            nextHash,
            JSON.stringify(nextParams),
            JSON.stringify(nextBindings),
            JSON.stringify(nextCompat),
            JSON.stringify(this.getDependencies(assetId)),
            patch.changeReason ? String(patch.changeReason).trim() : curVer.changeReason,
            nextVerStatus,
            hashChanged ? 1 : 0,
            hashChanged ? 1 : 0,
            curVer.versionId
          );
      }

      if (hashChanged) {
        this.invalidateUpstreamValidations(assetId, ts, false);
      }

      return this.getAssetOrThrow(assetId);
    });
  }

  public createNewVersion(
    assetId: string,
    options: {
      version?: string;
      content?: Record<string, unknown>;
      parameters?: ConfigParameterSpec[];
      parameterBindings?: Record<string, string | number | boolean>;
      compatibility?: ConfigCompatibilitySpec;
      changeReason: string;
      bumpKind?: 'patch' | 'minor';
    },
    actor: { id: string; name: string }
  ): { asset: ConfigAsset; version: ConfigAssetVersion } {
    return this.db.runInTransaction(() => {
      const asset = this.getAssetOrThrow(assetId);
      const reason = String(options.changeReason || '').trim();
      if (!reason) throw httpErr('创建新版本必须填写修改原因（changeReason）', 400);

      const newVer = options.version?.trim()
        || (options.bumpKind === 'minor' ? bumpMinorVersion(asset.currentVersion) : bumpPatchVersion(asset.currentVersion));

      const dup = this.db.db
        .prepare('SELECT version_id FROM config_asset_versions WHERE asset_id = ? AND version = ?')
        .get(assetId, newVer);
      if (dup) throw httpErr(`版本号 ${newVer} 已存在，请指定其他版本号`, 409);

      const nextContent = options.content !== undefined
        ? sanitizeJsonInput<Record<string, unknown>>(options.content)
        : asset.content;
      const nextParams = options.parameters !== undefined
        ? sanitizeJsonInput<ConfigParameterSpec[]>(options.parameters)
        : asset.parameters;
      const nextBindings = options.parameterBindings !== undefined
        ? sanitizeJsonInput<Record<string, string | number | boolean>>(options.parameterBindings)
        : asset.parameterBindings;
      const nextCompat = options.compatibility !== undefined
        ? sanitizeJsonInput<ConfigCompatibilitySpec>(options.compatibility)
        : asset.compatibility;

      const nextHash = this.computeHashPayload({
        content: nextContent,
        parameters: nextParams,
        parameterBindings: nextBindings,
      });
      const ts = nowTimestamp();
      const deps = this.getDependencies(assetId);

      const createdVer = this.insertVersionRow({
        assetId,
        version: newVer,
        content: nextContent,
        contentHash: nextHash,
        parameters: nextParams,
        parameterBindings: nextBindings,
        compatibility: nextCompat,
        dependenciesSnapshot: deps,
        changeReason: reason,
        status: 'draft',
        createdBy: actor.name,
        createdAt: ts,
      });

      this.db.db
        .prepare(
          `UPDATE config_assets SET
            current_version = ?, content_json = ?, content_hash = ?,
            parameters_json = ?, parameter_bindings_json = ?, compatibility_json = ?,
            status = 'draft', updated_by = ?, updated_at = ?,
            revision_seq = revision_seq + 1
           WHERE asset_id = ?`
        )
        .run(
          newVer,
          JSON.stringify(nextContent),
          nextHash,
          JSON.stringify(nextParams),
          JSON.stringify(nextBindings),
          JSON.stringify(nextCompat),
          actor.name,
          ts,
          assetId
        );

      this.invalidateUpstreamValidations(assetId, ts, false);

      return { asset: this.getAssetOrThrow(assetId), version: createdVer };
    });
  }

  public diffVersions(assetId: string, leftVersion: string, rightVersion: string): ConfigDiffResult {
    const versions = this.listVersions(assetId);
    const left = versions.find((v) => v.version === leftVersion || v.versionId === leftVersion);
    const right = versions.find((v) => v.version === rightVersion || v.versionId === rightVersion);
    if (!left || !right) {
      throw httpErr('指定的历史版本不存在', 404);
    }
    const entries = computeStructuredDiff(left.content, right.content);
    return {
      leftLabel: `${left.version} (${left.status})`,
      rightLabel: `${right.version} (${right.status})`,
      leftHash: left.contentHash,
      rightHash: right.contentHash,
      identical: entries.length === 0 && left.contentHash === right.contentHash,
      entries,
    };
  }

  public freezeVersion(assetId: string, version: string, actor: { id: string; name: string }): ConfigAssetVersion {
    this.getAssetOrThrow(assetId);
    const row = this.db.db
      .prepare('SELECT * FROM config_asset_versions WHERE asset_id = ? AND (version = ? OR version_id = ?)')
      .get(assetId, version, version) as Record<string, unknown> | undefined;
    if (!row) throw httpErr('未找到指定版本', 404);
    const ver = this.mapVersionRow(row);
    const ts = nowTimestamp();
    this.db.db
      .prepare(`UPDATE config_asset_versions SET status = 'frozen', frozen_at = ? WHERE version_id = ?`)
      .run(ts, ver.versionId);
    return this.getVersionById(ver.versionId)!;
  }

  /**
   * Non-destructive rollback: creates a new draft version populated with the historical snapshot
   * (or marks it validated/published if caller requests immediate restore of a previously published/frozen version).
   */
  public rollbackToVersion(
    assetId: string,
    targetVersion: string,
    options: { reason?: string; autoRepublish?: boolean },
    actor: { id: string; name: string }
  ): { asset: ConfigAsset; restoredVersion: ConfigAssetVersion; sourceVersion: ConfigAssetVersion } {
    const asset = this.getAssetOrThrow(assetId);
    const source = this.listVersions(assetId).find(
      (v) => v.version === targetVersion || v.versionId === targetVersion
    );
    if (!source) throw httpErr(`未找到可回滚的历史版本：${targetVersion}`, 404);

    const newVerNum = bumpPatchVersion(asset.currentVersion);
    const reason = (options.reason || '').trim() || `回滚恢复至历史版本 ${source.version}（快照 ${source.versionId}）`;
    return this.db.runInTransaction(() => {
      const created = this.createNewVersion(
        assetId,
        {
          version: newVerNum,
          content: source.content,
          parameters: source.parameters,
          parameterBindings: source.parameterBindings,
          compatibility: source.compatibility,
          changeReason: reason,
        },
        actor
      );

      // If caller wants immediate republish and the source snapshot was previously published/frozen,
      // verify integrity hash & run deterministic validation right now before publishing.
      if (options.autoRepublish) {
        if (source.status !== 'published' && source.status !== 'frozen' && source.status !== 'superseded') {
          throw httpErr('仅允许自动重发布曾经已发布或已冻结的历史版本；草稿回滚请先执行验证', 422);
        }
        const val = this.validateAsset(assetId, { actor, targetEnv: 'production' });
        if (!val.passed) {
          throw httpErr(`回滚版本自动验证未通过，已阻止直接上线：${val.errors[0]?.message || '未知错误'}`, 422, {
            validationRun: val,
          });
        }
        const published = this.publishAsset(assetId, { validationRunId: val.runId }, actor);
        return {
          asset: published.asset,
          restoredVersion: published.version,
          sourceVersion: source,
        };
      }

      return {
        asset: created.asset,
        restoredVersion: created.version,
        sourceVersion: source,
      };
    });
  }

  public deprecateAsset(assetId: string, reason: string, actor: { id: string; name: string }): ConfigAsset {
    return this.db.runInTransaction(() => {
      const asset = this.getAssetOrThrow(assetId);
      const dependents = this.getDependents(assetId).filter((d) => {
        const src = this.getAssetById(d.fromAssetId);
        return src && src.status === 'published';
      });
      if (dependents.length > 0) {
        throw httpErr(
          `无法废弃：仍有 ${dependents.length} 个已发布资产依赖此配置（${dependents.map((d) => d.fromAssetId).join('、')}）`,
          409,
          { code: 'ASSET_IN_USE', dependents }
        );
      }
      const ts = nowTimestamp();
      this.db.db
        .prepare(`UPDATE config_assets SET status = 'deprecated', updated_by = ?, updated_at = ? WHERE asset_id = ?`)
        .run(actor.name, ts, asset.assetId);
      this.invalidateUpstreamValidations(asset.assetId, ts, false);
      return this.getAssetOrThrow(asset.assetId);
    });
  }

  public deleteAsset(assetId: string): { ok: true; assetId: string } {
    return this.db.runInTransaction(() => {
      const asset = this.getAssetOrThrow(assetId);
      const impact = this.analyzeImpact(assetId);
      if (!impact.canDelete) {
        throw httpErr(
          `拒绝删除：${impact.blockingReasons.join('；')}`,
          409,
          { code: 'DELETE_PROTECTED', impact }
        );
      }
      const hasPublishedHistory = this.listVersions(assetId).some(
        (v) => v.status === 'published' || v.status === 'frozen' || v.status === 'superseded'
      );
      if (hasPublishedHistory) {
        throw httpErr('该资产存在已发布或已冻结的历史版本，禁止物理删除；请改为废弃（deprecate）', 409, {
          code: 'PUBLISHED_HISTORY_PROTECTED',
        });
      }
      this.db.db.prepare('DELETE FROM config_asset_dependencies WHERE from_asset_id = ? OR to_asset_id = ?').run(assetId, assetId);
      this.db.db.prepare('DELETE FROM config_validation_runs WHERE asset_id = ?').run(assetId);
      this.db.db.prepare('DELETE FROM config_asset_versions WHERE asset_id = ?').run(assetId);
      this.db.db.prepare('DELETE FROM config_assets WHERE asset_id = ?').run(assetId);
      return { ok: true, assetId: asset.assetId };
    });
  }

  // ---- Dependency Graph & Impact Analysis ----

  public getDependencies(assetId: string): ConfigAssetDependency[] {
    const rows = this.db.db
      .prepare(
        `SELECT d.*, a.name AS target_name, a.asset_type AS target_type,
                a.current_version AS target_version, a.status AS target_status
         FROM config_asset_dependencies d
         LEFT JOIN config_assets a ON a.asset_id = d.to_asset_id
         WHERE d.from_asset_id = ?
         ORDER BY d.dependency_kind ASC, d.to_asset_id ASC`
      )
      .all(assetId) as Record<string, unknown>[];
    return rows.map((r) => ({
      fromAssetId: String(r.from_asset_id),
      toAssetId: String(r.to_asset_id),
      dependencyKind: String(r.dependency_kind) as ConfigDependencyKind,
      required: Boolean(Number(r.required ?? 1)),
      minVersion: String(r.min_version || ''),
      notes: String(r.notes || ''),
      createdAt: String(r.created_at || ''),
      targetName: r.target_name ? String(r.target_name) : undefined,
      targetType: r.target_type ? (String(r.target_type) as ConfigAssetType) : undefined,
      targetVersion: r.target_version ? String(r.target_version) : undefined,
      targetStatus: r.target_status ? (String(r.target_status) as ConfigAssetStatus) : undefined,
    }));
  }

  public getDependents(assetId: string): ConfigAssetDependency[] {
    const rows = this.db.db
      .prepare(
        `SELECT d.*, a.name AS target_name, a.asset_type AS target_type,
                a.current_version AS target_version, a.status AS target_status
         FROM config_asset_dependencies d
         LEFT JOIN config_assets a ON a.asset_id = d.from_asset_id
         WHERE d.to_asset_id = ?
         ORDER BY d.dependency_kind ASC, d.from_asset_id ASC`
      )
      .all(assetId) as Record<string, unknown>[];
    return rows.map((r) => ({
      fromAssetId: String(r.from_asset_id),
      toAssetId: String(r.to_asset_id),
      dependencyKind: String(r.dependency_kind) as ConfigDependencyKind,
      required: Boolean(Number(r.required ?? 1)),
      minVersion: String(r.min_version || ''),
      notes: String(r.notes || ''),
      createdAt: String(r.created_at || ''),
      targetName: r.target_name ? String(r.target_name) : undefined,
      targetType: r.target_type ? (String(r.target_type) as ConfigAssetType) : undefined,
      targetVersion: r.target_version ? String(r.target_version) : undefined,
      targetStatus: r.target_status ? (String(r.target_status) as ConfigAssetStatus) : undefined,
    }));
  }

  public addDependency(input: {
    fromAssetId: string;
    toAssetId: string;
    dependencyKind?: ConfigDependencyKind;
    required?: boolean;
    minVersion?: string;
    notes?: string;
  }): ConfigAssetDependency {
    return this.db.runInTransaction(() => {
      this.getAssetOrThrow(input.fromAssetId);
      this.getAssetOrThrow(input.toAssetId);
      if (input.fromAssetId === input.toAssetId) {
        throw httpErr('禁止配置资产自依赖', 400);
      }
      const kind: ConfigDependencyKind = VALID_DEP_KINDS.has(input.dependencyKind as ConfigDependencyKind)
        ? (input.dependencyKind as ConfigDependencyKind)
        : 'uses';
      const ts = nowTimestamp();
      this.db.db
        .prepare(
          `INSERT OR REPLACE INTO config_asset_dependencies
           (from_asset_id, to_asset_id, dependency_kind, required, min_version, notes, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          input.fromAssetId,
          input.toAssetId,
          kind,
          input.required === false ? 0 : 1,
          String(input.minVersion || '').trim(),
          String(input.notes || '').trim(),
          ts
        );
      // Invalidate prior validated status on upstream asset and its transitive dependents
      this.invalidateUpstreamValidations(input.fromAssetId, ts, true);
      return this.getDependencies(input.fromAssetId).find(
        (d) => d.toAssetId === input.toAssetId && d.dependencyKind === kind
      )!;
    });
  }

  public removeDependency(fromAssetId: string, toAssetId: string, dependencyKind?: ConfigDependencyKind): void {
    this.db.runInTransaction(() => {
      const ts = nowTimestamp();
      if (dependencyKind) {
        this.db.db
          .prepare('DELETE FROM config_asset_dependencies WHERE from_asset_id = ? AND to_asset_id = ? AND dependency_kind = ?')
          .run(fromAssetId, toAssetId, dependencyKind);
      } else {
        this.db.db
          .prepare('DELETE FROM config_asset_dependencies WHERE from_asset_id = ? AND to_asset_id = ?')
          .run(fromAssetId, toAssetId);
      }
      this.invalidateUpstreamValidations(fromAssetId, ts, true);
    });
  }

  public analyzeImpact(assetId: string): ConfigImpactReport {
    const root = this.getAssetOrThrow(assetId);
    const impacted: ConfigImpactReport['impactedAssets'] = [];
    const seen = new Set<string>([assetId]);
    const queue: Array<{ id: string; depth: number }> = [{ id: assetId, depth: 0 }];

    while (queue.length > 0) {
      const curr = queue.shift()!;
      if (curr.depth >= 6) continue;
      const incoming = this.getDependents(curr.id);
      for (const edge of incoming) {
        if (seen.has(edge.fromAssetId)) continue;
        const src = this.getAssetById(edge.fromAssetId);
        if (!src) continue;
        seen.add(src.assetId);
        impacted.push({
          assetId: src.assetId,
          name: src.name,
          assetType: src.assetType,
          status: src.status,
          depth: curr.depth + 1,
          viaAssetId: curr.id,
          dependencyKind: edge.dependencyKind,
          requiresRevalidation: src.status !== 'deprecated',
        });
        queue.push({ id: src.assetId, depth: curr.depth + 1 });
      }
    }

    const blockingReasons: string[] = [];
    const directActiveRefs = impacted.filter((it) => it.status !== 'deprecated');
    if (root.status === 'published') {
      blockingReasons.push('当前资产处于已发布状态，禁止直接删除');
    }
    if (directActiveRefs.length > 0) {
      blockingReasons.push(
        `存在 ${directActiveRefs.length} 个下游资产正在引用此配置：${directActiveRefs.slice(0, 5).map((r) => `${r.name}(${r.assetId})`).join('、')}`
      );
    }

    return {
      assetId: root.assetId,
      assetName: root.name,
      impactedAssets: impacted,
      blockingReasons,
      canDelete: blockingReasons.length === 0,
      canPublishDirectly: impacted.every((it) => it.status !== 'published'),
    };
  }

  // ---- 5-Layer Validation & Strict Release Gate ----

  public validateAsset(
    assetId: string,
    options: {
      actor: { id: string; name: string };
      targetSystemSchema?: TargetSystemSchemaSnapshot;
      baselineSchema?: TargetSystemSchemaSnapshot;
      targetSystemVersion?: string;
      targetEnv?: 'staging' | 'production';
      customTestCases?: Parameters<typeof runFiveLayerValidation>[0]['customTestCases'];
    }
  ): ConfigValidationRun {
    const asset = this.getAssetOrThrow(assetId);
    const allAssets = this.listAssets();
    const allAssetsById = new Map(allAssets.map((a) => [a.assetId, a]));
    const dependencies = this.getDependencies(assetId);
    const depSnapshot = this.computeDependencyGraphSnapshot(assetId);
    const runId = makeId('CVR');
    const createdAt = nowTimestamp();

    const rawResult = runFiveLayerValidation(
      {
        asset,
        dependencies,
        allAssetsById,
        sources: this.db.getSources(),
        targetSystemSchema: options.targetSystemSchema,
        baselineSchema: options.baselineSchema,
        llmConfigured: this.envProvider.isLlmConfigured(),
        connectorHealth: this.envProvider.getConnectorHealth?.(),
        targetSystemVersion: options.targetSystemVersion,
        targetEnv: options.targetEnv || 'production',
        customTestCases: options.customTestCases,
      },
      (id) => this.getDependencies(id),
      {
        runId,
        actorId: options.actor.id,
        actorName: options.actor.name,
        createdAt,
      }
    );

    const result: ConfigValidationRun & { fieldDriftFindings: typeof rawResult.fieldDriftFindings } = {
      ...rawResult,
      dependencyGraphHash: depSnapshot.hash,
      dependencyGraphSnapshot: depSnapshot.nodes,
    };

    this.db.runInTransaction(() => {
      this.db.db
        .prepare(
          `INSERT INTO config_validation_runs (
            run_id, asset_id, asset_version, content_hash, dependency_graph_hash, dependency_graph_json,
            target_env, passed, layers_json, summary_json, errors_json, warnings_json, test_case_results_json,
            actor_id, actor_name, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          result.runId,
          result.assetId,
          result.assetVersion,
          result.contentHash,
          depSnapshot.hash,
          JSON.stringify(depSnapshot.nodes),
          result.targetEnv,
          result.passed ? 1 : 0,
          JSON.stringify(result.layers),
          JSON.stringify(result.summary),
          JSON.stringify(result.errors),
          JSON.stringify(result.warnings),
          JSON.stringify(result.testCaseResults),
          result.actorId,
          result.actorName,
          result.createdAt
        );

      // Update current draft status & bind validation hash
      const curVerRow = this.db.db
        .prepare('SELECT version_id, status FROM config_asset_versions WHERE asset_id = ? AND version = ?')
        .get(assetId, asset.currentVersion) as { version_id: string; status: string } | undefined;

      if (curVerRow && (curVerRow.status === 'draft' || curVerRow.status === 'validated')) {
        this.db.db
          .prepare(`UPDATE config_asset_versions SET status = ?, validation_run_id = ?, validation_hash = ? WHERE version_id = ?`)
          .run(result.passed ? 'validated' : 'draft', result.runId, result.contentHash, curVerRow.version_id);
        if (asset.status !== 'published') {
          this.db.db
            .prepare(`UPDATE config_assets SET status = ?, updated_at = ? WHERE asset_id = ?`)
            .run(result.passed ? 'validated' : 'draft', createdAt, assetId);
        }
      }
    });

    return result;
  }

  public listValidationRuns(assetId: string): ConfigValidationRun[] {
    const rows = this.db.db
      .prepare('SELECT * FROM config_validation_runs WHERE asset_id = ? ORDER BY rowid DESC LIMIT 30')
      .all(assetId) as Record<string, unknown>[];
    return rows.map((r) => this.mapValidationRow(r));
  }

  /**
   * Strict Fail-Closed release gate executed inside a single atomic SQLite transaction:
   * - Requires latest/specified validation run to match exact assetId + version + contentHash + full dependencyGraphHash.
   * - Updates prior published versions, current version status, asset main row, pinned dependencies snapshot,
   *   and runtime execution snapshot atomically — any failure rolls back completely.
   */
  public publishAsset(
    assetId: string,
    options: { validationRunId?: string; preserveUpstreamAssetIds?: string[] },
    actor: { id: string; name: string }
  ): { asset: ConfigAsset; version: ConfigAssetVersion; snapshot: ConfigExecutionSnapshot } {
    return this.db.runInTransaction(() => {
      const asset = this.getAssetOrThrow(assetId);
      const liveHash = this.computeHashPayload({
        content: asset.content,
        parameters: asset.parameters,
        parameterBindings: asset.parameterBindings,
      });
      if (liveHash !== asset.contentHash) {
        throw httpErr('发布门禁拦截：配置正文摘要与当前记录不一致（可能被并发修改），请重新执行验证', 409, {
          code: 'CONTENT_HASH_MISMATCH',
        });
      }

      const valRow = options.validationRunId
        ? (this.db.db.prepare('SELECT * FROM config_validation_runs WHERE run_id = ? AND asset_id = ?').get(options.validationRunId, assetId) as Record<string, unknown> | undefined)
        : (this.db.db.prepare('SELECT * FROM config_validation_runs WHERE asset_id = ? AND asset_version = ? ORDER BY rowid DESC LIMIT 1').get(assetId, asset.currentVersion) as Record<string, unknown> | undefined);

      if (!valRow) {
        throw httpErr('发布门禁拦截：当前版本尚未执行验证，未经验证的配置严禁发布生产', 422, {
          code: 'VALIDATION_REQUIRED',
        });
      }
      const val = this.mapValidationRow(valRow);
      if (val.assetVersion !== asset.currentVersion || val.contentHash !== liveHash) {
        throw httpErr(
          '发布门禁拦截：验证结果已过期（验证完成后配置版本或正文发生变更），请重新执行五层验证',
          422,
          { code: 'VALIDATION_STALE', validatedHash: val.contentHash, currentHash: liveHash }
        );
      }
      if (!val.passed) {
        throw httpErr(
          `发布门禁拦截：最近一次验证未通过（共 ${val.summary.errorCount} 项阻断错误），禁止发布`,
          422,
          { code: 'VALIDATION_FAILED', errors: val.errors }
        );
      }

      // Compute full live dependency graph snapshot (direct + transitive, single immutable version row per dep)
      const liveDepSnapshot = this.computeDependencyGraphSnapshot(assetId);
      if (!val.dependencyGraphHash || val.dependencyGraphHash !== liveDepSnapshot.hash) {
        throw httpErr(
          '发布门禁拦截：验证结果已过期（直接或传递依赖的版本、内容或依赖关系发生变化），请重新执行五层验证',
          422,
          {
            code: 'VALIDATION_DEP_STALE',
            validatedDependencyGraphHash: val.dependencyGraphHash || '',
            currentDependencyGraphHash: liveDepSnapshot.hash,
          }
        );
      }

      // Re-check all required dependencies are present & not deprecated
      const deps = this.getDependencies(assetId);
      for (const d of deps) {
        const target = this.getAssetById(d.toAssetId);
        if (d.required && (!target || target.status === 'deprecated')) {
          throw httpErr(
            `发布门禁拦截：必需依赖资产 ${d.toAssetId} 缺失或已废弃`,
            422,
            { code: 'DEPENDENCY_BLOCKED' }
          );
        }
        const pinnedNode = liveDepSnapshot.nodes.find((n) => n.assetId === d.toAssetId && n.depth === 1);
        const effDepVer = pinnedNode?.version || target?.publishedVersion || target?.currentVersion || '';
        if (target && d.minVersion && compareSemverLike(effDepVer, d.minVersion) < 0) {
          throw httpErr(
            `发布门禁拦截：依赖资产「${target.name}」版本 ${effDepVer} 低于要求 ${d.minVersion}`,
            422,
            { code: 'DEPENDENCY_VERSION_BLOCKED' }
          );
        }
      }

      const ts = nowTimestamp();
      const curVer = this.resolveImmutableVersionRow(assetId, asset.currentVersion);
      if (curVer.contentHash !== liveHash) {
        throw httpErr('发布门禁拦截：不可变版本快照摘要与主表不一致，请重新校验', 409, {
          code: 'CONTENT_HASH_MISMATCH',
        });
      }

      // Pin exact resolved dependency versions on the draft version row BEFORE flipping status to published
      const pinnedDepsForVersion = deps.map((d) => {
        const node = liveDepSnapshot.nodes.find((n) => n.assetId === d.toAssetId && n.depth === 1 && n.dependencyKind === d.dependencyKind);
        return {
          ...d,
          targetVersion: node?.version,
          targetStatus: node?.status,
          ...(node?.contentHash ? { targetContentHash: node.contentHash } : {}),
        };
      });

      if (curVer.status !== 'published' && curVer.status !== 'frozen' && curVer.status !== 'superseded') {
        this.db.db
          .prepare(`UPDATE config_asset_versions SET dependencies_snapshot_json = ?, parameter_bindings_json = ? WHERE version_id = ?`)
          .run(JSON.stringify(pinnedDepsForVersion), JSON.stringify(asset.parameterBindings || {}), curVer.versionId);
      }

      // Mark prior published versions as superseded
      this.db.db
        .prepare(`UPDATE config_asset_versions SET status = 'superseded' WHERE asset_id = ? AND status = 'published'`)
        .run(assetId);

      this.db.db
        .prepare(
          `UPDATE config_asset_versions SET status = 'published', validation_run_id = ?, validation_hash = ?, published_by = ?, published_at = ?
           WHERE version_id = ?`
        )
        .run(val.runId, liveHash, actor.name, ts, curVer.versionId);

      this.db.db
        .prepare(
          `UPDATE config_assets SET status = 'published', published_version = ?, published_at = ?, updated_by = ?, updated_at = ?
           WHERE asset_id = ?`
        )
        .run(asset.currentVersion, ts, actor.name, ts, assetId);

      // Downstream asset published version changed; force transitive upstream dependents to re-validate
      // (except when explicitly preserved for the owning process asset currently freezing this exact version).
      const excludeSet = options.preserveUpstreamAssetIds?.length ? new Set(options.preserveUpstreamAssetIds) : undefined;
      this.invalidateUpstreamValidations(assetId, ts, false, excludeSet);

      const updatedAsset = this.getAssetOrThrow(assetId);
      const updatedVersion = this.getVersionById(curVer.versionId)!;
      const snapshot = this.captureExecutionSnapshot(assetId, {
        version: updatedVersion.version,
        executionRef: `publish:${updatedVersion.version}`,
        actorName: actor.name,
        resolvedDependenciesOverride: liveDepSnapshot.nodes.map((n) => ({
          assetId: n.assetId,
          assetType: n.assetType,
          version: n.version,
          contentHash: n.contentHash,
          status: n.status,
          dependencyKind: n.dependencyKind,
          required: n.required,
          fromAssetId: n.fromAssetId,
          depth: n.depth,
        })),
      });

      return { asset: updatedAsset, version: updatedVersion, snapshot };
    });
  }

  // ---- Runtime Execution Snapshots ----

  public captureExecutionSnapshot(
    assetId: string,
    options?: {
      version?: string;
      executionRef?: string;
      actorName?: string;
      resolvedDependenciesOverride?: ConfigExecutionSnapshot['resolvedDependencies'];
    }
  ): ConfigExecutionSnapshot {
    const asset = this.getAssetOrThrow(assetId);
    const targetVer = options?.version || asset.publishedVersion || asset.currentVersion;
    // Strictly pull version, content, contentHash, and parameterBindings from ONE immutable version row
    const ver = this.resolveImmutableVersionRow(assetId, targetVer);

    let deps: ConfigExecutionSnapshot['resolvedDependencies'];
    if (options?.resolvedDependenciesOverride) {
      deps = options.resolvedDependenciesOverride;
    } else if (
      (ver.status === 'published' || ver.status === 'frozen' || ver.status === 'superseded') &&
      ver.dependenciesSnapshot.length > 0 &&
      ver.dependenciesSnapshot.every((d) => Boolean(d.targetVersion))
    ) {
      // Historical/published snapshot: resolve every pinned dependency from its exact immutable version row
      deps = ver.dependenciesSnapshot.map((d) => {
        const pinnedVer = this.resolveImmutableVersionRow(d.toAssetId, d.targetVersion!);
        const targetAsset = this.getAssetById(d.toAssetId);
        return {
          assetId: d.toAssetId,
          assetType: d.targetType || targetAsset?.assetType || ('process_config' as ConfigAssetType),
          version: pinnedVer.version,
          contentHash: pinnedVer.contentHash,
          status: pinnedVer.status,
          dependencyKind: d.dependencyKind,
          required: d.required,
          fromAssetId: asset.assetId,
          depth: 1,
        };
      });
    } else {
      const liveGraph = this.computeDependencyGraphSnapshot(assetId);
      deps = liveGraph.nodes.map((n) => ({
        assetId: n.assetId,
        assetType: n.assetType,
        version: n.version,
        contentHash: n.contentHash,
        status: n.status,
        dependencyKind: n.dependencyKind,
        required: n.required,
        fromAssetId: n.fromAssetId,
        depth: n.depth,
      }));
    }

    const snapshotId = makeId('CXS');
    const ts = nowTimestamp();
    this.db.db
      .prepare(
        `INSERT INTO config_execution_snapshots (
          snapshot_id, asset_id, asset_version, content_hash, content_json,
          parameter_bindings_json, resolved_dependencies_json, execution_ref,
          tenant_key, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        snapshotId,
        asset.assetId,
        ver.version,
        ver.contentHash,
        JSON.stringify(ver.content),
        JSON.stringify(ver.parameterBindings || {}),
        JSON.stringify(deps),
        options?.executionRef || null,
        asset.tenantKey,
        options?.actorName || 'system',
        ts
      );
    return this.getExecutionSnapshot(snapshotId)!;
  }

  public getExecutionSnapshot(snapshotId: string): ConfigExecutionSnapshot | null {
    const r = this.db.db
      .prepare('SELECT * FROM config_execution_snapshots WHERE snapshot_id = ?')
      .get(snapshotId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      snapshotId: String(r.snapshot_id),
      assetId: String(r.asset_id),
      assetVersion: String(r.asset_version),
      contentHash: String(r.content_hash),
      content: safeJsonParse<Record<string, unknown>>(r.content_json, {}),
      parameterBindings: safeJsonParse<Record<string, string | number | boolean>>(r.parameter_bindings_json, {}),
      resolvedDependencies: safeJsonParse(r.resolved_dependencies_json, []),
      executionRef: r.execution_ref ? String(r.execution_ref) : null,
      tenantKey: String(r.tenant_key || 'default'),
      createdBy: String(r.created_by || 'system'),
      createdAt: String(r.created_at),
    };
  }

  public listExecutionSnapshots(assetId?: string): ConfigExecutionSnapshot[] {
    const rows = assetId
      ? (this.db.db.prepare('SELECT * FROM config_execution_snapshots WHERE asset_id = ? ORDER BY created_at DESC LIMIT 40').all(assetId) as Record<string, unknown>[])
      : (this.db.db.prepare('SELECT * FROM config_execution_snapshots ORDER BY created_at DESC LIMIT 40').all() as Record<string, unknown>[]);
    return rows.map((r) => ({
      snapshotId: String(r.snapshot_id),
      assetId: String(r.asset_id),
      assetVersion: String(r.asset_version),
      contentHash: String(r.content_hash),
      content: safeJsonParse<Record<string, unknown>>(r.content_json, {}),
      parameterBindings: safeJsonParse<Record<string, string | number | boolean>>(r.parameter_bindings_json, {}),
      resolvedDependencies: safeJsonParse(r.resolved_dependencies_json, []),
      executionRef: r.execution_ref ? String(r.execution_ref) : null,
      tenantKey: String(r.tenant_key || 'default'),
      createdBy: String(r.created_by || 'system'),
      createdAt: String(r.created_at),
    }));
  }

  // ---- Cross-Customer Packages: Export / Preview Import / Apply Import ----

  public listPackages(filters?: { category?: string; scopeTier?: ConfigAssetScopeTier; search?: string }): ConfigPackageSummary[] {
    const rows = this.db.db
      .prepare('SELECT * FROM config_packages ORDER BY updated_at DESC')
      .all() as Record<string, unknown>[];
    let items = rows.map((r) => this.mapPackageRow(r));
    if (filters?.category) items = items.filter((it) => it.category === filters.category);
    if (filters?.scopeTier) items = items.filter((it) => it.scopeTier === filters.scopeTier);
    if (filters?.search?.trim()) {
      const q = filters.search.trim().toLowerCase();
      items = items.filter(
        (it) =>
          it.name.toLowerCase().includes(q) ||
          it.packageKey.toLowerCase().includes(q) ||
          it.description.toLowerCase().includes(q) ||
          it.tags.some((t) => t.toLowerCase().includes(q))
      );
    }
    return items;
  }

  public getPackageBundle(packageId: string): ConfigPackageBundle | null {
    const r = this.db.db
      .prepare('SELECT manifest_json FROM config_packages WHERE package_id = ?')
      .get(packageId) as { manifest_json?: string } | undefined;
    return r?.manifest_json ? safeJsonParse<ConfigPackageBundle | null>(r.manifest_json, null) : null;
  }

  public exportPackage(
    options: {
      packageKey: string;
      name: string;
      description?: string;
      version?: string;
      category?: string;
      tags?: string[];
      scopeTier?: ConfigAssetScopeTier;
      rootAssetIds: string[];
      mode?: 'single' | 'with_dependencies' | 'full_bundle';
      saveToLibrary?: boolean;
    },
    actor: { id: string; name: string }
  ): ConfigPackageBundle {
    if (!Array.isArray(options.rootAssetIds) || options.rootAssetIds.length === 0) {
      throw httpErr('请至少选择 1 个要导出的根资产', 400);
    }
    const mode = options.mode || 'with_dependencies';
    const collected = new Map<string, ConfigAsset>();
    const queue = [...options.rootAssetIds];

    while (queue.length > 0) {
      const id = queue.shift()!;
      if (collected.has(id)) continue;
      const asset = this.getAssetOrThrow(id);
      collected.set(id, asset);
      if (mode === 'with_dependencies' || mode === 'full_bundle') {
        for (const dep of this.getDependencies(id)) {
          if (!collected.has(dep.toAssetId) && this.getAssetById(dep.toAssetId)) {
            queue.push(dep.toAssetId);
          }
        }
      }
    }

    const assetEntries: ConfigPackageAssetEntry[] = [];
    const extParams = new Map<string, ConfigParameterSpec>();

    for (const a of collected.values()) {
      const selectedVerName = a.publishedVersion || a.currentVersion;
      const selectedVer = this.resolveImmutableVersionRow(a.assetId, selectedVerName);
      const isReusableExport =
        (options.scopeTier && options.scopeTier !== 'customer_specific') ||
        a.scopeTier !== 'customer_specific' ||
        a.isTemplate;

      // Scan content AND metadata (name/description/tags/compatibility/parameters) with zero bypass on depth_exceeded
      const secFindings = scanConfigSecurityIssues(
        {
          name: a.name,
          description: a.description,
          tags: a.tags,
          compatibility: selectedVer.compatibility,
          parameters: selectedVer.parameters,
          content: selectedVer.content,
        },
        { includeCustomerData: isReusableExport }
      );
      const secretHit = secFindings.find(
        (f) => f.kind === 'secret_key' || f.kind === 'secret_value' || f.kind === 'proto_pollution' || f.kind === 'path_traversal' || f.kind === 'depth_exceeded'
      );
      if (secretHit) {
        throw httpErr(
          `安全拦截：资产「${a.name}」(${a.assetId}) 包含疑似凭据或危险结构（${secretHit.path}：${secretHit.message}），严禁打包导出`,
          422,
          { code: 'SECRET_IN_EXPORT', finding: secretHit }
        );
      }
      const customerHit = secFindings.find(
        (f) => f.kind === 'customer_data' || f.kind === 'pii_value' || f.kind === 'internal_endpoint'
      );
      if (customerHit) {
        throw httpErr(
          `脱敏拦截：资产「${a.name}」(${a.assetId}) 包含疑似客户/组织信息或真实业务数据（${customerHit.path}：${customerHit.message}），请先脱敏沉淀为模板后再导出复用包`,
          422,
          { code: 'CUSTOMER_DATA_IN_EXPORT', finding: customerHit }
        );
      }

      const contentCopy = sanitizeJsonInput<Record<string, unknown>>(selectedVer.content);
      const entryHash = computeContentHash({ content: contentCopy, parameters: selectedVer.parameters });
      assetEntries.push({
        assetId: a.assetId,
        assetType: a.assetType,
        assetKey: a.assetKey,
        name: a.name,
        description: a.description,
        version: selectedVer.version,
        scopeTier: a.scopeTier,
        category: a.category,
        tags: a.tags,
        compatibility: selectedVer.compatibility,
        parameters: selectedVer.parameters,
        content: contentCopy,
        contentHash: entryHash,
        isTemplate: a.isTemplate,
      });

      for (const p of selectedVer.parameters || []) {
        if (!extParams.has(p.key)) extParams.set(p.key, p);
      }
    }

    const idSet = new Set(collected.keys());
    const depEntries: ConfigPackageDependencyEntry[] = [];
    for (const a of collected.values()) {
      for (const d of this.getDependencies(a.assetId)) {
        if (!idSet.has(d.toAssetId)) continue;
        const target = collected.get(d.toAssetId)!;
        depEntries.push({
          fromAssetKey: a.assetKey,
          fromAssetType: a.assetType,
          toAssetKey: target.assetKey,
          toAssetType: target.assetType,
          dependencyKind: d.dependencyKind,
          required: d.required,
          minVersion: d.minVersion,
          notes: d.notes,
        });
      }
    }

    const packageId = makeId('PKG');
    const pkgKey = String(options.packageKey || 'custom-package').trim().replace(/[^a-zA-Z0-9._-]/g, '-');
    const version = String(options.version || 'v1.0.0').trim() || 'v1.0.0';
    const rootRefs = options.rootAssetIds
      .map((id) => collected.get(id))
      .filter((a): a is ConfigAsset => Boolean(a))
      .map((a) => ({ assetType: a.assetType, assetKey: a.assetKey }));

    const bodyForHash = {
      format: 'haflow-config-package',
      schemaVersion: '1.0',
      packageKey: pkgKey,
      version,
      rootAssetRefs: rootRefs,
      assets: assetEntries,
      dependencies: depEntries,
      externalParametersRequired: Array.from(extParams.values()),
    };
    const manifestHash = computeContentHash(bodyForHash);

    const bundle: ConfigPackageBundle = {
      format: 'haflow-config-package',
      schemaVersion: '1.0',
      packageId,
      packageKey: pkgKey,
      name: String(options.name || pkgKey).trim(),
      description: String(options.description || '').trim(),
      version,
      category: String(options.category || '通用配置包').trim(),
      tags: Array.isArray(options.tags) ? options.tags.map((t) => String(t).trim()).filter(Boolean) : [],
      scopeTier: VALID_SCOPE_TIERS.has(options.scopeTier as ConfigAssetScopeTier)
        ? (options.scopeTier as ConfigAssetScopeTier)
        : 'industry_template',
      exportedAt: nowTimestamp(),
      exportedBy: actor.name,
      rootAssetRefs: rootRefs,
      assets: assetEntries,
      dependencies: depEntries,
      externalParametersRequired: Array.from(extParams.values()),
      manifestHash,
    };

    if (options.saveToLibrary !== false) {
      this.db.db
        .prepare(
          `INSERT INTO config_packages (
            package_id, package_key, name, description, version, category, tags_json,
            scope_tier, root_asset_ids_json, manifest_json, content_hash, status,
            created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?, ?)`
        )
        .run(
          packageId,
          pkgKey,
          bundle.name,
          bundle.description,
          version,
          bundle.category,
          JSON.stringify(bundle.tags),
          bundle.scopeTier,
          JSON.stringify(options.rootAssetIds),
          JSON.stringify(bundle),
          manifestHash,
          actor.name,
          bundle.exportedAt,
          bundle.exportedAt
        );
    }

    return bundle;
  }

  public previewPackageImport(
    rawBundle: unknown,
    options: { tenantKey: string; parameterBindings?: Record<string, string | number | boolean> }
  ): ConfigPackageImportPreview {
    const formatErrors: string[] = [];
    const securityErrors: string[] = [];
    const compatibilityWarnings: string[] = [];
    const missingExternalDeps: string[] = [];
    const namingConflicts: ConfigPackageImportPreview['namingConflicts'] = [];

    if (!rawBundle || typeof rawBundle !== 'object' || Array.isArray(rawBundle)) {
      return {
        valid: false,
        integrityOk: false,
        securityErrors: [],
        formatErrors: ['配置包必须为 JSON 对象'],
        compatibilityWarnings: [],
        missingExternalDeps: [],
        namingConflicts: [],
        requiredParameters: [],
        unboundParameters: [],
        assetsToCreate: 0,
        assetsToUpdate: 0,
      };
    }

    const bundle = rawBundle as Partial<ConfigPackageBundle>;
    const secFindings = scanConfigSecurityIssues(rawBundle, {
      includeCustomerData: bundle.scopeTier !== 'customer_specific',
    });
    for (const f of secFindings) {
      securityErrors.push(`[${f.path}] ${f.message}`);
    }
    if (bundle.format !== 'haflow-config-package' || bundle.schemaVersion !== '1.0') {
      formatErrors.push('不支持的配置包格式或 schemaVersion（仅支持 haflow-config-package v1.0）');
    }
    if (!Array.isArray(bundle.assets) || bundle.assets.length === 0) {
      formatErrors.push('配置包中缺少 assets 资产清单');
    }

    let integrityOk = false;
    if (formatErrors.length === 0 && bundle.manifestHash) {
      const expectedHash = computeContentHash({
        format: bundle.format,
        schemaVersion: bundle.schemaVersion,
        packageKey: bundle.packageKey,
        version: bundle.version,
        rootAssetRefs: bundle.rootAssetRefs || [],
        assets: bundle.assets || [],
        dependencies: bundle.dependencies || [],
        externalParametersRequired: bundle.externalParametersRequired || [],
      });
      integrityOk = expectedHash === bundle.manifestHash;
      if (!integrityOk) {
        formatErrors.push('配置包完整性校验失败（manifestHash 不匹配，文件可能已被篡改或损坏）');
      }
    } else if (formatErrors.length === 0) {
      formatErrors.push('配置包缺少 manifestHash 完整性签名');
    }

    const tenantKey = String(options.tenantKey || 'default').trim() || 'default';
    const bindings = options.parameterBindings || {};
    const requiredParams: ConfigParameterSpec[] = [];
    const seenParamKeys = new Set<string>();
    const bundledKeys = new Set<string>();
    let assetsToCreate = 0;
    let assetsToUpdate = 0;

    for (const entry of bundle.assets || []) {
      if (!VALID_TYPES.has(entry.assetType)) {
        formatErrors.push(`存在不支持的资产类型：${String(entry.assetType)}`);
        continue;
      }
      if (!entry.assetKey || !/^[a-zA-Z0-9._:/-]+$/.test(entry.assetKey)) {
        formatErrors.push(`资产标识非法：${String(entry.assetKey)}`);
        continue;
      }
      bundledKeys.add(`${entry.assetType}:${entry.assetKey}`);
      const recomputed = computeContentHash({ content: entry.content || {}, parameters: entry.parameters || [] });
      if (entry.contentHash && recomputed !== entry.contentHash) {
        formatErrors.push(`资产「${entry.name}」内容摘要校验失败（contentHash 不一致）`);
      }

      const existing = this.getAssetByKey(tenantKey, entry.assetType, entry.assetKey);
      if (existing) {
        namingConflicts.push({
          assetType: entry.assetType,
          assetKey: entry.assetKey,
          name: entry.name,
          existingAssetId: existing.assetId,
          existingVersion: existing.currentVersion,
        });
        assetsToUpdate += 1;
      } else {
        assetsToCreate += 1;
      }

      for (const p of entry.parameters || []) {
        if (!seenParamKeys.has(p.key)) {
          seenParamKeys.add(p.key);
          requiredParams.push(p);
        }
      }
    }

    for (const dep of bundle.dependencies || []) {
      const targetKey = `${dep.toAssetType}:${dep.toAssetKey}`;
      if (!bundledKeys.has(targetKey)) {
        const existsInTarget = this.getAssetByKey(tenantKey, dep.toAssetType, dep.toAssetKey);
        if (!existsInTarget) {
          missingExternalDeps.push(targetKey);
        }
      }
    }

    const unboundParameters = requiredParams
      .filter((p) => p.required)
      .filter((p) => {
        const val = bindings[p.key];
        const hasVal = val !== undefined && val !== null && String(val).trim() !== '';
        const hasDef = p.defaultValue !== undefined && p.defaultValue !== null && String(p.defaultValue).trim() !== '';
        return !hasVal && !hasDef;
      })
      .map((p) => p.key);

    if (missingExternalDeps.length > 0) {
      compatibilityWarnings.push(`缺少外部依赖资产：${missingExternalDeps.join('、')}`);
    }

    const valid = formatErrors.length === 0 && securityErrors.length === 0 && integrityOk;

    return {
      valid,
      integrityOk,
      securityErrors,
      formatErrors,
      compatibilityWarnings,
      missingExternalDeps,
      namingConflicts,
      requiredParameters: requiredParams,
      unboundParameters,
      assetsToCreate,
      assetsToUpdate,
    };
  }

  public applyPackageImport(
    rawBundle: unknown,
    options: {
      tenantKey: string;
      parameterBindings?: Record<string, string | number | boolean>;
      conflictStrategy?: 'skip' | 'create_copy' | 'new_version';
      actor: { id: string; name: string };
    }
  ): {
    preview: ConfigPackageImportPreview;
    importedAssets: ConfigAsset[];
    skippedKeys: string[];
  } {
    return this.db.runInTransaction(() => {
      const preview = this.previewPackageImport(rawBundle, {
        tenantKey: options.tenantKey,
        parameterBindings: options.parameterBindings,
      });
      if (!preview.valid) {
        throw httpErr(
          `配置包预检查未通过：${[...preview.securityErrors, ...preview.formatErrors].slice(0, 3).join('；')}`,
          422,
          { code: 'PACKAGE_PRECHECK_FAILED', preview }
        );
      }

      const bundle = rawBundle as ConfigPackageBundle;
      const tenantKey = String(options.tenantKey || 'default').trim() || 'default';
      const strategy = options.conflictStrategy || 'new_version';
      const bindings = sanitizeJsonInput<Record<string, string | number | boolean>>(options.parameterBindings || {});

      const importedAssets: ConfigAsset[] = [];
      const skippedKeys: string[] = [];
      const keyToAssetId = new Map<string, string>();

      for (const entry of bundle.assets) {
        const refKey = `${entry.assetType}:${entry.assetKey}`;
        const existing = this.getAssetByKey(tenantKey, entry.assetType, entry.assetKey);

        // Apply only the parameters declared for this asset (or global matches)
        const assetBindings: Record<string, string | number | boolean> = {};
        for (const p of entry.parameters || []) {
          if (bindings[p.key] !== undefined && bindings[p.key] !== '') {
            assetBindings[p.key] = bindings[p.key];
          } else if (p.defaultValue !== undefined) {
            assetBindings[p.key] = p.defaultValue;
          }
        }

        if (existing) {
          if (strategy === 'skip') {
            skippedKeys.push(refKey);
            keyToAssetId.set(refKey, existing.assetId);
            continue;
          }
          if (strategy === 'create_copy') {
            const suffix = crypto.randomBytes(2).toString('hex');
            const created = this.createAsset(
              {
                assetType: entry.assetType,
                assetKey: `${entry.assetKey}-copy-${suffix}`,
                name: `${entry.name}（导入副本）`,
                description: entry.description,
                scopeTier: 'customer_specific',
                tenantKey,
                category: entry.category,
                tags: entry.tags,
                compatibility: entry.compatibility,
                parameters: entry.parameters,
                parameterBindings: assetBindings,
                content: entry.content,
                isTemplate: false,
                originPackageId: bundle.packageId,
                originTemplateId: entry.assetId,
                originTemplateVersion: entry.version,
                changeReason: `从配置包「${bundle.name}」${bundle.version} 导入（副本）`,
              },
              options.actor
            );
            importedAssets.push(created);
            keyToAssetId.set(refKey, created.assetId);
            continue;
          }
          // new_version
          const nextVer = this.createNewVersion(
            existing.assetId,
            {
              content: entry.content,
              parameters: entry.parameters,
              parameterBindings: { ...existing.parameterBindings, ...assetBindings },
              compatibility: entry.compatibility,
              changeReason: `从配置包「${bundle.name}」${bundle.version} 导入新版本`,
            },
            options.actor
          );
          importedAssets.push(nextVer.asset);
          keyToAssetId.set(refKey, nextVer.asset.assetId);
          continue;
        }

        const created = this.createAsset(
          {
            assetType: entry.assetType,
            assetKey: entry.assetKey,
            name: entry.name,
            description: entry.description,
            scopeTier: 'customer_specific',
            tenantKey,
            category: entry.category,
            tags: entry.tags,
            compatibility: entry.compatibility,
            parameters: entry.parameters,
            parameterBindings: assetBindings,
            content: entry.content,
            isTemplate: false,
            originPackageId: bundle.packageId,
            originTemplateId: entry.assetId,
            originTemplateVersion: entry.version,
            changeReason: `从配置包「${bundle.name}」${bundle.version} 导入（租户 ${tenantKey}）`,
          },
          options.actor
        );
        importedAssets.push(created);
        keyToAssetId.set(refKey, created.assetId);
      }

      // Reconstruct internal dependency graph inside target tenant (throws on any failure -> full rollback)
      for (const dep of bundle.dependencies || []) {
        const fromId = keyToAssetId.get(`${dep.fromAssetType}:${dep.fromAssetKey}`);
        const toId = keyToAssetId.get(`${dep.toAssetType}:${dep.toAssetKey}`)
          || this.getAssetByKey(tenantKey, dep.toAssetType, dep.toAssetKey)?.assetId;
        if (!fromId || !toId) {
          if (dep.required) {
            throw httpErr(
              `配置包依赖恢复失败：找不到必需依赖目标 ${dep.fromAssetType}:${dep.fromAssetKey} -> ${dep.toAssetType}:${dep.toAssetKey}`,
              422,
              { code: 'IMPORT_DEPENDENCY_MISSING' }
            );
          }
          continue;
        }
        if (fromId === toId) {
          throw httpErr(`配置包包含非法自依赖：${dep.fromAssetType}:${dep.fromAssetKey}`, 422, {
            code: 'IMPORT_SELF_DEPENDENCY',
          });
        }
        this.addDependency({
          fromAssetId: fromId,
          toAssetId: toId,
          dependencyKind: dep.dependencyKind,
          required: dep.required,
          minVersion: dep.minVersion,
          notes: dep.notes,
        });
      }

      return { preview, importedAssets, skippedKeys };
    });
  }

  /**
   * Abstracts a customer-specific asset into a sanitized, parameterized reusable template.
   * Strips nested credentials, embedded JSON secrets, customer/org identifiers, PII, and internal IPs.
   */
  public createTemplateFromAsset(
    sourceAssetId: string,
    options: {
      templateKey?: string;
      templateName: string;
      description?: string;
      scopeTier?: 'platform_common' | 'industry_template';
      category?: string;
      tags?: string[];
      parameterizePaths?: Array<{ contentPath: string; paramKey: string; label: string; type?: ConfigParameterSpec['type']; required?: boolean }>;
      actor: { id: string; name: string };
    }
  ): {
    template: ConfigAsset;
    removedSecretPaths: string[];
    removedCustomerDataPaths: string[];
  } {
    const source = this.getAssetOrThrow(sourceAssetId);
    const {
      sanitized,
      removedSecretPaths,
      removedCustomerDataPaths,
    } = stripSecretsForTemplate(source.content);
    const contentObj = sanitizeJsonInput<Record<string, unknown>>(sanitized || {});
    const params: ConfigParameterSpec[] = [...source.parameters];

    // Apply declarative parameterization (e.g. fieldMap.amount -> {{apply_amount_field}})
    for (const spec of options.parameterizePaths || []) {
      const parts = spec.contentPath.split('.').filter(Boolean);
      if (parts.length === 0) continue;
      let cursor: Record<string, unknown> = contentObj;
      for (let i = 0; i < parts.length - 1; i++) {
        const next = cursor[parts[i]];
        if (!next || typeof next !== 'object' || Array.isArray(next)) {
          cursor = null as unknown as Record<string, unknown>;
          break;
        }
        cursor = next as Record<string, unknown>;
      }
      if (cursor) {
        const leaf = parts[parts.length - 1];
        if (Object.prototype.hasOwnProperty.call(cursor, leaf)) {
          cursor[leaf] = `{{${spec.paramKey}}}`;
        }
      }
      if (!params.some((p) => p.key === spec.paramKey)) {
        params.push({
          key: spec.paramKey,
          label: spec.label,
          type: spec.type || 'string',
          required: spec.required !== false,
        });
      }
    }

    const cleanedMeta = stripSecretsForTemplate({
      description: options.description || `从资产「${source.name}」脱敏沉淀的可复用模板`,
      tags: options.tags || [...source.tags, '模板'],
      compatibility: source.compatibility,
      parameters: params,
    });
    const metaObj = sanitizeJsonInput<{
      description: string;
      tags: string[];
      compatibility: ConfigCompatibilitySpec;
      parameters: ConfigParameterSpec[];
    }>(cleanedMeta.sanitized);

    for (const p of cleanedMeta.removedSecretPaths) {
      if (!removedSecretPaths.includes(p)) removedSecretPaths.push(p);
    }
    for (const p of cleanedMeta.removedCustomerDataPaths) {
      if (!removedCustomerDataPaths.includes(p)) removedCustomerDataPaths.push(p);
    }

    const template = this.createAsset(
      {
        assetType: source.assetType,
        assetKey: options.templateKey || `tpl-${source.assetKey}-${crypto.randomBytes(2).toString('hex')}`,
        name: options.templateName,
        description: metaObj.description || `从资产「${source.name}」脱敏沉淀的可复用模板`,
        scopeTier: options.scopeTier || 'industry_template',
        tenantKey: 'platform',
        category: options.category || source.category,
        tags: Array.isArray(metaObj.tags) ? metaObj.tags : ['模板'],
        compatibility: metaObj.compatibility || {},
        parameters: Array.isArray(metaObj.parameters) ? metaObj.parameters : params,
        parameterBindings: {},
        content: contentObj,
        isTemplate: true,
        originTemplateId: source.assetId,
        originTemplateVersion: source.currentVersion,
        changeReason: `由客户资产 ${source.assetId} (${source.currentVersion}) 脱敏生成模板`,
      },
      options.actor
    );

    return { template, removedSecretPaths, removedCustomerDataPaths };
  }

  public compareAssets(leftAssetId: string, rightAssetId: string): ConfigDiffResult {
    const left = this.getAssetOrThrow(leftAssetId);
    const right = this.getAssetOrThrow(rightAssetId);
    const entries = computeStructuredDiff(left.content, right.content);
    return {
      leftLabel: `${left.name} (${left.currentVersion})`,
      rightLabel: `${right.name} (${right.currentVersion})`,
      leftHash: left.contentHash,
      rightHash: right.contentHash,
      identical: entries.length === 0 && left.contentHash === right.contentHash,
      entries,
    };
  }

  /**
   * 3-way aware template upgrade plan:
   * compares base template snapshot (origin_template_version) vs customer current vs new template
   * to preserve customer customizations and highlight real conflicts!
   */
  public planTemplateUpgrade(customerAssetId: string, templateAssetId: string): ConfigTemplateUpgradePlan {
    const customer = this.getAssetOrThrow(customerAssetId);
    const template = this.getAssetOrThrow(templateAssetId);
    if (customer.assetType !== template.assetType) {
      throw httpErr('模板资产类型与客户资产类型不一致，无法执行升级比对', 400);
    }

    let baseContent: Record<string, unknown> = {};
    let baseVersion: string | null = null;
    if (customer.originTemplateVersion) {
      const baseVer = this.listVersions(templateAssetId).find(
        (v) => v.version === customer.originTemplateVersion
      );
      if (baseVer) {
        baseContent = baseVer.content;
        baseVersion = baseVer.version;
      }
    }

    const baseVsCustomer = computeStructuredDiff(baseContent, customer.content);
    const baseVsTemplate = computeStructuredDiff(baseContent, template.content);
    const customerMap = new Map(baseVsCustomer.map((e) => [e.path, e]));
    const templateMap = new Map(baseVsTemplate.map((e) => [e.path, e]));

    const autoUpgradeable: ConfigDiffEntry[] = [];
    const preservedCustomizations: ConfigDiffEntry[] = [];
    const conflicts: ConfigTemplateUpgradePlan['conflicts'] = [];

    const allPaths = new Set<string>([...customerMap.keys(), ...templateMap.keys()]);
    for (const p of Array.from(allPaths).sort()) {
      const cDiff = customerMap.get(p);
      const tDiff = templateMap.get(p);
      if (tDiff && !cDiff) {
        autoUpgradeable.push(tDiff);
      } else if (cDiff && !tDiff) {
        preservedCustomizations.push(cDiff);
      } else if (cDiff && tDiff) {
        if (canonicalJsonStringify(cDiff.after) === canonicalJsonStringify(tDiff.after)) {
          // Both changed to the exact same value
          continue;
        }
        conflicts.push({
          path: p,
          base: cDiff.before,
          customerValue: cDiff.after,
          templateValue: tDiff.after,
        });
      }
    }

    return {
      customerAssetId: customer.assetId,
      customerVersion: customer.currentVersion,
      templateAssetId: template.assetId,
      templateVersion: template.currentVersion,
      baseTemplateVersion: baseVersion,
      autoUpgradeable,
      preservedCustomizations,
      conflicts,
      requiresManualReview: conflicts.length > 0,
      requiresRevalidation: true,
      diff: {
        leftLabel: `客户当前 ${customer.name} (${customer.currentVersion})`,
        rightLabel: `模板目标 ${template.name} (${template.currentVersion})`,
        leftHash: customer.contentHash,
        rightHash: template.contentHash,
        identical: autoUpgradeable.length === 0 && conflicts.length === 0,
        entries: computeStructuredDiff(customer.content, template.content),
      },
    };
  }

  public applyTemplateUpgrade(
    customerAssetId: string,
    templateAssetId: string,
    options: {
      resolutions?: Record<string, 'keep_customer' | 'use_template'>;
      changeReason?: string;
      actor: { id: string; name: string };
    }
  ): { plan: ConfigTemplateUpgradePlan; asset: ConfigAsset; newVersion: ConfigAssetVersion } {
    const plan = this.planTemplateUpgrade(customerAssetId, templateAssetId);
    const resolutions = options.resolutions || {};
    const unresolved = plan.conflicts.filter((c) => !resolutions[c.path]);
    if (unresolved.length > 0) {
      throw httpErr(
        `升级存在 ${unresolved.length} 处冲突尚未确认处理策略，请先完成冲突裁决（keep_customer / use_template）`,
        409,
        { code: 'UPGRADE_CONFLICTS_UNRESOLVED', unresolved, plan }
      );
    }

    const customer = this.getAssetOrThrow(customerAssetId);
    const merged = sanitizeJsonInput<Record<string, unknown>>(customer.content);

    const setPath = (obj: Record<string, unknown>, pathExpr: string, val: unknown, remove = false) => {
      const parts = pathExpr.split('.').filter(Boolean);
      if (parts.length === 0) return;
      let cur: Record<string, unknown> = obj;
      for (let i = 0; i < parts.length - 1; i++) {
        const k = parts[i];
        if (!cur[k] || typeof cur[k] !== 'object' || Array.isArray(cur[k])) {
          if (remove) return;
          cur[k] = {};
        }
        cur = cur[k] as Record<string, unknown>;
      }
      const leaf = parts[parts.length - 1];
      if (remove) delete cur[leaf];
      else cur[leaf] = val;
    };

    // Apply auto-upgradeable template additions/updates
    for (const change of plan.autoUpgradeable) {
      if (change.kind === 'removed') setPath(merged, change.path, undefined, true);
      else setPath(merged, change.path, change.after, false);
    }

    // Apply explicit conflict resolutions
    for (const conflict of plan.conflicts) {
      const choice = resolutions[conflict.path];
      if (choice === 'use_template') {
        if (conflict.templateValue === undefined) setPath(merged, conflict.path, undefined, true);
        else setPath(merged, conflict.path, conflict.templateValue, false);
      }
    }

    const template = this.getAssetOrThrow(templateAssetId);
    const created = this.createNewVersion(
      customerAssetId,
      {
        content: merged,
        parameters: Array.from(
          new Map([...customer.parameters, ...template.parameters].map((p) => [p.key, p])).values()
        ),
        changeReason: options.changeReason || `基于模板「${template.name}」${template.currentVersion} 升级合并（保留客户专属配置）`,
      },
      options.actor
    );

    this.db.db
      .prepare('UPDATE config_assets SET origin_template_id = ?, origin_template_version = ? WHERE asset_id = ?')
      .run(template.assetId, template.currentVersion, customerAssetId);

    return {
      plan,
      asset: this.getAssetOrThrow(customerAssetId),
      newVersion: created.version,
    };
  }

  // ---- Idempotent Sync from Existing HAFlow Domain Tables ----

  public syncFromExistingDomain(actor: { id: string; name: string } = { id: 'system', name: 'system' }): {
    syncedCount: number;
    skippedCount: number;
    byType: Record<string, number>;
  } {
    let syncedCount = 0;
    let skippedCount = 0;
    const byType: Record<string, number> = {};
    const bump = (t: string) => { byType[t] = (byType[t] || 0) + 1; syncedCount += 1; };

    const upsertSynced = (params: {
      assetType: ConfigAssetType;
      assetKey: string;
      name: string;
      description: string;
      category: string;
      sourceTable: string;
      sourceRefId: string;
      content: Record<string, unknown>;
      compatibility?: ConfigCompatibilitySpec;
      tags?: string[];
      scopeTier?: ConfigAssetScopeTier;
    }) => {
      const existing = this.getAssetByKey('default', params.assetType, params.assetKey);
      if (existing) {
        skippedCount += 1;
        return existing;
      }
      const created = this.createAsset(
        {
          assetType: params.assetType,
          assetKey: params.assetKey,
          name: params.name,
          description: params.description,
          scopeTier: params.scopeTier || 'customer_specific',
          tenantKey: 'default',
          category: params.category,
          tags: params.tags || ['已同步'],
          compatibility: params.compatibility || {},
          sourceTable: params.sourceTable,
          sourceRefId: params.sourceRefId,
          content: params.content,
          changeReason: `从现有表 ${params.sourceTable} 自动纳入统一资产管理`,
        },
        actor
      );
      bump(params.assetType);
      return created;
    };

    const tableExists = (name: string) =>
      Boolean(this.db.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));

    // 1. Weaver E9 field mappings
    if (tableExists('weaver_oa_field_mappings')) {
      const rows = this.db.db.prepare('SELECT * FROM weaver_oa_field_mappings').all() as Record<string, unknown>[];
      for (const r of rows) {
        upsertSynced({
          assetType: 'field_mapping',
          assetKey: `e9-wf-${String(r.workflow_id)}`,
          name: String(r.workflow_name || `泛微 E9 流程映射 ${String(r.workflow_id)}`),
          description: `由泛微 E9 流程映射表同步（formId: ${String(r.form_id || '未填')}）`,
          category: '泛微 E9 集成',
          sourceTable: 'weaver_oa_field_mappings',
          sourceRefId: String(r.workflow_id),
          compatibility: { system: 'weaver_oa_e9', minSystemVersion: 'E9-1906' },
          tags: ['泛微E9', String(r.form_kind || 'generic')],
          content: {
            schemaVersion: '1.0',
            system: 'weaver_oa_e9',
            workflowId: String(r.workflow_id),
            workflowName: String(r.workflow_name || ''),
            formId: String(r.form_id || ''),
            isBill: String(r.is_bill || ''),
            formKind: String(r.form_kind || 'generic'),
            remarkFieldId: String(r.remark_field_id || 'remark'),
            fieldMap: safeJsonParse(r.field_map_json, {}),
            detailTables: safeJsonParse(r.detail_tables_json, {}),
            attachmentFieldIds: safeJsonParse(r.attachment_field_ids_json, []),
          },
        });
      }
    }

    // 2. Enterprise Custom Skills
    if (tableExists('enterprise_custom_skills')) {
      const rows = this.db.db.prepare('SELECT * FROM enterprise_custom_skills').all() as Record<string, unknown>[];
      for (const r of rows) {
        upsertSynced({
          assetType: 'skill',
          assetKey: `skill-${String(r.slug)}`,
          name: String(r.display_name || r.slug),
          description: String(r.description || ''),
          category: String(r.category || '企业技能'),
          sourceTable: 'enterprise_custom_skills',
          sourceRefId: String(r.id),
          tags: ['企业技能', String(r.execution_mode || '')].filter(Boolean),
          content: {
            schemaVersion: '1.0',
            skillName: `custom.${String(r.slug)}`,
            displayName: String(r.display_name || r.slug),
            category: String(r.category || '企业自定义'),
            executionMode: String(r.execution_mode || 'knowledge_evidence_check'),
            riskLevel: String(r.risk_level || 'standard'),
            requiresHumanApproval: Boolean(Number(r.requires_human_approval || 0)),
            inputFields: safeJsonParse(r.input_fields_json, []),
            boundBuckets: safeJsonParse(r.bound_buckets_json, []),
            boundRuleScenarios: safeJsonParse(r.bound_rule_scenarios_json, []),
            boundProfileKinds: safeJsonParse(r.bound_profile_kinds_json, []),
            boundTemplateId: r.bound_template_id ? String(r.bound_template_id) : null,
            instructions: String(r.instructions || ''),
            outputRequirements: String(r.output_requirements || ''),
            allowedRoleCodes: safeJsonParse(r.allowed_role_codes_json, []),
          },
        });
      }
    }

    // 3. Low-Code Workflows
    if (tableExists('workflows')) {
      const rows = this.db.db.prepare('SELECT * FROM workflows').all() as Record<string, unknown>[];
      for (const r of rows) {
        upsertSynced({
          assetType: 'workflow_template',
          assetKey: `wf-${String(r.id)}`,
          name: String(r.name),
          description: String(r.description || ''),
          category: '低代码工作流',
          sourceTable: 'workflows',
          sourceRefId: String(r.id),
          tags: ['工作流', String(r.trigger_type || 'webhook')],
          content: {
            schemaVersion: '1.0',
            triggerType: String(r.trigger_type || 'webhook'),
            sourceConnectorId: String(r.source_connector_id || ''),
            targetConnectorId: String(r.target_connector_id || ''),
            nodes: safeJsonParse(r.nodes_json, []),
            edges: safeJsonParse(r.edges_json, []),
          },
        });
      }
    }

    // 4. Agent Governance Policy
    if (tableExists('agent_governance_policies')) {
      const rows = this.db.db.prepare('SELECT * FROM agent_governance_policies').all() as Record<string, unknown>[];
      for (const r of rows) {
        upsertSynced({
          assetType: 'execution_policy',
          assetKey: `gov-policy-${String(r.id)}`,
          name: '企业 AI 执行与治理底线策略',
          description: String(r.governance_notes || '由 agent_governance_policies 同步'),
          category: '治理与策略',
          sourceTable: 'agent_governance_policies',
          sourceRefId: String(r.id),
          scopeTier: 'platform_common',
          tags: ['AI治理', 'Fail-Closed'],
          content: {
            schemaVersion: '1.0',
            failClosed: true,
            autoSubmitForbidden: true,
            requireHumanApprovalForHighRisk: Boolean(Number(r.require_human_approval_for_high_risk ?? 1)),
            approvalAmountThresholdWan: Number(r.approval_amount_threshold_wan ?? 50),
            maxAutonomousRounds: Number(r.max_autonomous_rounds ?? 3),
          },
        });
      }
    }

    return { syncedCount, skippedCount, byType };
  }

  // ---- Builtin Reusable Weaver E9 Templates (Local Template Library) ----

  public ensureBuiltinTemplates(): void {
    const actor = { id: 'system', name: 'system' };
    const existing = this.getAssetByKey('platform', 'process_config', 'e9-expense-payment-std');
    if (existing) return;

    const fieldMapTpl = this.createAsset(
      {
        assetType: 'field_mapping',
        assetKey: 'e9-expense-payment-fm-std',
        name: '泛微 E9 费用款项支付标准字段映射模板',
        description: '参数化字段映射模板，跨客户复用时只需重新绑定客户 E9 的物理字段编号（fieldXXXX）。',
        scopeTier: 'industry_template',
        tenantKey: 'platform',
        category: '泛微 E9 标准模板',
        tags: ['泛微E9', '费用付款', '字段映射', '模板'],
        compatibility: { system: 'weaver_oa_e9', minSystemVersion: 'E9-1906' },
        parameters: [
          { key: 'title_field', label: '单据标题字段', type: 'field', required: true, defaultValue: 'requestname' },
          { key: 'amount_field', label: '本次付款金额字段', type: 'field', required: true },
          { key: 'contract_amount_field', label: '合同总金额字段', type: 'field', required: true },
          { key: 'has_contract_field', label: '是否有合同字段', type: 'field', required: true },
          { key: 'payment_type_field', label: '付款类型字段', type: 'field', required: false },
          { key: 'remark_field', label: '付款备注字段', type: 'field', required: false },
        ],
        content: {
          schemaVersion: '1.0',
          system: 'weaver_oa_e9',
          formKind: 'expense_payment',
          remarkFieldId: 'remark',
          fieldMap: {
            title: '{{title_field}}',
            amount: '{{amount_field}}',
            contractAmountYuan: '{{contract_amount_field}}',
            hasContract: '{{has_contract_field}}',
            paymentType: '{{payment_type_field}}',
            paymentRemark: '{{remark_field}}',
          },
          fieldSpecs: {
            amount: { type: 'number', required: true, permission: 'view' },
            contractAmountYuan: { type: 'number', required: true, permission: 'view' },
            hasContract: { type: 'boolean', required: true, permission: 'view' },
          },
        },
        isTemplate: true,
        changeReason: '平台内置泛微 E9 费用款项支付标准字段映射模板 V1.0.0',
      },
      actor
    );

    const ruleBundleTpl = this.createAsset(
      {
        assetType: 'rule_bundle',
        assetKey: 'e9-expense-payment-rules-std',
        name: '泛微 E9 费用款项支付标准校验规则包',
        description: '含合同总额勾稽、审批阈值复核与付款备注检查；依赖标准费用付款字段映射。',
        scopeTier: 'industry_template',
        tenantKey: 'platform',
        category: '泛微 E9 标准模板',
        tags: ['泛微E9', '费用付款', '规则包', '模板'],
        compatibility: { system: 'weaver_oa_e9', minSystemVersion: 'E9-1906' },
        parameters: [
          { key: 'approval_threshold_yuan', label: '人工升级审批阈值（元）', type: 'number', required: true, defaultValue: 50000 },
        ],
        content: {
          schemaVersion: '1.0',
          formKind: 'expense_payment',
          conflictPolicy: 'fail_closed',
          rules: [
            {
              ruleCode: 'PAY_CONTRACT_CAP',
              label: '合同总额勾稽',
              severity: 'warning',
              requiredFields: ['hasContract', 'contractAmountYuan', 'amount'],
              params: { toleranceYuan: 0.01 },
            },
            {
              ruleCode: 'PARAM_APPROVAL_THRESHOLD',
              label: '客户审批阈值复核',
              severity: 'warning',
              requiredFields: ['amount'],
              params: { threshold: '{{approval_threshold_yuan}}' },
            },
          ],
          testCases: [
            {
              id: 'TC-PAY-OVER-CONTRACT',
              name: '超合同总额应触发警告',
              input: { hasContract: true, contractAmountYuan: 10000, historicalPaidYuan: 2000, currentPaymentYuan: 9000 },
              expectedStatus: 'needs_action',
              expectedCodes: ['PAY_CONTRACT_CAP'],
            },
            {
              id: 'TC-PAY-NORMAL',
              name: '合同内常规付款应通过',
              input: { hasContract: true, contractAmountYuan: 20000, historicalPaidYuan: 0, currentPaymentYuan: 5000, paymentType: '预付款' },
              expectedStatus: 'pass',
            },
          ],
        },
        isTemplate: true,
        changeReason: '平台内置泛微 E9 费用款项支付标准规则包 V1.0.0',
      },
      actor
    );

    const execPolicyTpl = this.createAsset(
      {
        assetType: 'execution_policy',
        assetKey: 'e9-readonly-copilot-policy-std',
        name: '泛微 E9 旁路只读副驾执行策略',
        description: '强制 Fail-Closed、禁止自动替人提交、高风险必须人工亲审。',
        scopeTier: 'platform_common',
        tenantKey: 'platform',
        category: '治理与策略',
        tags: ['Fail-Closed', '只读副驾', '平台通用'],
        content: {
          schemaVersion: '1.0',
          failClosed: true,
          autoSubmitForbidden: true,
          requireHumanApprovalForHighRisk: true,
          approvalAmountThresholdWan: 5,
          maxAutonomousRounds: 2,
        },
        isTemplate: true,
        changeReason: '平台内置旁路只读执行策略 V1.0.0',
      },
      actor
    );

    const kbPolicyTpl = this.createAsset(
      {
        assetType: 'knowledge_policy',
        assetKey: 'e9-expense-kb-policy-std',
        name: '费用与付款制度引用策略模板',
        description: '约束预审卡片仅引用现行有效制度，拦截废止版本。',
        scopeTier: 'industry_template',
        tenantKey: 'platform',
        category: '泛微 E9 标准模板',
        tags: ['制度溯源', '泛微E9'],
        parameters: [
          { key: 'policy_ref_name', label: '客户现行财务制度名称', type: 'policy_ref', required: true, defaultValue: '费用与付款管理办法' },
        ],
        content: {
          schemaVersion: '1.0',
          policyName: '{{policy_ref_name}}',
          policyVersion: 'current',
          requiredBuckets: ['制度与红线'],
          requiredScenarios: ['采购合同'],
          minEvidenceCount: 1,
          strictObsoleteGuard: true,
          fallbackMode: 'fail_closed',
        },
        isTemplate: true,
        changeReason: '平台内置制度引用策略模板 V1.0.0',
      },
      actor
    );

    const processTpl = this.createAsset(
      {
        assetType: 'process_config',
        assetKey: 'e9-expense-payment-std',
        name: '泛微 E9 费用款项支付标准交付模板',
        description: '面向泛微 E9 老客户的零侵入配置交付包模板：绑定字段映射、规则包、制度策略与执行护栏即可上线。',
        scopeTier: 'industry_template',
        tenantKey: 'platform',
        category: '泛微 E9 标准模板',
        tags: ['泛微E9', '费用付款', '标准交付模板'],
        compatibility: { system: 'weaver_oa_e9', minSystemVersion: 'E9-1906' },
        parameters: [
          { key: 'approval_threshold_yuan', label: '人工升级审批阈值（元）', type: 'number', required: true, defaultValue: 50000 },
          { key: 'policy_ref_name', label: '客户现行财务制度名称', type: 'policy_ref', required: true, defaultValue: '费用与付款管理办法' },
        ],
        content: {
          schemaVersion: '1.0',
          system: 'weaver_oa_e9',
          formKind: 'expense_payment',
          thresholds: { approvalThresholdYuan: '{{approval_threshold_yuan}}' },
          policyRef: '{{policy_ref_name}}',
          enabledRules: ['PAY_CONTRACT_CAP', 'PARAM_APPROVAL_THRESHOLD'],
        },
        isTemplate: true,
        changeReason: '平台内置泛微 E9 费用款项支付标准交付模板 V1.0.0',
      },
      actor
    );

    this.addDependency({ fromAssetId: ruleBundleTpl.assetId, toAssetId: fieldMapTpl.assetId, dependencyKind: 'field_mapping', required: true, notes: '校验规则依赖标准字段映射' });
    this.addDependency({ fromAssetId: processTpl.assetId, toAssetId: fieldMapTpl.assetId, dependencyKind: 'field_mapping', required: true, notes: '流程配置依赖字段映射' });
    this.addDependency({ fromAssetId: processTpl.assetId, toAssetId: ruleBundleTpl.assetId, dependencyKind: 'rule_source', required: true, notes: '流程配置依赖业务规则包' });
    this.addDependency({ fromAssetId: processTpl.assetId, toAssetId: execPolicyTpl.assetId, dependencyKind: 'policy_guard', required: true, notes: '强制只读副驾与 Fail-Closed' });
    this.addDependency({ fromAssetId: processTpl.assetId, toAssetId: kbPolicyTpl.assetId, dependencyKind: 'knowledge_ref', required: true, notes: '制度条款溯源引用' });

    // Validate & publish built-in templates into local template library
    for (const a of [fieldMapTpl, ruleBundleTpl, execPolicyTpl, kbPolicyTpl, processTpl]) {
      const val = this.validateAsset(a.assetId, { actor, targetEnv: 'staging' });
      if (val.passed) {
        this.publishAsset(a.assetId, { validationRunId: val.runId }, actor);
      }
    }

    this.exportPackage(
      {
        packageKey: 'weaver-e9-expense-payment-kit',
        name: '泛微 E9 费用款项支付标准配置包',
        description: '开箱即用的跨客户复用配置包（含流程模板、参数化字段映射、业务规则包、执行护栏与制度策略）。',
        version: 'v1.0.0',
        category: '泛微 E9 标准模板',
        tags: ['泛微E9', '费用付款', '开箱即用'],
        scopeTier: 'industry_template',
        rootAssetIds: [processTpl.assetId],
        mode: 'full_bundle',
        saveToLibrary: true,
      },
      actor
    );
  }
}

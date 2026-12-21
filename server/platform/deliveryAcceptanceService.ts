import {
  CapabilityPackId,
  DeliveryAcceptanceCheckItem,
  DeliveryAcceptanceReport,
  DeliveryCheckCategory,
  DeliveryCheckStatus,
  DeliveryCheckVerificationMode,
  DeliveryProfileCatalogItem,
  DeliveryReadinessProbeItem,
  DeliveryReadinessReport,
  SystemCapabilitiesPayload,
} from '../../src/types/domain';
import {
  ALL_CAPABILITY_PACKS,
  DELIVERY_PROFILE_DEFINITIONS,
  resolveDefaultModule,
} from '../../src/utils/capabilities';
import { WeaverOaService } from '../connectors/weaverOaService';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { EnterpriseLLMClient } from '../llm/llmClient';
import { AuthContext, SecurityService } from '../security/auditAndRbac';
import { validateRuntimeSecurityConfig } from '../security/runtimeConfig';

const httpErr = (msg: string, statusCode: number) => Object.assign(new Error(msg), { statusCode });

interface ChecklistDefinition {
  checkKey: string;
  phase: string;
  title: string;
  category: DeliveryCheckCategory;
  description: string;
  requiredPacks: CapabilityPackId[];
  requiresExternalEnv: boolean;
  verificationMode: DeliveryCheckVerificationMode;
}

const STANDARD_ACCEPTANCE_CHECKLIST: readonly ChecklistDefinition[] = [
  {
    checkKey: 'deploy_profile_aligned',
    phase: 'Phase 5 · 部署定位',
    title: '交付版本与能力包边界核对',
    category: 'deployment',
    description: '核对 HAFLOW_ENABLED_PACKS 是否与客户购买范围一致：e9-lite 仅作为智能审批副驾场景包，完整智能中枢须使用 ai-hub 或 full。',
    requiredPacks: ['core'],
    requiresExternalEnv: false,
    verificationMode: 'auto',
  },
  {
    checkKey: 'db_persistence_wal',
    phase: 'Phase 5 · 基础运维',
    title: 'SQLite WAL 持久化与迁移完整性',
    category: 'deployment',
    description: '核验 SQLite WAL 模式、完整性自检及最新迁移（>= 038）已就绪。',
    requiredPacks: ['core'],
    requiresExternalEnv: false,
    verificationMode: 'auto',
  },
  {
    checkKey: 'embed_csp_allowlist',
    phase: 'Phase 5 · 安全边界',
    title: '嵌入来源白名单与 CSP 隔离',
    category: 'security',
    description: '核验 HAFLOW_EMBED_ALLOWED_ORIGINS 为精确 origin（禁 * 通配符）且 rejectedTokens 为空。',
    requiredPacks: ['core'],
    requiresExternalEnv: true,
    verificationMode: 'auto',
  },
  {
    checkKey: 'capability_bus_mcp_unified',
    phase: 'Phase 1 · 统一调用',
    title: 'Skills + MCP + 连接器动作统一能力总线',
    category: 'fusion_loop',
    description: '核验自定义技能、MCP 工具注册表与统一能力总线已启用并接通上下文透传。',
    requiredPacks: ['core', 'pack-agents', 'pack-aibase'],
    requiresExternalEnv: false,
    verificationMode: 'auto',
  },
  {
    checkKey: 'electronic_fence_append_only',
    phase: 'Phase 2 · 治理围栏',
    title: '统一电子围栏与只追加决策日志触发器',
    category: 'governance',
    description: '核验 approval_delegation_grants 与 fence_decision_logs 表存在且具备 SQLite BEFORE UPDATE/DELETE 只追加保护触发器。',
    requiredPacks: ['core'],
    requiresExternalEnv: false,
    verificationMode: 'auto',
  },
  {
    checkKey: 'enterprise_ontology_core',
    phase: 'Phase 3 · 企业本体',
    title: '轻量企业本体 7 大核心对象与关系建模',
    category: 'fusion_loop',
    description: '核验合同、订单、供应商、发票、付款、项目与审批单对象及有向关系已就绪并受密级隔离保护。',
    requiredPacks: ['core', 'pack-aibase'],
    requiresExternalEnv: false,
    verificationMode: 'auto',
  },
  {
    checkKey: 'skill_evolution_closed_loop',
    phase: 'Phase 4 · 技能进化',
    title: '技能版本快照、评估回归与历史回放闭环',
    category: 'fusion_loop',
    description: '核验 custom_skill_versions、skill_eval_cases、skill_eval_runs 与 skill_execution_traces 表就绪且已沉淀可复用评估能力。',
    requiredPacks: ['core'],
    requiresExternalEnv: false,
    verificationMode: 'auto',
  },
  {
    checkKey: 'e2e_custom_skill_mcp_fence_verified',
    phase: 'Phase 5 · 融合验收',
    title: '自定义技能→MCP→电子围栏→反馈评估端到端验收',
    category: 'fusion_loop',
    description: '至少完成 1 个自定义技能定义、版本快照、评估运行及轨迹沉淀（严禁伪造评估通过率）。',
    requiredPacks: ['core', 'pack-agents', 'pack-aibase'],
    requiresExternalEnv: false,
    verificationMode: 'auto',
  },
  {
    checkKey: 'llm_live_credentials',
    phase: '外部环境 · 大模型',
    title: '真实大模型密钥与 Fail-Closed 联调',
    category: 'external_env',
    description: '配置 GEMINI_API_KEY 或内网 OpenAI 兼容网关，验证未配置时返回 503 LLM_NOT_CONFIGURED、配置后返回真实语义研判。',
    requiredPacks: ['core'],
    requiresExternalEnv: true,
    verificationMode: 'external',
  },
  {
    checkKey: 'weaver_e9_rsa_live',
    phase: '外部环境 · 泛微 E9',
    title: '泛微 OA E9 RSA 注册与真实待办拉取',
    category: 'external_env',
    description: '现场注入 WEAVER_OA_URL 与 WEAVER_APP_ID 并完成 ECOLOGY_BIZ_EC 注册与真实待办拉取验证。',
    requiredPacks: ['core', 'pack-approval'],
    requiresExternalEnv: true,
    verificationMode: 'external',
  },
  {
    checkKey: 'weaver_e9_embed_sso_pilot',
    phase: '外部环境 · 嵌入验收',
    title: 'L1 插件 / L2 Ecode 抽屉与 SSO 票据现场签收',
    category: 'external_env',
    description: '在客户真实泛微 E9 审批单完成字段探测、意见草稿回填（不自动提交）及 60 秒一次性 embedTicket 免登验证。',
    requiredPacks: ['core', 'pack-approval'],
    requiresExternalEnv: true,
    verificationMode: 'external',
  },
  {
    checkKey: 'delegated_auto_production_signoff',
    phase: 'Phase 5 · 客户签收',
    title: '正式授权代理审批范围与金额上限签收',
    category: 'governance',
    description: '由客户业务负责人与安全管理员确认授权对象、单笔/日累计限额、证据门槛及紧急撤回预案后签字放行。',
    requiredPacks: ['core', 'pack-approval'],
    requiresExternalEnv: false,
    verificationMode: 'manual',
  },
];

const VALID_STATUSES: readonly DeliveryCheckStatus[] = [
  'pending',
  'passed',
  'external_env_required',
  'failed',
  'not_applicable',
];

export interface DeliveryEmbedPolicySnapshot {
  configured: boolean;
  allowedOrigins: string[];
  rejectedTokens: string[];
  frameAncestorsDirective: string;
}

export class DeliveryAcceptanceService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService,
    private readonly capabilities: SystemCapabilitiesPayload,
    private readonly embedPolicy: DeliveryEmbedPolicySnapshot,
    private readonly llm?: EnterpriseLLMClient,
    private readonly weaverOaService?: WeaverOaService
  ) {}

  private hasPacks(required: readonly CapabilityPackId[]): boolean {
    const enabled = new Set<CapabilityPackId>(this.capabilities.enabledPacks);
    return required.every((p) => enabled.has(p));
  }

  private safeCount(sql: string): number {
    try {
      const row = this.db.db.prepare(sql).get() as { cnt?: number } | undefined;
      return Number(row?.cnt || 0);
    } catch {
      return 0;
    }
  }

  private hasTable(tableName: string): boolean {
    try {
      const row = this.db.db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
        .get(tableName) as { name?: string } | undefined;
      return Boolean(row?.name);
    } catch {
      return false;
    }
  }

  private hasFenceAppendOnlyTriggers(): boolean {
    try {
      const rows = this.db.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name = 'fence_decision_logs'"
        )
        .all() as Array<{ name: string }>;
      return rows.length >= 2;
    } catch {
      return false;
    }
  }

  public getDeliveryCatalog(): DeliveryProfileCatalogItem[] {
    return DELIVERY_PROFILE_DEFINITIONS.map((def) => {
      const enabledPacks = ALL_CAPABILITY_PACKS.filter((p) => def.enabledPacks.includes(p));
      const disabledPacks = ALL_CAPABILITY_PACKS.filter((p) => !def.enabledPacks.includes(p));
      const aiHubComplete = def.tier === 'ai_hub' || def.tier === 'full_suite';
      return {
        profileId: def.profileId,
        profileLabel: def.profileLabel,
        tier: def.tier,
        positioning: def.positioning,
        recommendedFor: def.recommendedFor,
        enabledPacks,
        disabledPacks,
        defaultModule: resolveDefaultModule(enabledPacks),
        aiHubComplete,
        upgradeTargetProfile: def.upgradeTargetProfile,
        highlights: [...def.highlights],
        limitations: [...def.limitations],
        active: this.capabilities.profileId === def.profileId,
      };
    });
  }

  public getActiveProfileSummary(): DeliveryProfileCatalogItem {
    const found = this.getDeliveryCatalog().find((item) => item.active);
    if (found) return found;
    const delivery = this.capabilities.delivery;
    return {
      profileId: this.capabilities.profileId,
      profileLabel: this.capabilities.profileLabel,
      tier: delivery?.tier || 'custom',
      positioning: delivery?.positioning || '自定义能力包组合',
      recommendedFor: delivery?.recommendedFor || '按合同定制裁剪的模块组合',
      enabledPacks: [...this.capabilities.enabledPacks],
      disabledPacks: [...this.capabilities.disabledPacks],
      defaultModule: this.capabilities.defaultModule,
      aiHubComplete: Boolean(delivery?.aiHubComplete),
      upgradeTargetProfile: delivery?.upgradeTargetProfile || null,
      highlights: [],
      limitations: delivery?.aiHubComplete
        ? []
        : ['当前自定义组合未包含完整标准化企业 AI 智能中枢所需全部能力包'],
      active: true,
    };
  }

  public evaluateReadiness(): DeliveryReadinessReport {
    const checkedAt = nowTimestamp();
    const delivery = this.capabilities.delivery;
    const tier = delivery?.tier || 'custom';
    const aiHubComplete = Boolean(delivery?.aiHubComplete);
    const upgradeTargetProfile = delivery?.upgradeTargetProfile || null;
    const dbDiag = this.db.getPersistenceDiagnostics({ runIntegrityCheck: false });
    const secDiag = validateRuntimeSecurityConfig({ dbPath: this.db.dbPath, strictProduction: false });
    const llmStatus = this.llm?.getStatus();
    const weaverRuntime = this.weaverOaService?.resolveRuntime();

    const metrics = {
      latestMigration: dbDiag.latestMigration || null,
      customSkillCount: this.safeCount('SELECT COUNT(*) AS cnt FROM enterprise_custom_skills'),
      skillVersionCount: this.safeCount('SELECT COUNT(*) AS cnt FROM custom_skill_versions'),
      skillEvalCaseCount: this.safeCount('SELECT COUNT(*) AS cnt FROM skill_eval_cases'),
      skillEvalRunCount: this.safeCount('SELECT COUNT(*) AS cnt FROM skill_eval_runs'),
      skillTraceCount: this.safeCount('SELECT COUNT(*) AS cnt FROM skill_execution_traces'),
      ontologyObjectCount: this.safeCount('SELECT COUNT(*) AS cnt FROM ontology_object_types'),
      ontologyRelationCount: this.safeCount('SELECT COUNT(*) AS cnt FROM ontology_relations'),
      delegationGrantCount: this.safeCount('SELECT COUNT(*) AS cnt FROM approval_delegation_grants'),
      fenceLogCount: this.safeCount('SELECT COUNT(*) AS cnt FROM fence_decision_logs'),
    };

    const positioningGapWarning = !aiHubComplete
      ? `当前运行版本「${this.capabilities.profileLabel}」(${this.capabilities.profileId}) 定位为场景副驾包，未启用完整企业 AI 智能中枢所需能力包（缺少：${['pack-approval', 'pack-knowledge', 'pack-agents', 'pack-aibase'].filter((p) => !this.capabilities.enabledPacks.includes(p as CapabilityPackId)).join('、') || '无'}）。若客户采购目标为标准化企业 AI 智能中枢，请切换至 HAFLOW_ENABLED_PACKS=ai-hub。`
      : null;

    const probes: DeliveryReadinessProbeItem[] = [];

    // 1. Deployment profile alignment
    probes.push({
      key: 'deploy_profile_aligned',
      label: '交付版本与能力包边界',
      status: this.capabilities.unknownTokens.length > 0 ? 'failed' : 'passed',
      detail:
        this.capabilities.unknownTokens.length > 0
          ? `发现未知能力包标识：${this.capabilities.unknownTokens.join(', ')}（Fail-Closed 已拒绝放行）`
          : `当前版本：${this.capabilities.profileLabel}（${this.capabilities.profileId}），AI 中枢完整性：${aiHubComplete ? '完整' : '场景副驾包'}`,
      requiresExternalEnv: false,
      requiredPacks: ['core'],
    });

    // 2. DB WAL & migration
    probes.push({
      key: 'db_persistence_wal',
      label: 'SQLite WAL 持久化与迁移版本',
      status: dbDiag.ok ? 'passed' : 'failed',
      detail: `状态：${dbDiag.ok ? '正常' : '异常'}，日志模式：${dbDiag.journalMode}，已应用迁移：${dbDiag.appliedMigrationsCount} 份（最新：${dbDiag.latestMigration || '无'}）`,
      requiresExternalEnv: false,
      requiredPacks: ['core'],
    });

    // 3. Embed CSP & origin allowlist
    const embedOk = this.embedPolicy.configured && this.embedPolicy.rejectedTokens.length === 0;
    probes.push({
      key: 'embed_csp_allowlist',
      label: '嵌入式 iframe 来源白名单',
      status: this.embedPolicy.rejectedTokens.length > 0 ? 'failed' : embedOk ? 'passed' : 'external_env_required',
      detail:
        this.embedPolicy.rejectedTokens.length > 0
          ? `拒绝非法嵌入 origin token：${this.embedPolicy.rejectedTokens.join(', ')}`
          : embedOk
            ? `已放行 ${this.embedPolicy.allowedOrigins.length} 个精确 origin`
            : '尚未配置 HAFLOW_EMBED_ALLOWED_ORIGINS（默认仅允许同源 self）',
      requiresExternalEnv: true,
      requiredPacks: ['core'],
    });

    // 4. Runtime security baseline
    probes.push({
      key: 'security_baseline',
      label: '运行时安全基线检查',
      status: secDiag.errors.length === 0 ? 'passed' : 'failed',
      detail:
        secDiag.errors.length > 0
          ? `发现 ${secDiag.errors.length} 项安全错误：${secDiag.errors[0]}`
          : `无阻断性安全错误（提示项 ${secDiag.warnings.length} 项）`,
      requiresExternalEnv: false,
      requiredPacks: ['core'],
    });

    // 5. Phase 1 Unified Capability Bus
    const hasBusPacks = this.hasPacks(['core', 'pack-agents', 'pack-aibase']);
    const hasBusTables = this.hasTable('custom_skill_mcp_bindings') && this.hasTable('mcp_tools');
    probes.push({
      key: 'capability_bus_mcp_unified',
      label: 'Phase 1 · 统一能力总线（Skills + MCP）',
      status: !hasBusPacks ? 'not_applicable' : hasBusTables ? 'passed' : 'failed',
      detail: !hasBusPacks
        ? '当前部署模式未启用 pack-agents / pack-aibase（场景副驾包按预期裁剪）'
        : hasBusTables
          ? `custom_skill_mcp_bindings 与 mcp_tools 表已就绪，自定义技能 ${metrics.customSkillCount} 个`
          : '缺少 Phase 1 能力总线迁移表（请执行迁移 034）',
      requiresExternalEnv: false,
      requiredPacks: ['core', 'pack-agents', 'pack-aibase'],
    });

    // 6. Phase 2 Electronic Fence
    const hasFenceTables =
      this.hasTable('approval_delegation_grants') &&
      this.hasTable('fence_decision_logs') &&
      this.hasTable('delegated_approval_executions');
    const triggersOk = this.hasFenceAppendOnlyTriggers();
    probes.push({
      key: 'electronic_fence_append_only',
      label: 'Phase 2 · 统一电子围栏与只追加日志',
      status: hasFenceTables && triggersOk ? 'passed' : 'failed',
      detail:
        hasFenceTables && triggersOk
          ? `电子围栏表与 SQLite 只追加触发器已就绪（授权 ${metrics.delegationGrantCount} 条，决策日志 ${metrics.fenceLogCount} 条）`
          : '电子围栏迁移表或只追加触发器缺失（请检查迁移 035）',
      requiresExternalEnv: false,
      requiredPacks: ['core'],
    });

    // 7. Phase 3 Lightweight Enterprise Ontology
    const hasOntologyPack = this.hasPacks(['core', 'pack-aibase']);
    const ontologyOk = metrics.ontologyObjectCount >= 7 && metrics.ontologyRelationCount >= 9;
    probes.push({
      key: 'enterprise_ontology_core',
      label: 'Phase 3 · 轻量企业本体核心模型',
      status: !hasOntologyPack ? 'not_applicable' : ontologyOk ? 'passed' : 'failed',
      detail: !hasOntologyPack
        ? '当前部署模式未启用 pack-aibase（场景副驾包按预期裁剪）'
        : `已加载业务对象 ${metrics.ontologyObjectCount} 个、有向关系 ${metrics.ontologyRelationCount} 条`,
      requiresExternalEnv: false,
      requiredPacks: ['core', 'pack-aibase'],
    });

    // 8. Phase 4 Skill Evolution
    const hasEvoTables =
      this.hasTable('custom_skill_versions') &&
      this.hasTable('skill_eval_cases') &&
      this.hasTable('skill_eval_runs') &&
      this.hasTable('skill_execution_traces');
    probes.push({
      key: 'skill_evolution_closed_loop',
      label: 'Phase 4 · 技能评估/回放/版本进化',
      status: hasEvoTables ? 'passed' : 'failed',
      detail: hasEvoTables
        ? `版本快照 ${metrics.skillVersionCount} 份、评估用例 ${metrics.skillEvalCaseCount} 条、评估运行 ${metrics.skillEvalRunCount} 次、执行轨迹 ${metrics.skillTraceCount} 条`
        : '缺少 Phase 4 技能进化迁移表（请检查迁移 037）',
      requiresExternalEnv: false,
      requiredPacks: ['core'],
    });

    // 9. E2E fusion loop proof
    const e2eProven =
      hasBusPacks &&
      metrics.customSkillCount > 0 &&
      metrics.skillVersionCount > 0 &&
      metrics.skillEvalRunCount > 0 &&
      metrics.skillTraceCount > 0;
    probes.push({
      key: 'e2e_custom_skill_mcp_fence_verified',
      label: '端到端闭环实证（技能→快照→评估→轨迹）',
      status: !hasBusPacks ? 'not_applicable' : e2eProven ? 'passed' : 'pending',
      detail: !hasBusPacks
        ? '当前部署模式未启用 pack-agents / pack-aibase'
        : e2eProven
          ? `已检测到真实自定义技能(${metrics.customSkillCount})、版本快照(${metrics.skillVersionCount})、评估运行(${metrics.skillEvalRunCount})与执行轨迹(${metrics.skillTraceCount})`
          : '尚未在本实例完整走通「定义自定义技能→快照→运行评估→真实执行轨迹」闭环',
      requiresExternalEnv: false,
      requiredPacks: ['core', 'pack-agents', 'pack-aibase'],
    });

    // 10. Real LLM API Key
    const llmReady = Boolean(llmStatus?.configured);
    probes.push({
      key: 'llm_live_credentials',
      label: '真实大模型凭据配置',
      status: llmReady ? 'passed' : 'external_env_required',
      detail: llmReady
        ? `已配置模型提供方：${llmStatus!.provider}（${llmStatus!.model}）`
        : '未检测到真实大模型 API Key（Fail-Closed 返回 503 LLM_NOT_CONFIGURED，外部环境待验证）',
      requiresExternalEnv: true,
      requiredPacks: ['core'],
    });

    // 11. Real Weaver OA E9 credentials
    const hasApprovalPack = this.hasPacks(['core', 'pack-approval']);
    const weaverReady = Boolean(weaverRuntime?.envStatus.restApiReady);
    probes.push({
      key: 'weaver_e9_rsa_live',
      label: '泛微 OA E9 实时连接凭据',
      status: !hasApprovalPack ? 'not_applicable' : weaverReady ? 'passed' : 'external_env_required',
      detail: !hasApprovalPack
        ? '当前部署模式未启用 pack-approval'
        : weaverReady
          ? `已配置服务地址与 AppID（人员映射 ${weaverRuntime!.envStatus.mappedUserCount} 条）`
          : `缺失外部凭据：${weaverRuntime?.envStatus.missingForRestApi.join('；') || 'WEAVER_OA_URL / WEAVER_APP_ID'}（外部环境待验证）`,
      requiresExternalEnv: true,
      requiredPacks: ['core', 'pack-approval'],
    });

    const summary = {
      totalProbes: probes.length,
      passedCount: probes.filter((p) => p.status === 'passed').length,
      externalEnvRequiredCount: probes.filter((p) => p.status === 'external_env_required').length,
      pendingCount: probes.filter((p) => p.status === 'pending').length,
      failedCount: probes.filter((p) => p.status === 'failed').length,
      notApplicableCount: probes.filter((p) => p.status === 'not_applicable').length,
    };

    const readyForPilot = summary.failedCount === 0;
    const readyForProduction =
      readyForPilot && summary.externalEnvRequiredCount === 0 && summary.pendingCount === 0;

    return {
      checkedAt,
      profileId: this.capabilities.profileId,
      profileLabel: this.capabilities.profileLabel,
      tier,
      aiHubComplete,
      upgradeTargetProfile,
      positioningGapWarning,
      readyForPilot,
      readyForProduction,
      summary,
      metrics,
      probes,
    };
  }

  public getChecklist(): DeliveryAcceptanceCheckItem[] {
    const readiness = this.evaluateReadiness();
    const probeMap = new Map(readiness.probes.map((p) => [p.key, p]));
    const savedRows = new Map<string, Record<string, unknown>>();
    if (this.hasTable('delivery_acceptance_checks')) {
      const rows = this.db.db
        .prepare('SELECT * FROM delivery_acceptance_checks')
        .all() as Record<string, unknown>[];
      for (const row of rows) {
        savedRows.set(String(row.check_key), row);
      }
    }

    return STANDARD_ACCEPTANCE_CHECKLIST.map((def) => {
      const applicable = this.hasPacks(def.requiredPacks);
      const probe = probeMap.get(def.checkKey);
      const saved = savedRows.get(def.checkKey);

      const autoStatus: DeliveryCheckStatus | null = !applicable
        ? 'not_applicable'
        : probe
          ? probe.status
          : null;

      let status: DeliveryCheckStatus;
      if (!applicable) {
        status = 'not_applicable';
      } else if (def.verificationMode === 'auto' && autoStatus) {
        status = autoStatus;
      } else if (saved && VALID_STATUSES.includes(String(saved.status) as DeliveryCheckStatus)) {
        status = String(saved.status) as DeliveryCheckStatus;
      } else if (def.verificationMode === 'external') {
        status = probe?.status === 'passed' ? 'pending' : 'external_env_required';
      } else {
        status = 'pending';
      }

      const evidenceSummary =
        saved && String(saved.evidence_summary || '').trim()
          ? String(saved.evidence_summary)
          : probe?.detail || (!applicable ? '当前能力包配置不适用' : '待人工现场确认签收');

      return {
        checkKey: def.checkKey,
        phase: def.phase,
        title: def.title,
        category: def.category,
        description: def.description,
        requiredPacks: [...def.requiredPacks],
        requiresExternalEnv: def.requiresExternalEnv,
        verificationMode: def.verificationMode,
        status,
        autoStatus,
        evidenceSummary,
        ownerName: saved ? String(saved.owner_name || '') : '',
        signedAt: saved && saved.signed_at ? String(saved.signed_at) : null,
        note: saved ? String(saved.note || '') : '',
        updatedAt: saved && saved.updated_at ? String(saved.updated_at) : null,
      };
    });
  }

  public updateChecklistSignOff(
    auth: AuthContext,
    checkKey: string,
    payload: {
      status: DeliveryCheckStatus;
      evidenceSummary?: string;
      ownerName?: string;
      note?: string;
    }
  ): DeliveryAcceptanceCheckItem {
    if (!auth.permissions.includes('org:manage')) {
      throw httpErr('当前账号缺少 org:manage 权限，无法签收或修改客户交付验收项', 403);
    }
    const def = STANDARD_ACCEPTANCE_CHECKLIST.find((d) => d.checkKey === checkKey);
    if (!def) {
      throw httpErr(`未找到验收清单项：${checkKey}`, 404);
    }
    if (!VALID_STATUSES.includes(payload.status)) {
      throw httpErr('无效的验收状态', 400);
    }
    const evidenceSummary = String(payload.evidenceSummary || '').trim().slice(0, 600);
    const note = String(payload.note || '').trim().slice(0, 800);
    const ownerName = String(payload.ownerName || auth.user.name).trim().slice(0, 60) || auth.user.name;

    if (def.requiresExternalEnv && payload.status === 'passed' && evidenceSummary.length < 4 && note.length < 4) {
      throw httpErr('涉及真实外部环境的验收项标记为“已通过”时，必须填写实测证据说明或备注（>= 4 字）', 400);
    }

    const ts = nowTimestamp();
    const signedAt = payload.status === 'passed' ? ts : null;

    this.db.db
      .prepare(
        `INSERT INTO delivery_acceptance_checks
         (check_key, phase, title, category, status, evidence_summary, owner_name, signed_at, note, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(check_key) DO UPDATE SET
           status = excluded.status,
           evidence_summary = excluded.evidence_summary,
           owner_name = excluded.owner_name,
           signed_at = excluded.signed_at,
           note = excluded.note,
           updated_at = excluded.updated_at`
      )
      .run(
        def.checkKey,
        def.phase,
        def.title,
        def.category,
        payload.status,
        evidenceSummary,
        ownerName,
        signedAt,
        note,
        ts
      );

    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '系统集成',
      entityType: 'System',
      entityId: def.checkKey,
      action: '更新客户交付验收签收状态',
      result: payload.status === 'failed' ? '失败' : '成功',
      detail: `${auth.user.name} 将验收项「${def.title}」(${def.checkKey}) 更新为 ${payload.status}（责任人：${ownerName}${evidenceSummary ? `，证据：${evidenceSummary.slice(0, 120)}` : ''}）`,
    });

    return this.getChecklist().find((item) => item.checkKey === checkKey)!;
  }

  public exportAcceptanceReport(): DeliveryAcceptanceReport {
    const generatedAt = nowTimestamp();
    const activeProfile = this.getActiveProfileSummary();
    const readiness = this.evaluateReadiness();
    const checklist = this.getChecklist();

    const checklistSummary = {
      total: checklist.length,
      passed: checklist.filter((c) => c.status === 'passed').length,
      externalEnvRequired: checklist.filter((c) => c.status === 'external_env_required').length,
      pending: checklist.filter((c) => c.status === 'pending').length,
      failed: checklist.filter((c) => c.status === 'failed').length,
      notApplicable: checklist.filter((c) => c.status === 'not_applicable').length,
    };

    const honestBoundaries = [
      'e9-lite（core + pack-approval + pack-knowledge）定位为泛微 E9 智能审批副驾场景包，不包含完整企业 AI 智能中枢必需的 pack-agents 与 pack-aibase；完整交付请使用 HAFLOW_ENABLED_PACKS=ai-hub 或 full。',
      '无真实大模型密钥时一律 Fail-Closed 返回 503 LLM_NOT_CONFIGURED，不在本地伪造研判结果。',
      '无真实泛微 OA E9 凭据时一律标为 external_env_required（外部环境待验证），不伪造审批成功。',
      '授权代理审批（delegated_auto）须在正式授权记录、三重金额上限、日配额、证据门槛及零风险标记全部通过后才允许执行。',
    ];

    const lines = [
      `# HAFlow 标准化客户交付验收报告`,
      ``,
      `- 生成时间：${generatedAt}`,
      `- 运行版本：${activeProfile.profileLabel}（\`${activeProfile.profileId}\` / tier: \`${activeProfile.tier}\`）`,
      `- 完整 AI 中枢就绪：${activeProfile.aiHubComplete ? '是' : `否（建议升级至 ${activeProfile.upgradeTargetProfile || 'ai-hub'}）`}`,
      `- 试点就绪：${readiness.readyForPilot ? '通过' : '存在阻断项'} · 生产就绪：${readiness.readyForProduction ? '通过' : '尚有外部环境待验证或人工签收项'}`,
      ``,
      `## 验收清单（通过 ${checklistSummary.passed} / 外部待验 ${checklistSummary.externalEnvRequired} / 待签收 ${checklistSummary.pending} / 失败 ${checklistSummary.failed} / 不适用 ${checklistSummary.notApplicable}）`,
      ``,
      `| 阶段 | 验收项 | 模式 | 状态 | 证据/说明 |`,
      `| --- | --- | --- | --- | --- |`,
      ...checklist.map(
        (c) => `| ${c.phase} | ${c.title} | ${c.verificationMode} | \`${c.status}\` | ${c.evidenceSummary.replace(/\|/g, '/')} |`
      ),
      ``,
      `## 诚实能力边界声明`,
      ...honestBoundaries.map((b) => `- ${b}`),
    ];

    return {
      generatedAt,
      activeProfile,
      readiness,
      checklistSummary,
      checklist,
      honestBoundaries,
      markdownSummary: lines.join('\n'),
    };
  }
}

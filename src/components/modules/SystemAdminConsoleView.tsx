import { ArrowRight, BookOpen, Bot, Building2, Database, Play, Plus, RefreshCw, ShieldAlert, ShieldCheck, SlidersHorizontal, Trash2 } from 'lucide-react';
import { FormEvent, Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { ApiRequestError, apiRequest, peekApiCache } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  ConnectorActionTemplate,
  CustomSkillExecutionMode,
  EnterpriseCustomSkill,
  EnterpriseSkillInfo,
  KnowledgeDocTemplate,
  PlatformAdminOverview,
} from '../../types/domain';
import { isRuleRelevantToScope } from '../../utils/agentRulesMatcher';
import { isPackEnabled } from '../../utils/capabilities';
import { useRefreshOnModuleReactivated } from '../../utils/moduleVisibility';
import { requestGuardedNavigation } from '../../utils/unsavedGuard';
import {
  btnDanger,
  btnPrimary,
  btnSecondary,
  Card,
  EmptyBox,
  HelpTip,
  KpiStrip,
  NoticeBar,
  SectionHeader,
} from '../shared/ui';
import type { AgentViewTab } from './AgentsView';
import { AiGovernancePanel } from './AiGovernancePanel';
import { BUILTIN_SKILL_GUIDES, BuiltinSkillGuideDialog } from './BuiltinSkillGuideDialog';
import type { IntegrationTab } from './IntegrationsView';
import { MailboxConfigPanel } from './MailboxConfigDialog';
import type { OrgTab } from './OrganizationView';
import { SkillSandboxDialog } from './SkillSandboxDialog';
import {
  customSkillToFormState,
  EMPTY_SKILL_FORM,
  SkillStudioDialog,
  SkillStudioFormState,
} from './SkillStudioDialog';

const LazyIntegrationsView = lazy(() => import('./IntegrationsView').then((m) => ({ default: m.IntegrationsView })));
const LazyOrganizationView = lazy(() => import('./OrganizationView').then((m) => ({ default: m.OrganizationView })));
const LazyAgentsView = lazy(() => import('./AgentsView').then((m) => ({ default: m.AgentsView })));
const LazyAiBaseM1Panel = lazy(() => import('./AiBaseM1Panel').then((m) => ({ default: m.AiBaseM1Panel })));
const LazyAiBaseM2Panel = lazy(() => import('./AiBaseM2Panel').then((m) => ({ default: m.AiBaseM2Panel })));
const LazyAiBaseM3Panel = lazy(() => import('./AiBaseM3Panel').then((m) => ({ default: m.AiBaseM3Panel })));
const LazyAiBaseM4Panel = lazy(() => import('./AiBaseM4Panel').then((m) => ({ default: m.AiBaseM4Panel })));
const LazyDelegationGrantsPanel = lazy(() => import('./DelegationGrantsPanel').then((m) => ({ default: m.DelegationGrantsPanel })));
const LazyEnterpriseOntologyPanel = lazy(() => import('./EnterpriseOntologyPanel').then((m) => ({ default: m.EnterpriseOntologyPanel })));
const LazySkillEvolutionPanel = lazy(() => import('./SkillEvolutionPanel').then((m) => ({ default: m.SkillEvolutionPanel })));
const LazyDeliveryAcceptancePanel = lazy(() => import('./DeliveryAcceptancePanel').then((m) => ({ default: m.DeliveryAcceptancePanel })));
const LazyConfigAssetsPanel = lazy(() => import('./ConfigAssetsPanel').then((m) => ({ default: m.ConfigAssetsPanel })));

type PrimaryDomain = 'overview' | 'ai' | 'integrations' | 'organization';
type AiSubTab =
  | 'skills'
  | 'skill_evolution'
  | 'config_assets'
  | 'governance'
  | 'delegation_fence'
  | 'enterprise_ontology'
  | 'ai_base_m1'
  | 'ai_base_m2'
  | 'ai_base_m3'
  | 'ai_base_m4'
  | 'agent_dispatch'
  | 'agent_rules'
  | 'delivery_acceptance';

interface LiveDbStatus {
  dbPath?: string;
  journalMode?: string;
  integrity?: string;
  latestBackup?: string | null;
}

const EXECUTION_MODE_LABELS: Record<CustomSkillExecutionMode, string> = {
  knowledge_evidence_check: '知识与规则核验',
  llm_grounded_analysis: '大模型循证研判',
  connector_action_query: '连接器实时取数',
  template_drafting: '零幻觉模板起草',
  proposed_action_guard: '高风险审批提案',
};

const PRIMARY_DOMAINS: ReadonlyArray<{ id: PrimaryDomain; label: string }> = [
  { id: 'overview', label: '平台总览' },
  { id: 'ai', label: 'AI 能力与治理' },
  { id: 'integrations', label: '连接器与集成' },
  { id: 'organization', label: '组织与权限' },
];

function SubTabButton({
  active,
  label,
  count,
  onClick,
}: {
  active: boolean;
  label: string;
  count?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`px-3 py-1.5 rounded-md text-[13px] transition-colors whitespace-nowrap shrink-0 tabular-nums cursor-pointer ${
        active
          ? 'bg-white text-[#0D306F] font-semibold border border-[#C6D8EE] shadow-2xs'
          : 'text-[#465B78] font-medium border border-transparent hover:text-[#0F2544] hover:bg-white/60'
      }`}
    >
      {label}
      {count !== undefined ? ` (${count})` : ''}
    </button>
  );
}

export function SystemAdminConsoleView() {
  const navigate = useAppStore((s) => s.navigate);
  const pushSubViewBack = useAppStore((s) => s.pushSubViewBack);
  const clearSubViewBack = useAppStore((s) => s.clearSubViewBack);
  const setPendingGoalPrompt = useAppStore((s) => s.setPendingGoalPrompt);
  const permissions = useAppStore((s) => s.permissions);
  const sources = useAppStore((s) => s.sources);
  const workflows = useAppStore((s) => s.workflows);
  const transactions = useAppStore((s) => s.transactions);
  const executions = useAppStore((s) => s.executions);
  const agentDistilledRules = useAppStore((s) => s.agentDistilledRules);
  const users = useAppStore((s) => s.users);
  const roles = useAppStore((s) => s.roles);
  const departments = useAppStore((s) => s.departments);
  const events = useAppStore((s) => s.events);
  const capabilities = useAppStore((s) => s.capabilities);
  const enabledPacks = capabilities.enabledPacks;
  const refreshBootstrap = useAppStore((s) => s.refreshBootstrap);
  const agentsPackEnabled = isPackEnabled(enabledPacks, 'pack-agents');
  const approvalPackEnabled = isPackEnabled(enabledPacks, 'pack-approval');
  const knowledgePackEnabled = isPackEnabled(enabledPacks, 'pack-knowledge');
  const tasksPackEnabled = isPackEnabled(enabledPacks, 'pack-tasks');
  const aiBasePackEnabled = isPackEnabled(enabledPacks, 'pack-aibase');
  const connectorTabsEnabled = agentsPackEnabled || approvalPackEnabled;
  const integrationsTabEnabled = connectorTabsEnabled || tasksPackEnabled;
  const canManage = permissions.includes('org:manage');

  const visibleDomains = useMemo(
    () => PRIMARY_DOMAINS.filter((item) => item.id !== 'integrations' || integrationsTabEnabled),
    [integrationsTabEnabled]
  );

  const [domain, setDomain] = useState<PrimaryDomain>('overview');
  const [aiTab, setAiTab] = useState<AiSubTab>(agentsPackEnabled ? 'skills' : 'governance');
  const [integrationTab, setIntegrationTab] = useState<IntegrationTab | 'mailboxes'>(
    connectorTabsEnabled ? 'connectors' : 'mailboxes'
  );
  const [mailboxCount, setMailboxCount] = useState<number>(0);
  const [detailConnectorId, setDetailConnectorId] = useState<string | null>(null);
  const [orgTab, setOrgTab] = useState<OrgTab>('directory');

  useEffect(() => {
    if (domain === 'integrations' && !integrationsTabEnabled) {
      setDomain('overview');
    } else if (domain === 'integrations' && integrationTab === 'mailboxes' && !tasksPackEnabled && connectorTabsEnabled) {
      setIntegrationTab('connectors');
    } else if (domain === 'integrations' && integrationTab !== 'mailboxes' && !connectorTabsEnabled && tasksPackEnabled) {
      setIntegrationTab('mailboxes');
    }
  }, [domain, integrationsTabEnabled, integrationTab, tasksPackEnabled, connectorTabsEnabled]);

  useEffect(() => {
    const isAgentTab =
      aiTab === 'skills' ||
      aiTab === 'skill_evolution' ||
      aiTab === 'agent_dispatch' ||
      aiTab === 'agent_rules';
    const isAiBaseTab = aiTab.startsWith('ai_base_') || aiTab === 'enterprise_ontology';
    if (isAgentTab && !agentsPackEnabled) setAiTab('governance');
    else if (isAiBaseTab && !aiBasePackEnabled) setAiTab(agentsPackEnabled ? 'skills' : 'governance');
    else if (aiTab === 'delegation_fence' && !approvalPackEnabled) setAiTab('governance');
  }, [aiTab, agentsPackEnabled, aiBasePackEnabled, approvalPackEnabled]);

  const initOv = peekApiCache<PlatformAdminOverview>('/admin/platform/overview');
  const initSk = agentsPackEnabled
    ? peekApiCache<{ catalog: EnterpriseSkillInfo[]; customSkills: EnterpriseCustomSkill[] }>('/admin/platform/skills')
    : null;
  const initTpl = agentsPackEnabled
    ? peekApiCache<{ items?: ConnectorActionTemplate[] }>('/admin/platform/action-templates')
    : null;
  const initDocs = knowledgePackEnabled
    ? peekApiCache<{ templates?: KnowledgeDocTemplate[] }>('/knowledge/templates?includeObsolete=false')
    : null;
  const initDb = canManage ? peekApiCache<LiveDbStatus>('/admin/db/status') : null;
  const hasWarmInit = Boolean(initOv && (!agentsPackEnabled || initSk));

  const [loading, setLoading] = useState(!hasWarmInit);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [overview, setOverview] = useState<PlatformAdminOverview | null>(() => initOv);
  const [dbStatus, setDbStatus] = useState<LiveDbStatus | null>(() => initDb);
  const [dbBusy, setDbBusy] = useState(false);
  const [catalog, setCatalog] = useState<EnterpriseSkillInfo[]>(() => initSk?.catalog || []);
  const [customSkills, setCustomSkills] = useState<EnterpriseCustomSkill[]>(() => initSk?.customSkills || []);
  const [actionTemplates, setActionTemplates] = useState<ConnectorActionTemplate[]>(() =>
    Array.isArray(initTpl?.items) ? initTpl.items : []
  );
  const [docTemplates, setDocTemplates] = useState<KnowledgeDocTemplate[]>(() =>
    Array.isArray(initDocs?.templates) ? initDocs.templates : []
  );
  const [govRefreshTick, setGovRefreshTick] = useState(0);
  const [skillModalOpen, setSkillModalOpen] = useState(false);
  const [skillModalError, setSkillModalError] = useState<string | null>(null);
  const [skillForm, setSkillForm] = useState<SkillStudioFormState>(EMPTY_SKILL_FORM);
  const [sandboxSkill, setSandboxSkill] = useState<EnterpriseSkillInfo | null>(null);
  const [guideSkill, setGuideSkill] = useState<EnterpriseSkillInfo | null>(null);

  const activeRuleCount = useMemo(
    () => agentDistilledRules.filter((r) => r.status === '已发布生效' && isRuleRelevantToScope(r, 'scheduler')).length,
    [agentDistilledRules]
  );

  useEffect(() => {
    if (domain === 'overview') {
      clearSubViewBack('admincenter');
    }
  }, [domain, clearSubViewBack]);

  const jumpFromOverview = useCallback(
    (_label: string, action: () => void) => {
      pushSubViewBack('admincenter', '平台总览', () => setDomain('overview'));
      action();
    },
    [pushSubViewBack]
  );

  const goToIntegration = useCallback((sub: IntegrationTab, connectorId: string | null = null) => {
    const apply = () => {
      setDomain('integrations');
      setIntegrationTab(sub);
      setDetailConnectorId(connectorId);
    };
    if (domain === 'integrations' && (sub !== integrationTab || connectorId !== detailConnectorId)) {
      requestGuardedNavigation(apply, '切换连接器配置页面');
      return;
    }
    apply();
  }, [domain, integrationTab, detailConnectorId]);

  const openWeaverConnector = useCallback(() => {
    const weaver = sources.find(
      (s) => s.id.includes('weaver') || s.name.includes('泛微') || s.vendor.includes('泛微')
    );
    goToIntegration('connectors', weaver?.id ?? null);
  }, [sources, goToIntegration]);

  const loadAll = useCallback(async (opts?: { silent?: boolean }) => {
    const hasWarm = Boolean(
      peekApiCache('/admin/platform/overview') && (!agentsPackEnabled || peekApiCache('/admin/platform/skills'))
    );
    if (!opts?.silent && !hasWarm) setLoading(true);
    try {
      const [ov, sk, tpl, docs, db, mbs] = await Promise.all([
        apiRequest<PlatformAdminOverview>('/admin/platform/overview'),
        agentsPackEnabled
          ? apiRequest<{ catalog: EnterpriseSkillInfo[]; customSkills: EnterpriseCustomSkill[] }>('/admin/platform/skills')
          : Promise.resolve({ catalog: [] as EnterpriseSkillInfo[], customSkills: [] as EnterpriseCustomSkill[] }),
        agentsPackEnabled
          ? apiRequest<{ items?: ConnectorActionTemplate[] }>('/admin/platform/action-templates').catch(() => ({ items: [] }))
          : Promise.resolve({ items: [] as ConnectorActionTemplate[] }),
        knowledgePackEnabled
          ? apiRequest<{ templates?: KnowledgeDocTemplate[] }>('/knowledge/templates?includeObsolete=false').catch(() => ({ templates: [] }))
          : Promise.resolve({ templates: [] as KnowledgeDocTemplate[] }),
        canManage
          ? apiRequest<LiveDbStatus>('/admin/db/status').catch(() => null)
          : Promise.resolve<LiveDbStatus | null>(null),
        tasksPackEnabled
          ? apiRequest<{ mailboxes?: unknown[] }>('/mailboxes').catch(() => null)
          : Promise.resolve<{ mailboxes?: unknown[] } | null>(null),
      ]);
      setOverview(ov);
      setCatalog(sk.catalog || []);
      setCustomSkills(sk.customSkills || []);
      setActionTemplates(Array.isArray(tpl.items) ? tpl.items : []);
      setDocTemplates(Array.isArray(docs.templates) ? docs.templates : []);
      if (db) setDbStatus(db);
      if (mbs && Array.isArray(mbs.mailboxes)) setMailboxCount(mbs.mailboxes.length);
    } catch (err) {
      if (!opts?.silent) setNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '加载系统管理台失败' });
    } finally {
      setLoading(false);
    }
  }, [canManage, agentsPackEnabled, knowledgePackEnabled, tasksPackEnabled]);

  useEffect(() => {
    void loadAll({ silent: hasWarmInit });
    // Warm nested admin lazy tabs only for enabled capability packs
    if (integrationsTabEnabled) void import('./IntegrationsView').catch(() => {});
    void import('./OrganizationView').catch(() => {});
    if (agentsPackEnabled) void import('./AgentsView').catch(() => {});
  }, [loadAll, hasWarmInit, integrationsTabEnabled, agentsPackEnabled]);

  useRefreshOnModuleReactivated(() => {
    void loadAll({ silent: true });
  });

  const handleDbBackup = async () => {
    if (!canManage || dbBusy) return;
    setDbBusy(true);
    try {
      const res = await apiRequest<{ backupFile?: string; filePath?: string }>('/admin/db/backup', {
        method: 'POST',
        body: {},
      });
      setNotice({
        type: 'success',
        text: `SQLite 在线热备份已完成：${res.backupFile || res.filePath || '已生成校验备份'}`,
      });
      const freshDb = await apiRequest<LiveDbStatus>('/admin/db/status').catch(() => null);
      if (freshDb) setDbStatus(freshDb);
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : '在线热备份失败' });
    } finally {
      setDbBusy(false);
    }
  };

  const saveSkill = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('save_skill');
    try {
      const cleanInputFields = skillForm.inputFields
        .map((f) => ({
          key: f.key.trim().replace(/[^a-zA-Z0-9_]/g, ''),
          label: f.label.trim(),
          required: Boolean(f.required),
          placeholder: f.placeholder?.trim() || undefined,
        }))
        .filter((f) => f.key && f.label);

      const path = skillForm.id ? `/admin/platform/skills/${skillForm.id}` : '/admin/platform/skills';
      await apiRequest(path, {
        method: skillForm.id ? 'PATCH' : 'POST',
        body: {
          slug: skillForm.slug.trim() || undefined,
          displayName: skillForm.displayName.trim(),
          version: skillForm.version.trim() || 'v1.0',
          category: skillForm.category,
          description: skillForm.description.trim(),
          executionMode: skillForm.executionMode,
          riskLevel: skillForm.executionMode === 'proposed_action_guard' ? 'high' : skillForm.riskLevel,
          requiresHumanApproval:
            skillForm.executionMode === 'proposed_action_guard' ? true : skillForm.requiresHumanApproval,
          enabled: skillForm.enabled,
          inputFields: cleanInputFields,
          boundBuckets: skillForm.boundBuckets,
          boundRuleScenarios: skillForm.boundRuleScenarios,
          boundProfileKinds: skillForm.boundProfileKinds,
          boundTemplateId: skillForm.boundTemplateId.trim() || null,
          boundActionTemplateIds: skillForm.boundActionTemplateIds,
          includeLedgerContext: skillForm.includeLedgerContext,
          instructions: skillForm.instructions.trim(),
          outputRequirements: skillForm.outputRequirements.trim(),
          allowedRoleCodes: skillForm.allowedRoleCodes,
          departmentId: skillForm.departmentId.trim() || null,
        },
      });
      setSkillModalError(null);
      setSkillModalOpen(false);
      setNotice({
        type: 'success',
        text: skillForm.id ? '企业自定义技能已更新' : '企业自定义技能已创建并注册到智能体技能池',
      });
      await loadAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存技能失败';
      setSkillModalError(msg);
      setNotice({ type: 'error', text: msg });
    } finally {
      setBusy(null);
    }
  };

  const deleteSkill = async (id: string) => {
    setBusy(`del_${id}`);
    try {
      await apiRequest(`/admin/platform/skills/${id}`, { method: 'DELETE' });
      setNotice({ type: 'success', text: '已删除企业自定义技能' });
      await loadAll();
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : '删除失败' });
    } finally {
      setBusy(null);
    }
  };

  const sandboxCustomDetail = sandboxSkill
    ? customSkills.find((c) => c.skillName === sandboxSkill.name)
    : undefined;

  const agentInnerTab: AgentViewTab | null =
    aiTab === 'agent_dispatch' ? 'dispatch' : aiTab === 'agent_rules' ? 'rules' : null;

  return (
    <div className="space-y-4">
      <Card className="overflow-hidden">
        <div className="px-5 pt-4 pb-0 space-y-3">
          <SectionHeader
            title="系统管理与配置中心"
            subtitle="按平台总览、AI 能力治理、连接器集成与组织权限四层主域清晰管理"
            icon={<SlidersHorizontal className="w-5 h-5 text-[#21569E] shrink-0" />}
            actions={
              <button
                type="button"
                disabled={loading}
                onClick={() => {
                  void loadAll();
                  setGovRefreshTick((n) => n + 1);
                }}
                className={`${btnSecondary} whitespace-nowrap shrink-0`}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                刷新
              </button>
            }
          />

          <nav
            aria-label="系统管理一级导航"
            className="flex items-center gap-6 overflow-x-auto border-b border-[#DCE5F2] -mx-5 px-5"
          >
            {visibleDomains.map((item) => {
              const active = domain === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (item.id === domain) return;
                    requestGuardedNavigation(() => setDomain(item.id), `切换到「${item.label}」`);
                  }}
                  className={`relative pb-2.5 pt-1 text-[14px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'text-[#0D306F] font-semibold'
                      : 'text-[#465B78] font-medium hover:text-[#0D306F]'
                  }`}
                >
                  {item.label}
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 bottom-0 h-[2.5px] rounded-t bg-[#21569E]"
                    />
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {domain === 'ai' && (
          <div
            aria-label="AI 能力与治理二级导航"
            className="bg-[#F4F7FB] px-5 py-2.5 flex flex-wrap items-center gap-1.5"
          >
            {agentsPackEnabled && (
              <>
                <SubTabButton active={aiTab === 'skills'} label="企业技能工厂" count={catalog.length} onClick={() => setAiTab('skills')} />
                <SubTabButton active={aiTab === 'skill_evolution'} label="技能评估与进化" onClick={() => setAiTab('skill_evolution')} />
              </>
            )}
            <SubTabButton active={aiTab === 'governance'} label="AI 治理底线" onClick={() => setAiTab('governance')} />
            {approvalPackEnabled && (
              <SubTabButton active={aiTab === 'delegation_fence'} label="授权代理与电子围栏" onClick={() => setAiTab('delegation_fence')} />
            )}
            {aiBasePackEnabled && (
              <>
                <SubTabButton active={aiTab === 'enterprise_ontology'} label="轻量企业业务对象与关系目录" onClick={() => setAiTab('enterprise_ontology')} />
                <SubTabButton active={aiTab === 'ai_base_m1'} label="AI 底座与端侧赋能 (M1)" onClick={() => setAiTab('ai_base_m1')} />
                <SubTabButton active={aiTab === 'ai_base_m2'} label="计算沙箱与语义/C-S 试点 (M2)" onClick={() => setAiTab('ai_base_m2')} />
                <SubTabButton active={aiTab === 'ai_base_m3'} label="多租户与可观测/交付 (M3)" onClick={() => setAiTab('ai_base_m3')} />
                <SubTabButton active={aiTab === 'ai_base_m4'} label="老系统适配器与受控壳 (M4)" onClick={() => setAiTab('ai_base_m4')} />
              </>
            )}
            <SubTabButton active={aiTab === 'config_assets'} label="配置资产与复用" onClick={() => setAiTab('config_assets')} />
            <SubTabButton active={aiTab === 'delivery_acceptance'} label="交付验收清单" onClick={() => setAiTab('delivery_acceptance')} />
            {agentsPackEnabled && (
              <>
                <span aria-hidden="true" className="h-4 w-px bg-[#CBD8EA] mx-1 hidden sm:inline-block" />
                <SubTabButton active={aiTab === 'agent_dispatch'} label="智能体调度与执行" count={executions.length} onClick={() => setAiTab('agent_dispatch')} />
                <SubTabButton active={aiTab === 'agent_rules'} label="护栏规则学习" count={activeRuleCount} onClick={() => setAiTab('agent_rules')} />
              </>
            )}
          </div>
        )}

        {domain === 'integrations' && integrationsTabEnabled && (
          <div
            aria-label="连接器与集成二级导航"
            className="bg-[#F4F7FB] px-5 py-2.5 flex flex-wrap items-center gap-1.5"
          >
            {connectorTabsEnabled && (
              <SubTabButton
                active={integrationTab === 'connectors'}
                label="外部系统"
                count={sources.length}
                onClick={() => {
                  const apply = () => {
                    setIntegrationTab('connectors');
                    setDetailConnectorId(null);
                  };
                  if (integrationTab !== 'connectors' || detailConnectorId !== null) {
                    requestGuardedNavigation(apply, '返回「外部系统」');
                  }
                }}
              />
            )}
            {tasksPackEnabled && (
              <SubTabButton
                active={integrationTab === 'mailboxes'}
                label="邮箱配置"
                count={mailboxCount}
                onClick={() => {
                  if (integrationTab === 'mailboxes') return;
                  requestGuardedNavigation(() => {
                    setIntegrationTab('mailboxes');
                    setDetailConnectorId(null);
                  }, '切换到「邮箱配置」');
                }}
              />
            )}
            {agentsPackEnabled && (
              <>
                <SubTabButton
                  active={integrationTab === 'action_templates'}
                  label="动作模板库"
                  count={actionTemplates.length}
                  onClick={() => {
                    if (integrationTab === 'action_templates') return;
                    requestGuardedNavigation(() => setIntegrationTab('action_templates'), '切换到「动作模板库」');
                  }}
                />
                <SubTabButton
                  active={integrationTab === 'workflows'}
                  label="低代码工作流"
                  count={workflows.length}
                  onClick={() => {
                    if (integrationTab === 'workflows') return;
                    requestGuardedNavigation(() => setIntegrationTab('workflows'), '切换到「低代码工作流」');
                  }}
                />
                <SubTabButton
                  active={integrationTab === 'transactions'}
                  label="跨系统事务"
                  count={transactions.length}
                  onClick={() => {
                    if (integrationTab === 'transactions') return;
                    requestGuardedNavigation(() => setIntegrationTab('transactions'), '切换到「跨系统事务」');
                  }}
                />
              </>
            )}
          </div>
        )}

        {domain === 'organization' && (
          <div
            aria-label="组织与权限二级导航"
            className="bg-[#F4F7FB] px-5 py-2.5 flex flex-wrap items-center gap-1.5"
          >
            <SubTabButton active={orgTab === 'directory'} label="组织与成员" count={users.length} onClick={() => setOrgTab('directory')} />
            <SubTabButton active={orgTab === 'roles'} label="角色与权限" count={roles.length} onClick={() => setOrgTab('roles')} />
            <SubTabButton active={orgTab === 'governance'} label="权限诊断与委托" onClick={() => setOrgTab('governance')} />
            <SubTabButton active={orgTab === 'directory_sync'} label="目录同步与 SSO" onClick={() => setOrgTab('directory_sync')} />
            <SubTabButton active={orgTab === 'audit'} label="审计日志" count={events.length} onClick={() => setOrgTab('audit')} />
          </div>
        )}
      </Card>

      <NoticeBar notice={notice} onClose={() => setNotice(null)} />

      {domain === 'overview' && overview && (
        <div className="space-y-4">
          <KpiStrip
            items={[
              {
                label: '部署模式',
                value: capabilities.isLite ? 'Lite 精简' : '全量企业',
                sub: `${capabilities.enabledPacks.length}/${capabilities.packs.length} 能力包`,
              },
              ...(agentsPackEnabled
                ? [
                    {
                      label: '已授权技能',
                      value: overview.skills.builtinCount + overview.skills.customEnabledCount,
                      sub: `自定义 ${overview.skills.customTotalCount}`,
                      onClick: () =>
                        jumpFromOverview('已授权技能', () => {
                          setDomain('ai');
                          setAiTab('skills');
                        }),
                    },
                  ]
                : []),
              ...(integrationsTabEnabled
                ? [
                    {
                      label: '已接连接器',
                      value: `${overview.connectors.liveConfiguredCount}/${overview.connectors.totalCount}`,
                      onClick: () => jumpFromOverview('已接连接器', () => goToIntegration('connectors')),
                    },
                  ]
                : []),
              ...(knowledgePackEnabled
                ? [
                    {
                      label: '知识文档',
                      value: overview.knowledge.activeDocumentCount,
                      onClick: () => navigate('knowledge'),
                    },
                    {
                      label: '审查规则',
                      value: overview.knowledge.activeRuleCount,
                      onClick: () => navigate('knowledge'),
                    },
                  ]
                : []),
            ]}
          />

          <Card className="p-4 space-y-3 text-[13px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-[#0D306F]">当前运行能力包与部署模式</div>
                <div className="text-xs text-[#697D9B] mt-0.5">
                  当前配置：<span className="font-medium text-[#0F2544]">{capabilities.profileLabel}</span>
                  <span className="mx-1.5 text-[#CBD8EA]">|</span>
                  环境变量 <code className="font-mono text-[11.5px] bg-[#F4F7FB] border border-[#DCE5F2] px-1.5 py-0.5 rounded">HAFLOW_ENABLED_PACKS={capabilities.profileId === 'full' ? 'full' : capabilities.profileId === 'custom' ? capabilities.enabledPacks.join(',') : capabilities.profileId}</code>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`text-xs font-semibold px-2 py-0.5 rounded border ${
                    capabilities.isLite
                      ? 'bg-[#EEF4FB] border-[#C7D9F1] text-[#174A8D]'
                      : 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]'
                  }`}
                >
                  {capabilities.isLite ? '按需裁剪模式（未启用模块已在服务端 404 门禁拦截）' : '全量模块已启用'}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    jumpFromOverview('查看交付分层与验收清单', () => {
                      setDomain('ai');
                      setAiTab('delivery_acceptance');
                    })
                  }
                  className={btnSecondary}
                >
                  查看交付分层与验收清单
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            {capabilities.unknownTokens.length > 0 && (
              <div className="px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
                检测到未识别的能力包标识（已安全忽略）：{capabilities.unknownTokens.join(', ')}
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
              {capabilities.packs.map((pack) => (
                <div
                  key={pack.id}
                  className={`p-3 rounded-lg border space-y-1 ${
                    pack.enabled ? 'bg-[#F7FAFE] border-[#C7D9F1]' : 'bg-[#F8FAFC] border-[#E2E8F0] opacity-70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#0F2544] truncate">{pack.name}</span>
                    <span
                      className={`text-[11px] font-semibold px-1.5 py-0.5 rounded shrink-0 ${
                        pack.enabled ? 'bg-[#E1ECFA] text-[#174A8D]' : 'bg-[#E2E8F0] text-[#475569]'
                      }`}
                    >
                      {pack.mandatory ? '必选底座' : pack.enabled ? '已启用' : '已裁剪'}
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-[#697D9B]">{pack.id}</div>
                  <p className="text-xs text-[#465B78] leading-relaxed">{pack.description}</p>
                </div>
              ))}
            </div>
          </Card>

          <Card className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-semibold text-[#0D306F]">企业权限与 AI 治理快速向导</div>
                <div className="text-xs text-[#697D9B] mt-0.5">
                  按企业合规落地的四步核心路径直达高频配置入口，降低管理员上手成本
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 text-[13px]">
              <button
                type="button"
                onClick={() =>
                  jumpFromOverview('1. 组织、兼职与外包隔离', () => {
                    setDomain('organization');
                    setOrgTab('directory');
                  })
                }
                className="relative text-left p-3.5 rounded-lg border border-[#DCE5F2] bg-[#F7FAFE] hover:border-[#87B0DF] hover:bg-[#EEF4FB] transition-colors space-y-1.5 cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2 text-[#0D306F] font-semibold">
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    <Building2 className="w-4 h-4 text-[#21569E] shrink-0" />
                    <span className="truncate">1. 组织、兼职与外包隔离</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 shrink-0">
                    <HelpTip
                      terms={['JML']}
                      title="1. 组织、兼职与外包隔离"
                      content="维护员工主/兼职部门、直属汇报上级与外包协作者隔离；调岗或离职时支持一键清权。"
                    />
                    <ArrowRight className="w-3.5 h-3.5 text-[#697D9B]" />
                  </span>
                </div>
                <p className="text-xs text-[#465B78] leading-relaxed">
                  维护主/兼职部门、直属上级与外包身份，调岗/离职一键清理衍生权限（JML）。
                </p>
              </button>

              <button
                type="button"
                onClick={() =>
                  jumpFromOverview('2. 作用域绑定与 SoD 互斥', () => {
                    setDomain('organization');
                    setOrgTab('governance');
                  })
                }
                className="relative text-left p-3.5 rounded-lg border border-[#DCE5F2] bg-[#F7FAFE] hover:border-[#87B0DF] hover:bg-[#EEF4FB] transition-colors space-y-1.5 cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2 text-[#0D306F] font-semibold">
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    <ShieldAlert className="w-4 h-4 text-[#21569E] shrink-0" />
                    <span className="truncate">2. 作用域绑定与 SoD 互斥</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 shrink-0">
                    <HelpTip
                      terms={['SoD', 'JIT']}
                      title="2. 作用域绑定与职责分离"
                      content="配置三员互斥及自定义角色/权限冲突组，支持按人绑定部门作用域并审批临时提权申请。"
                    />
                    <ArrowRight className="w-3.5 h-3.5 text-[#697D9B]" />
                  </span>
                </div>
                <p className="text-xs text-[#465B78] leading-relaxed">
                  配置三员互斥与自定义冲突组、按人绑定部门作用域、审批 JIT 临时提权申请。
                </p>
              </button>

              <button
                type="button"
                onClick={() =>
                  jumpFromOverview('3. 智能体 OBO 密级护栏', () => {
                    setDomain('ai');
                    setAiTab('governance');
                  })
                }
                className="relative text-left p-3.5 rounded-lg border border-[#DCE5F2] bg-[#F7FAFE] hover:border-[#87B0DF] hover:bg-[#EEF4FB] transition-colors space-y-1.5 cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2 text-[#0D306F] font-semibold">
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    <Bot className="w-4 h-4 text-[#21569E] shrink-0" />
                    <span className="truncate">3. 智能体 OBO 密级护栏</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 shrink-0">
                    <HelpTip
                      terms={['OBO', 'Kill-Switch']}
                      title="3. 智能体 OBO 密级护栏"
                      content="为各智能体设置密级封顶上限与调用人权限交集规则，并支持技能急停熔断与角色白名单。"
                    />
                    <ArrowRight className="w-3.5 h-3.5 text-[#697D9B]" />
                  </span>
                </div>
                <p className="text-xs text-[#465B78] leading-relaxed">
                  设置各智能体密级封顶与 OBO 调用人权限交集，配置技能急停与角色白名单。
                </p>
              </button>

              <button
                type="button"
                onClick={() =>
                  jumpFromOverview('4. 审计哈希链与防泄密导出', () => {
                    setDomain('organization');
                    setOrgTab('audit');
                  })
                }
                className="relative text-left p-3.5 rounded-lg border border-[#DCE5F2] bg-[#F7FAFE] hover:border-[#87B0DF] hover:bg-[#EEF4FB] transition-colors space-y-1.5 cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2 text-[#0D306F] font-semibold">
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    <ShieldCheck className="w-4 h-4 text-[#21569E] shrink-0" />
                    <span className="truncate">4. 审计哈希链与防泄密导出</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 shrink-0">
                    <HelpTip
                      terms={['CSV']}
                      title="4. 审计哈希链与防泄密导出"
                      content="核验数据库只追加审计日志的 SHA-256 哈希链防篡改状态，并带导出人溯源水印导出台账。"
                    />
                    <ArrowRight className="w-3.5 h-3.5 text-[#697D9B]" />
                  </span>
                </div>
                <p className="text-xs text-[#465B78] leading-relaxed">
                  核验只追加审计日志完整性，带防泄密追踪水印导出合规审计台账。
                </p>
              </button>
            </div>
          </Card>

          <Card className="p-4 space-y-3 text-[13px]">
            <div className="font-semibold text-[#0D306F]">系统就绪状态与底座运维</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="p-3.5 bg-[#F4F7FB] rounded-lg border border-[#DCE5F2] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-semibold text-[#0D306F]">大模型服务</div>
                  <div className="inline-flex items-center gap-1.5">
                    <span className={`text-[13px] font-medium ${overview.runtimeHealth.llmConfigured ? 'text-[#0D9478]' : 'text-amber-700'}`}>
                      {overview.runtimeHealth.llmConfigured ? '已就绪' : '待配置'}
                    </span>
                    <HelpTip
                      terms={['Fail-Closed', 'LLM', 'oMLX']}
                      title="大模型服务与安全兜底说明"
                      content="大模型密钥仅通过服务端环境变量注入；未配置密钥时严格 Fail-Closed 拦截，绝不伪造 AI 输出。"
                    />
                  </div>
                </div>
                <div className="text-[#465B78]">
                  {overview.runtimeHealth.llmConfigured
                    ? `${overview.runtimeHealth.llmProvider === 'openai_compatible' ? 'OpenAI 兼容网关' : 'Gemini'} · ${overview.runtimeHealth.llmModel || '已配置'}`
                    : '未检测到服务端大模型环境变量（Fail-Closed，所有 AI 能力已安全拦截）'}
                </div>
                <details className="pt-1 border-t border-[#DCE5F2] text-[13px]">
                  <summary className="cursor-pointer font-medium text-[#21569E] hover:text-[#174A8D] select-none">
                    如何配置大模型服务（服务端环境变量）
                  </summary>
                  <div className="mt-2 space-y-2 text-[#465B78] leading-relaxed">
                    <p>为保障密钥安全，大模型密钥仅通过服务端环境变量注入（不在前端表单或数据库保存明文）：</p>
                    <div className="p-2.5 rounded-md bg-white border border-[#DCE5F2] space-y-1 text-[13px] text-[#0F2544]">
                      <div className="font-medium text-[#0D306F]">方式一：Gemini（默认）</div>
                      <div className="font-mono text-xs">GEMINI_API_KEY=你的密钥（可选 LLM_MODEL）</div>
                      <div className="font-medium text-[#0D306F] pt-1">方式二：私有化 / OpenAI 兼容网关（OpenAI / OpenRouter / oMLX / Qwen / DeepSeek）</div>
                      <div className="font-mono text-xs">LLM_PROVIDER=openai_compatible</div>
                      <div className="font-mono text-xs">LLM_BASE_URL=https://你的网关地址/v1</div>
                      <div className="font-mono text-xs">LLM_MODEL=你的模型名称</div>
                      <div className="font-mono text-xs">LLM_API_KEY=你的网关密钥（本地 oMLX 无鉴权可留空）</div>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#697D9B]">写入部署环境变量或 .env 并重启服务后，点击右上角「刷新」即生效。</span>
                      <button
                        type="button"
                        onClick={() => {
                          const snippet =
                            '# 方式一：Gemini（默认）\nGEMINI_API_KEY=\n# LLM_MODEL=gemini-4-hydrogen\n\n# 方式二：私有化 / OpenAI 兼容网关（支持 OpenAI / OpenRouter / oMLX / DeepSeek / Qwen）\n# LLM_PROVIDER=openai_compatible\n# LLM_BASE_URL=http://127.0.0.1:8000/v1\n# LLM_MODEL=your-model-id\n# LLM_API_KEY=';
                          void navigator.clipboard?.writeText(snippet).then(() => {
                            setNotice({ type: 'success', text: '已复制大模型环境变量配置模板到剪贴板' });
                          });
                        }}
                        className={btnSecondary}
                      >
                        复制配置模板
                      </button>
                    </div>
                  </div>
                </details>
              </div>

              <div className="p-3.5 bg-[#F4F7FB] rounded-lg border border-[#DCE5F2] space-y-2 flex flex-col justify-between">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold text-[#0D306F]">数据库持久化与热备份</div>
                    <div className="inline-flex items-center gap-1.5">
                      <span className="text-[13px] font-medium text-[#0D9478]">
                        {dbStatus?.integrity || '正常'}
                      </span>
                      <HelpTip
                        terms={['SQLite', 'WAL']}
                        title="SQLite WAL 持久化模式说明"
                      />
                    </div>
                  </div>
                  <div className="text-[#465B78] tabular-nums">
                    SQLite {dbStatus?.journalMode?.toUpperCase() || 'WAL'} · 迁移版本 {overview.runtimeHealth.latestMigration || '最新'}
                  </div>
                  <div className="text-xs text-[#697D9B] font-mono truncate">
                    路径：{dbStatus?.dbPath || 'data/haflow.sqlite'} · 最近备份：{dbStatus?.latestBackup || '暂无记录'}
                  </div>
                </div>
                {canManage && (
                  <div className="pt-1 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={dbBusy}
                      onClick={() => void handleDbBackup()}
                      className={btnSecondary}
                    >
                      <Database className="w-3.5 h-3.5 text-[#21569E]" />
                      <span>{dbBusy ? '备份中...' : '立即执行在线热备份'}</span>
                      <HelpTip
                        title="SQLite WAL 在线热备份"
                        content="在不中断服务的前提下创建一致性数据库热备份文件，用于灾备与回滚保障。"
                      />
                    </button>
                  </div>
                )}
              </div>
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              {knowledgePackEnabled && (
                <button type="button" onClick={() => navigate('knowledge')} className={btnSecondary}>进入分类知识文档库</button>
              )}
              {agentsPackEnabled && (
                <button type="button" onClick={() => navigate('goalagent')} className={btnSecondary}>进入 AI 专项排查</button>
              )}
              {approvalPackEnabled && (
                <button type="button" onClick={() => navigate('approvalagent')} className={btnSecondary}>进入我的审批代理</button>
              )}
              {integrationsTabEnabled && (
                <button
                  type="button"
                  onClick={() => jumpFromOverview('配置泛微 OA 连接器', openWeaverConnector)}
                  className={btnSecondary}
                >
                  配置泛微 OA 连接器
                </button>
              )}
            </div>
          </Card>
        </div>
      )}

      {domain === 'ai' && aiTab === 'skills' && agentsPackEnabled && (() => {
        const builtinSkills = catalog.filter((s) => s.source !== 'custom');
        const customCatalogSkills = catalog.filter((s) => s.source === 'custom');

        return (
          <Card className="p-5 space-y-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="text-sm font-semibold text-[#0D306F] inline-flex items-center gap-1.5">
                  <span>企业受控技能池（{catalog.length}）</span>
                  <HelpTip
                    terms={['SOP', 'RBAC', 'SKILL.md']}
                    title="企业受控技能池说明"
                    content="上方为平台内置的 AI 底层工具箱，下方为企业自主编排的自定义技能；均受 RBAC 与急停策略管控。"
                  />
                </div>
                <div className="text-[12px] text-[#465B78]">
                  系统内置工具供 AI 自动调用；如需按本公司流程扩展专属能力，请在下方新建企业自定义技能。
                </div>
              </div>
              {canManage && (
                <button
                  type="button"
                  onClick={() => {
                    setSkillModalError(null);
                    setSkillForm(EMPTY_SKILL_FORM);
                    setSkillModalOpen(true);
                  }}
                  className={btnPrimary}
                >
                  <Plus className="w-4 h-4" />
                  <span>新建企业技能</span>
                  <HelpTip
                    invert
                    title="打开企业技能编排工坊"
                    content="零代码创建受控企业技能，支持入参契约、知识库/连接器绑定与 SKILL.md 导入导出。"
                  />
                </button>
              )}
            </div>

            <div className="rounded-lg border border-[#DCE5F2] bg-[#F4F7FB] px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1 text-[13px]">
                <div className="font-semibold text-[#0D306F]">为什么下面这 {builtinSkills.length} 个内置技能不能直接编辑？</div>
                <p className="text-[#465B78] leading-relaxed">
                  这 {builtinSkills.length} 个技能并不是设计给用户“点开手动操作”的表单，而是封装给「AI 智能体」自动调用的底层工具箱。平时直接到「AI 专项排查」用自然语言提问，AI 会自动挑选并串联调用它们；想调整审查规则、模板或停用权限，请到对应业务库或治理页设置。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button type="button" onClick={() => navigate('goalagent')} className={btnSecondary}>
                  <span>去「AI 专项排查」体验</span>
                  <ArrowRight className="w-3.5 h-3.5 text-[#21569E]" />
                </button>
                <button type="button" onClick={() => setAiTab('governance')} className={btnSecondary}>
                  <ShieldCheck className="w-3.5 h-3.5 text-[#21569E]" />
                  <span>去「AI 治理」控制开关</span>
                </button>
              </div>
            </div>

            {/* Section 1: Built-in AI Toolbox */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2 pb-1">
                <h3 className="text-[13px] font-semibold text-[#0D306F]">
                  一、系统内置工具箱（<span className="tabular-nums">{builtinSkills.length}</span>）
                </h3>
                <span className="text-[12px] text-[#697D9B]">
                  由 AI 自动调用 · 点击名称或「查看详情」了解触发场景与可调底料
                </span>
              </div>
              <div className="divide-y divide-[#E8EFF8] border-t border-b border-[#DCE5F2] text-[13px]">
                {builtinSkills.map((sk) => {
                  const guide = BUILTIN_SKILL_GUIDES[sk.name];
                  const metaParts = [
                    sk.name,
                    sk.category,
                    'AI 自动调用',
                    sk.requiresHumanApproval ? '需人工审批' : null,
                    sk.enabled === false ? '已在 AI 治理中停用' : null,
                  ].filter(Boolean);

                  return (
                    <div key={sk.name} className="py-3.5 flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <button
                          type="button"
                          onClick={() => setGuideSkill(sk)}
                          className="font-semibold text-[#0F2544] hover:text-[#21569E] text-left transition-colors cursor-pointer"
                        >
                          {sk.displayName}
                        </button>
                        <div className="text-[12px] text-[#697D9B] font-mono tabular-nums">
                          {metaParts.join(' · ')}
                        </div>
                        <div className="text-[#465B78] leading-relaxed">
                          {guide ? guide.oneLineRole : sk.description}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setGuideSkill(sk)}
                          className={btnSecondary}
                        >
                          <BookOpen className="w-3.5 h-3.5 text-[#21569E]" />
                          <span>查看详情</span>
                        </button>
                        {guide && (
                          <button
                            type="button"
                            onClick={() => {
                              if (guide.primaryTarget.prompt) {
                                setPendingGoalPrompt(guide.primaryTarget.prompt);
                              }
                              navigate(guide.primaryTarget.target);
                            }}
                            className={btnSecondary}
                          >
                            <span>{guide.primaryTarget.target === 'goalagent' ? '去提问试用' : guide.primaryTarget.target === 'knowledge' ? '去改规则底料' : '去页面使用'}</span>
                            <ArrowRight className="w-3.5 h-3.5 text-[#21569E]" />
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => setSandboxSkill(sk)}
                          className={btnSecondary}
                        >
                          <Play className="w-3.5 h-3.5 text-[#697D9B]" />
                          <span>沙箱试跑</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Section 2: Enterprise Custom Editable Skills */}
            <div className="space-y-2 pt-1">
              <div className="flex flex-wrap items-baseline justify-between gap-2 pb-1">
                <h3 className="text-[13px] font-semibold text-[#0D306F]">
                  二、企业自定义技能（<span className="tabular-nums">{customCatalogSkills.length}</span>）
                </h3>
                <span className="text-[12px] text-[#697D9B]">
                  支持五层编排、连接器绑定、SKILL.md 导入导出与随时编辑删除
                </span>
              </div>
              {customCatalogSkills.length === 0 ? (
                <EmptyBox
                  title="暂未创建企业自定义技能"
                  desc={`除了上方 ${builtinSkills.length} 项系统内置工具外，你可以按本公司制度、ERP 接口或标准模板编排可编辑的专属技能。`}
                  action={
                    canManage ? (
                      <button
                        type="button"
                        onClick={() => {
                          setSkillModalError(null);
                          setSkillForm(EMPTY_SKILL_FORM);
                          setSkillModalOpen(true);
                        }}
                        className={btnSecondary}
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>创建第一个企业技能</span>
                      </button>
                    ) : undefined
                  }
                />
              ) : (
                <div className="divide-y divide-[#E8EFF8] border-t border-b border-[#DCE5F2] text-[13px]">
                  {customCatalogSkills.map((sk) => {
                    const custom = customSkills.find((c) => c.skillName === sk.name);
                    const metaParts = [
                      sk.name,
                      sk.category,
                      `自定义 · ${sk.version || 'v1.0'}`,
                      custom ? EXECUTION_MODE_LABELS[custom.executionMode] : null,
                      custom && custom.inputFields.length > 0 ? `${custom.inputFields.length} 项入参` : null,
                      custom && custom.boundActionTemplateIds.length > 0
                        ? `已绑 ${custom.boundActionTemplateIds.length} 个外部工具`
                        : null,
                      sk.requiresHumanApproval ? '需人工审批' : null,
                      custom ? `累计运行 ${custom.runCount} 次` : null,
                      sk.enabled === false ? '已停用' : null,
                    ].filter(Boolean);

                    return (
                      <div key={sk.name} className="py-3.5 flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="font-semibold text-[#0F2544]">{sk.displayName}</div>
                          <div className="text-[12px] text-[#697D9B] font-mono tabular-nums">
                            {metaParts.join(' · ')}
                          </div>
                          <div className="text-[#465B78] leading-relaxed">{sk.description}</div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => setSandboxSkill(sk)}
                            className={btnSecondary}
                          >
                            <Play className="w-3.5 h-3.5 text-[#21569E]" />
                            <span>沙箱试跑</span>
                          </button>
                          {custom && canManage && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setSkillModalError(null);
                                  setSkillForm(customSkillToFormState(custom));
                                  setSkillModalOpen(true);
                                }}
                                className={btnSecondary}
                              >
                                编辑编排
                              </button>
                              <button
                                type="button"
                                disabled={busy !== null}
                                onClick={() => void deleteSkill(custom.id)}
                                className={btnDanger}
                                aria-label={`删除技能 ${custom.displayName}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <HelpTip
                                  tone="caution"
                                  title="注意 · 删除企业自定义技能"
                                  content="永久删除此自定义技能编排，删除后不可恢复并写入审计日志。"
                                />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </Card>
        );
      })()}

      {domain === 'ai' && aiTab === 'governance' && (
        <AiGovernancePanel
          canManage={canManage}
          refreshTrigger={govRefreshTick}
          onSuccess={(text) => setNotice({ type: 'success', text })}
          onError={(err) => setNotice({ type: 'error', text: err instanceof Error ? err.message : '操作失败' })}
          onPolicySaved={() => {
            void loadAll();
          }}
          onNavigateGoalAgent={() => navigate('goalagent')}
        />
      )}

      {domain === 'ai' && aiTab === 'ai_base_m1' && aiBasePackEnabled && (
        <Suspense fallback={<div className="p-6 text-sm text-[#465B78]">加载 AI 底座控制台...</div>}>
          <LazyAiBaseM1Panel
            canManage={canManage}
            onSuccess={(text) => setNotice({ type: 'success', text })}
            onError={(err) => setNotice({ type: 'error', text: err instanceof Error ? err.message : '操作失败' })}
          />
        </Suspense>
      )}

      {domain === 'ai' && aiTab === 'ai_base_m2' && aiBasePackEnabled && (
        <Suspense fallback={<div className="p-6 text-sm text-[#465B78]">加载 M2 计算沙箱与语义/C-S 控制台...</div>}>
          <LazyAiBaseM2Panel
            canManage={canManage}
            onSuccess={(text) => setNotice({ type: 'success', text })}
            onError={(err) => setNotice({ type: 'error', text: err instanceof Error ? err.message : '操作失败' })}
          />
        </Suspense>
      )}

      {domain === 'ai' && aiTab === 'ai_base_m3' && aiBasePackEnabled && (
        <Suspense fallback={<div className="p-6 text-sm text-[#465B78]">加载 M3 多租户治理与可观测/交付控制台...</div>}>
          <LazyAiBaseM3Panel
            canManage={canManage}
            onSuccess={(text) => setNotice({ type: 'success', text })}
            onError={(err) => setNotice({ type: 'error', text: err instanceof Error ? err.message : '操作失败' })}
          />
        </Suspense>
      )}

      {domain === 'ai' && aiTab === 'ai_base_m4' && aiBasePackEnabled && (
        <Suspense fallback={<div className="p-6 text-sm text-[#465B78]">加载 M4 老系统适配器与受控桌面浏览器壳控制台...</div>}>
          <LazyAiBaseM4Panel
            canManage={canManage}
            onSuccess={(text) => setNotice({ type: 'success', text })}
            onError={(err) => setNotice({ type: 'error', text: err instanceof Error ? err.message : '操作失败' })}
          />
        </Suspense>
      )}

      {domain === 'ai' && aiTab === 'delegation_fence' && approvalPackEnabled && (
        <Suspense fallback={<div className="p-6 text-sm text-[#465B78]">加载授权代理与电子围栏管理台...</div>}>
          <LazyDelegationGrantsPanel
            canManage={canManage}
            onSuccess={(text) => setNotice({ type: 'success', text })}
            onError={(err) => setNotice({ type: 'error', text: err instanceof Error ? err.message : '操作失败' })}
          />
        </Suspense>
      )}

      {domain === 'ai' && aiTab === 'enterprise_ontology' && aiBasePackEnabled && (
        <Suspense fallback={<div className="p-6 text-sm text-[#465B78]">加载轻量企业业务对象与关系目录...</div>}>
          <LazyEnterpriseOntologyPanel
            canManage={canManage}
            onSuccess={(text) => setNotice({ type: 'success', text })}
            onError={(err) => setNotice({ type: 'error', text: err instanceof Error ? err.message : '操作失败' })}
          />
        </Suspense>
      )}

      {domain === 'ai' && aiTab === 'skill_evolution' && agentsPackEnabled && (
        <Suspense fallback={<div className="p-6 text-sm text-[#465B78]">加载技能评估与进化工作台...</div>}>
          <LazySkillEvolutionPanel
            canManage={canManage}
            onSuccess={(text) => setNotice({ type: 'success', text })}
            onError={(err) => setNotice({ type: 'error', text: err instanceof Error ? err.message : '操作失败' })}
          />
        </Suspense>
      )}

      {domain === 'ai' && aiTab === 'config_assets' && (
        <Suspense fallback={<div className="p-6 text-sm text-[#465B78]">加载配置资产化与跨客户复用工作台...</div>}>
          <LazyConfigAssetsPanel
            canManage={canManage}
            onSuccess={(text) => setNotice({ type: 'success', text })}
            onError={(err) => setNotice({ type: 'error', text: err instanceof Error ? err.message : '操作失败' })}
          />
        </Suspense>
      )}

      {domain === 'ai' && aiTab === 'delivery_acceptance' && (
        <Suspense fallback={<div className="p-6 text-sm text-[#465B78]">加载交付验收签收清单...</div>}>
          <LazyDeliveryAcceptancePanel
            canManage={canManage}
            onSuccess={(text) => setNotice({ type: 'success', text })}
            onError={(err) => setNotice({ type: 'error', text: err instanceof Error ? err.message : '操作失败' })}
          />
        </Suspense>
      )}

      {domain === 'ai' && agentInnerTab && agentsPackEnabled && (
        <Suspense fallback={<div className="p-6 text-sm text-[#465B78]">加载中...</div>}>
          <LazyAgentsView
            embedded
            controlledTab={agentInnerTab}
            onTabChange={(t) => setAiTab(t === 'rules' ? 'agent_rules' : 'agent_dispatch')}
          />
        </Suspense>
      )}

      {domain === 'integrations' && integrationsTabEnabled && integrationTab === 'mailboxes' && tasksPackEnabled && (
        <MailboxConfigPanel
          embedded
          onMailboxesChanged={(count) => {
            if (typeof count === 'number') setMailboxCount(count);
            else void loadAll({ silent: true });
          }}
          onSignalsSynced={async () => {
            await refreshBootstrap();
          }}
        />
      )}

      {domain === 'integrations' && connectorTabsEnabled && integrationTab !== 'mailboxes' && (
        <Suspense fallback={<div className="p-6 text-sm text-[#465B78]">加载中...</div>}>
          <LazyIntegrationsView
            embedded
            controlledTab={integrationTab}
            onTabChange={(next) => {
              if (next === integrationTab) return;
              requestGuardedNavigation(() => {
                setIntegrationTab(next);
                if (next !== 'connectors') setDetailConnectorId(null);
              }, '切换集成页签');
            }}
            actionTemplates={actionTemplates}
            onRefreshTemplates={loadAll}
            detailConnectorId={detailConnectorId}
            onDetailConnectorChange={(nextId) => {
              if (nextId === detailConnectorId) return;
              requestGuardedNavigation(() => setDetailConnectorId(nextId), nextId ? '切换连接器' : '返回外部系统列表');
            }}
            onSuccess={(text) => setNotice({ type: 'success', text })}
            onError={(err) => setNotice({ type: 'error', text: err instanceof Error ? err.message : '操作失败' })}
          />
        </Suspense>
      )}

      {domain === 'organization' && (
        <Suspense fallback={<div className="p-6 text-sm text-[#465B78]">加载中...</div>}>
          <LazyOrganizationView
            embedded
            controlledTab={orgTab}
            onTabChange={setOrgTab}
          />
        </Suspense>
      )}

      <SkillStudioDialog
        open={skillModalOpen}
        onClose={() => {
          setSkillModalError(null);
          setSkillModalOpen(false);
        }}
        form={skillForm}
        onChange={setSkillForm}
        onSubmit={(e) => void saveSkill(e)}
        busy={busy === 'save_skill'}
        error={skillModalError}
        actionTemplates={actionTemplates}
        docTemplates={docTemplates}
        roles={roles}
        departments={departments}
        onNavigateActionTemplates={() => goToIntegration('action_templates')}
      />

      <SkillSandboxDialog
        open={Boolean(sandboxSkill)}
        onClose={() => setSandboxSkill(null)}
        skill={sandboxSkill}
        customDetail={sandboxCustomDetail}
        onRunCompleted={() => void loadAll()}
      />

      <BuiltinSkillGuideDialog
        open={Boolean(guideSkill)}
        skill={guideSkill}
        onClose={() => setGuideSkill(null)}
        onOpenSandbox={(sk) => setSandboxSkill(sk)}
        onNavigateModule={(mod, prompt) => {
          if (prompt) setPendingGoalPrompt(prompt);
          navigate(mod);
        }}
        onOpenGovernance={() => setAiTab('governance')}
      />
    </div>
  );
}

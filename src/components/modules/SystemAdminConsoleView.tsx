import { Play, Plus, RefreshCw, Save, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { FormEvent, Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  AgentGovernancePolicy,
  ConnectorActionTemplate,
  CustomSkillExecutionMode,
  EnterpriseCustomSkill,
  EnterpriseSkillInfo,
  PlatformAdminOverview,
} from '../../types/domain';
import { useRefreshOnModuleReactivated } from '../../utils/moduleVisibility';
import { NativeDialog } from '../shared/NativeDialog';
import {
  btnDanger,
  btnPrimary,
  btnSecondary,
  Card,
  Field,
  inputCls,
  KpiStrip,
  NoticeBar,
  SectionHeader,
  selectCls,
  TabStrip,
} from '../shared/ui';
import { ConnectorActionTemplatesPanel } from './ConnectorActionTemplatesPanel';
import { TencentMeetingConfigPanel } from './TencentMeetingConfigPanel';

const LazyIntegrationsView = lazy(() => import('./IntegrationsView').then((m) => ({ default: m.IntegrationsView })));
const LazyOrganizationView = lazy(() => import('./OrganizationView').then((m) => ({ default: m.OrganizationView })));
const LazyAgentsView = lazy(() => import('./AgentsView').then((m) => ({ default: m.AgentsView })));

type AdminSection = 'setup' | 'skills' | 'governance' | 'tencent_meeting' | 'action_templates' | 'channels' | 'agents' | 'organization';

const SKILL_CATEGORIES: EnterpriseCustomSkill['category'][] = ['企业自定义', '知识与档案', '跨系统核对', '合规与文书', '受控动作'];

const EXECUTION_MODE_OPTIONS: Array<{ value: CustomSkillExecutionMode; label: string }> = [
  { value: 'knowledge_evidence_check', label: '查企业知识、档案与审查规则' },
  { value: 'llm_grounded_analysis', label: '大模型结合企业知识研判（需配置大模型）' },
  { value: 'connector_action_query', label: '调用外部连接器动作模板取数' },
  { value: 'template_drafting', label: '基于标准模板零幻觉文书起草' },
  { value: 'proposed_action_guard', label: '高风险动作提案（强制人工审批）' },
];

const EMPTY_SKILL = {
  id: '',
  slug: '',
  displayName: '',
  category: '企业自定义' as EnterpriseCustomSkill['category'],
  description: '',
  executionMode: 'knowledge_evidence_check' as CustomSkillExecutionMode,
  instructions: '',
  outputRequirements: '',
  includeLedgerContext: true,
  boundActionTemplateIds: [] as string[],
  requiresHumanApproval: false,
  enabled: true,
};

export function SystemAdminConsoleView() {
  const navigate = useAppStore((s) => s.navigate);
  const permissions = useAppStore((s) => s.permissions);
  const sources = useAppStore((s) => s.sources);
  const canManage = permissions.includes('org:manage');

  const [section, setSection] = useState<AdminSection>('setup');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [overview, setOverview] = useState<PlatformAdminOverview | null>(null);
  const [catalog, setCatalog] = useState<EnterpriseSkillInfo[]>([]);
  const [customSkills, setCustomSkills] = useState<EnterpriseCustomSkill[]>([]);
  const [actionTemplates, setActionTemplates] = useState<ConnectorActionTemplate[]>([]);
  const [policy, setPolicy] = useState<AgentGovernancePolicy | null>(null);
  const [skillModalOpen, setSkillModalOpen] = useState(false);
  const [skillForm, setSkillForm] = useState(EMPTY_SKILL);
  const [testOutput, setTestOutput] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, sk, gov, tpl] = await Promise.all([
        apiRequest<PlatformAdminOverview>('/admin/platform/overview'),
        apiRequest<{ catalog: EnterpriseSkillInfo[]; customSkills: EnterpriseCustomSkill[] }>('/admin/platform/skills'),
        apiRequest<AgentGovernancePolicy>('/admin/platform/governance'),
        apiRequest<{ items?: ConnectorActionTemplate[] }>('/admin/platform/action-templates').catch(() => ({ items: [] })),
      ]);
      setOverview(ov);
      setCatalog(sk.catalog || []);
      setCustomSkills(sk.customSkills || []);
      setActionTemplates(Array.isArray(tpl.items) ? tpl.items : []);
      setPolicy(gov);
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '加载系统管理台失败' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useRefreshOnModuleReactivated(() => {
    void loadAll();
  });

  const saveSkill = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('save_skill');
    try {
      const path = skillForm.id ? `/admin/platform/skills/${skillForm.id}` : '/admin/platform/skills';
      await apiRequest(path, {
        method: skillForm.id ? 'PATCH' : 'POST',
        body: {
          slug: skillForm.slug.trim() || undefined,
          displayName: skillForm.displayName.trim(),
          category: skillForm.category,
          description: skillForm.description.trim(),
          executionMode: skillForm.executionMode,
          instructions: skillForm.instructions.trim(),
          outputRequirements: skillForm.outputRequirements.trim(),
          includeLedgerContext: skillForm.includeLedgerContext,
          boundActionTemplateIds: skillForm.boundActionTemplateIds,
          requiresHumanApproval: skillForm.requiresHumanApproval,
          enabled: skillForm.enabled,
          inputFields: [],
        },
      });
      setSkillModalOpen(false);
      setNotice({ type: 'success', text: skillForm.id ? '企业自定义技能已更新' : '企业自定义技能已创建并注册到智能体技能池' });
      await loadAll();
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : '保存技能失败' });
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

  const testSkill = async (skillName: string) => {
    setBusy(`test_${skillName}`);
    setTestOutput(null);
    try {
      const res = await apiRequest<{ status: string; summary: string; durationMs: number; evidenceCount?: number }>('/admin/platform/skills/test', {
        method: 'POST',
        body: { skillName, input: {} },
      });
      setTestOutput(`[${res.status} · ${res.durationMs}ms · 命中证据 ${res.evidenceCount ?? 0} 条] ${res.summary}`);
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : '沙箱测试失败' });
    } finally {
      setBusy(null);
    }
  };

  const saveGovernance = async (e: FormEvent) => {
    e.preventDefault();
    if (!policy) return;
    setBusy('save_gov');
    try {
      const updated = await apiRequest<AgentGovernancePolicy>('/admin/platform/governance', {
        method: 'PATCH',
        body: policy,
      });
      setPolicy(updated);
      setNotice({ type: 'success', text: '智能体治理策略已更新' });
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : '保存治理策略失败' });
    } finally {
      setBusy(null);
    }
  };

  const toggleBoundAction = (tplId: string) => {
    setSkillForm((prev) => ({
      ...prev,
      boundActionTemplateIds: prev.boundActionTemplateIds.includes(tplId)
        ? prev.boundActionTemplateIds.filter((id) => id !== tplId)
        : [...prev.boundActionTemplateIds, tplId],
    }));
  };

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-3">
        <SectionHeader
          title="系统管理与配置中心"
          subtitle="统一管理企业技能工厂、AI 治理边界、腾讯会议、连接器动作模板与组织权限"
          icon={<SlidersHorizontal className="w-5 h-5 text-[#21569E] shrink-0" />}
          actions={
            <button type="button" disabled={loading} onClick={() => void loadAll()} className={btnSecondary}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
          }
        />
        <TabStrip
          active={section}
          onChange={setSection}
          tabs={[
            { id: 'setup', label: '平台总览' },
            { id: 'skills', label: '企业技能工厂', count: catalog.length },
            { id: 'governance', label: 'AI 治理底线' },
            { id: 'tencent_meeting', label: '腾讯会议配置' },
            { id: 'action_templates', label: '动作模板', count: actionTemplates.length },
            { id: 'channels', label: '连接器与流程' },
            { id: 'agents', label: '智能体与规则' },
            { id: 'organization', label: '组织与权限' },
          ]}
        />
      </Card>

      <NoticeBar notice={notice} onClose={() => setNotice(null)} />

      {section === 'setup' && overview && (
        <div className="space-y-4">
          <KpiStrip
            items={[
              { label: '已授权技能', value: overview.skills.builtinCount + overview.skills.customEnabledCount, sub: `自定义 ${overview.skills.customTotalCount}` },
              { label: '已接连接器', value: `${overview.connectors.liveConfiguredCount}/${overview.connectors.totalCount}` },
              { label: '知识文档', value: overview.knowledge.activeDocumentCount },
              { label: '审查规则', value: overview.knowledge.activeRuleCount },
            ]}
          />
          <Card className="p-4 space-y-2.5 text-[13px]">
            <div className="font-semibold text-[#0D306F]">系统就绪状态</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <div className="p-3.5 bg-[#F4F7FB] rounded-lg border border-[#DCE5F2] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-semibold text-[#0D306F]">大模型服务</div>
                  <span className={`text-[13px] font-medium ${overview.runtimeHealth.llmConfigured ? 'text-[#0D9478]' : 'text-amber-700'}`}>
                    {overview.runtimeHealth.llmConfigured ? '已就绪' : '待配置'}
                  </span>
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
                      <div>GEMINI_API_KEY=你的密钥（可选 LLM_MODEL）</div>
                      <div className="font-medium text-[#0D306F] pt-1">方式二：私有化 / OpenAI 兼容网关（OpenAI / OpenRouter / oMLX / Qwen / DeepSeek）</div>
                      <div>LLM_PROVIDER=openai_compatible</div>
                      <div>LLM_BASE_URL=https://你的网关地址/v1</div>
                      <div>LLM_MODEL=你的模型名称</div>
                      <div>LLM_API_KEY=你的网关密钥（本地 oMLX 无鉴权可留空）</div>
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
              <div className="p-3.5 bg-[#F4F7FB] rounded-lg border border-[#DCE5F2]">
                <div className="font-semibold text-[#0D306F]">数据库持久化</div>
                <div className="text-[#465B78] mt-1">SQLite WAL · 迁移版本 {overview.runtimeHealth.latestMigration || '最新'}</div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              <button type="button" onClick={() => navigate('knowledge')} className={btnSecondary}>进入分类知识文档库</button>
              <button type="button" onClick={() => navigate('goalagent')} className={btnSecondary}>进入目标自主智能体</button>
            </div>
          </Card>
        </div>
      )}

      {section === 'skills' && (
        <Card className="p-4 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-semibold text-[#0D306F]">企业受控技能池（{catalog.length}）</div>
            {canManage && (
              <button
                type="button"
                onClick={() => {
                  setSkillForm(EMPTY_SKILL);
                  setSkillModalOpen(true);
                }}
                className={btnPrimary}
              >
                <Plus className="w-4 h-4" />
                新建企业技能
              </button>
            )}
          </div>
          {testOutput && (
            <div className="p-3 rounded-lg bg-[#EEF4FB] border border-[#B8D0EC] text-[13px] text-[#0F2544]">
              {testOutput}
            </div>
          )}
          <div className="divide-y divide-[#DCE5F2] text-[13px]">
            {catalog.map((sk) => {
              const custom = customSkills.find((c) => c.skillName === sk.name);
              return (
                <div key={sk.name} className="py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="font-semibold text-[#0F2544]">
                      {sk.displayName}{' '}
                      <span className="font-normal text-[#697D9B]">
                        ({sk.name} · {sk.category}{sk.source === 'custom' ? ' · 自定义' : ' · 内置'}{sk.enabled === false ? ' · 已停用' : ''})
                      </span>
                    </div>
                    <div className="text-[#465B78]">{sk.description}</div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button type="button" disabled={busy !== null} onClick={() => void testSkill(sk.name)} className={btnSecondary}>
                      <Play className="w-3.5 h-3.5 text-[#21569E]" />
                      试跑
                    </button>
                    {custom && canManage && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setSkillForm({
                              id: custom.id,
                              slug: custom.slug,
                              displayName: custom.displayName,
                              category: custom.category,
                              description: custom.description,
                              executionMode: custom.executionMode,
                              instructions: custom.instructions || '',
                              outputRequirements: custom.outputRequirements || '',
                              includeLedgerContext: custom.includeLedgerContext,
                              boundActionTemplateIds: custom.boundActionTemplateIds || [],
                              requiresHumanApproval: custom.requiresHumanApproval,
                              enabled: custom.enabled,
                            });
                            setSkillModalOpen(true);
                          }}
                          className={btnSecondary}
                        >
                          编辑
                        </button>
                        <button type="button" disabled={busy !== null} onClick={() => void deleteSkill(custom.id)} className={btnDanger} aria-label={`删除技能 ${custom.displayName}`}>
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {section === 'governance' && policy && (
        <Card className="p-4">
          <form onSubmit={(e) => void saveGovernance(e)} className="space-y-4 max-w-2xl">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Field label="单次最多自主轮次 (1~5)">
                <input type="number" min={1} max={5} value={policy.maxAutonomousRounds} onChange={(e) => setPolicy({ ...policy, maxAutonomousRounds: Number(e.target.value) })} className={inputCls} />
              </Field>
              <Field label="单次最多调用技能数 (1~8)">
                <input type="number" min={1} max={8} value={policy.maxSkillsPerMission} onChange={(e) => setPolicy({ ...policy, maxSkillsPerMission: Number(e.target.value) })} className={inputCls} />
              </Field>
              <Field label="人审金额门槛（万元）">
                <input type="number" min={0} value={policy.approvalAmountThresholdWan} onChange={(e) => setPolicy({ ...policy, approvalAmountThresholdWan: Number(e.target.value) })} className={inputCls} />
              </Field>
            </div>
            <label className="flex items-center gap-2 text-[13px] text-[#0F2544]">
              <input type="checkbox" checked={policy.requireHumanApprovalForHighRisk} onChange={(e) => setPolicy({ ...policy, requireHumanApprovalForHighRisk: e.target.checked })} />
              高风险动作必须经人工审批
            </label>
            <label className="flex items-center gap-2 text-[13px] text-[#0F2544]">
              <input type="checkbox" checked={policy.requireHumanApprovalForExternalWrite} onChange={(e) => setPolicy({ ...policy, requireHumanApprovalForExternalWrite: e.target.checked })} />
              外部系统写操作必须人工放行
            </label>
            <Field label="治理备注">
              <textarea rows={3} value={policy.governanceNotes} onChange={(e) => setPolicy({ ...policy, governanceNotes: e.target.value })} className={inputCls} />
            </Field>
            {canManage && (
              <button type="submit" disabled={busy !== null} className={btnPrimary}>
                <Save className="w-4 h-4" />
                保存治理策略
              </button>
            )}
          </form>
        </Card>
      )}

      {section === 'tencent_meeting' && (
        <TencentMeetingConfigPanel
          canManage={canManage}
          onSuccess={(text) => setNotice({ type: 'success', text })}
          onError={(err) => setNotice({ type: 'error', text: err instanceof Error ? err.message : '操作失败' })}
        />
      )}
      {section === 'action_templates' && (
        <ConnectorActionTemplatesPanel
          canManage={canManage}
          sources={sources}
          templates={actionTemplates}
          onRefresh={loadAll}
          onSuccess={(text) => setNotice({ type: 'success', text })}
          onError={(err) => setNotice({ type: 'error', text: err instanceof Error ? err.message : '操作失败' })}
          onNavigateChannels={() => setSection('channels')}
          onNavigateSkills={() => setSection('skills')}
        />
      )}
      {section === 'channels' && <Suspense fallback={<div className="p-6 text-sm text-[#465B78]">加载中...</div>}><LazyIntegrationsView /></Suspense>}
      {section === 'agents' && <Suspense fallback={<div className="p-6 text-sm text-[#465B78]">加载中...</div>}><LazyAgentsView /></Suspense>}
      {section === 'organization' && <Suspense fallback={<div className="p-6 text-sm text-[#465B78]">加载中...</div>}><LazyOrganizationView /></Suspense>}

      <NativeDialog open={skillModalOpen} onClose={() => setSkillModalOpen(false)} closedBy="closerequest" ariaLabel="配置企业技能" className="max-w-xl">
        <form onSubmit={(e) => void saveSkill(e)} className="bg-white rounded-xl border border-[#DCE5F2] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#DCE5F2] flex items-center justify-between bg-[#F4F7FB]">
            <h3 className="text-sm font-semibold text-[#0D306F]">{skillForm.id ? '编辑企业技能' : '新建企业技能'}</h3>
            <button type="button" onClick={() => setSkillModalOpen(false)} aria-label="关闭弹窗" className="p-1 text-[#697D9B] hover:text-[#0F2544] cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="p-5 space-y-3 max-h-[72dvh] overflow-y-auto">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="技能标识（英文，如 contract_check）" hint="小写字母开头，系统将自动加 custom. 前缀">
                <input
                  disabled={Boolean(skillForm.id)}
                  value={skillForm.slug}
                  onChange={(e) => setSkillForm({ ...skillForm, slug: e.target.value })}
                  placeholder="留空则自动生成"
                  className={inputCls}
                />
              </Field>
              <Field label="所属分类">
                <select value={skillForm.category} onChange={(e) => setSkillForm({ ...skillForm, category: e.target.value as EnterpriseCustomSkill['category'] })} className={`${selectCls} w-full`}>
                  {SKILL_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>{cat}</option>
                  ))}
                </select>
              </Field>
            </div>
            <Field label="展示名称（2~60 字）">
              <input required minLength={2} maxLength={60} value={skillForm.displayName} onChange={(e) => setSkillForm({ ...skillForm, displayName: e.target.value })} placeholder="例如：光伏 EPC 合同风险核验" className={inputCls} />
            </Field>
            <Field label="执行模式">
              <select value={skillForm.executionMode} onChange={(e) => setSkillForm({ ...skillForm, executionMode: e.target.value as CustomSkillExecutionMode })} className={`${selectCls} w-full`}>
                {EXECUTION_MODE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </Field>
            <Field label="能力说明（6~500 字）">
              <textarea required minLength={6} maxLength={500} rows={2} value={skillForm.description} onChange={(e) => setSkillForm({ ...skillForm, description: e.target.value })} placeholder="描述该技能的业务用途与触发场景..." className={inputCls} />
            </Field>
            <Field label="执行指令 / 核验步骤">
              <textarea rows={3} value={skillForm.instructions} onChange={(e) => setSkillForm({ ...skillForm, instructions: e.target.value })} placeholder="定义智能体执行该技能时要检查的重点条款、数据口径或输出结构..." className={inputCls} />
            </Field>
            {actionTemplates.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[13px] font-medium text-[#0F2544]">绑定外部连接器动作模板（可选）</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-28 overflow-y-auto p-2 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2]">
                  {actionTemplates.map((tpl) => (
                    <label key={tpl.id} className="flex items-center gap-2 text-[13px] text-[#0F2544] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={skillForm.boundActionTemplateIds.includes(tpl.id)}
                        onChange={() => toggleBoundAction(tpl.id)}
                      />
                      <span className="truncate">{tpl.displayName}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
            <div className="flex flex-wrap gap-4 pt-1 text-[13px] text-[#0F2544]">
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={skillForm.includeLedgerContext} onChange={(e) => setSkillForm({ ...skillForm, includeLedgerContext: e.target.checked })} />
                自动关联项目与任务台账
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={skillForm.requiresHumanApproval} onChange={(e) => setSkillForm({ ...skillForm, requiresHumanApproval: e.target.checked })} />
                执行前需人工审批
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={skillForm.enabled} onChange={(e) => setSkillForm({ ...skillForm, enabled: e.target.checked })} />
                立即启用
              </label>
            </div>
          </div>
          <div className="px-5 py-3 border-t border-[#DCE5F2] flex justify-end gap-2 bg-[#F4F7FB]">
            <button type="button" onClick={() => setSkillModalOpen(false)} className={btnSecondary}>取消</button>
            <button type="submit" disabled={busy !== null} className={btnPrimary}>保存技能</button>
          </div>
        </form>
      </NativeDialog>
    </div>
  );
}

import { Play, Plus, RefreshCw, Save, SlidersHorizontal, Trash2 } from 'lucide-react';
import { FormEvent, Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  AgentGovernancePolicy,
  ConnectorActionTemplate,
  CustomSkillExecutionMode,
  EnterpriseCustomSkill,
  EnterpriseSkillInfo,
  KnowledgeDocTemplate,
  PlatformAdminOverview,
} from '../../types/domain';
import { useRefreshOnModuleReactivated } from '../../utils/moduleVisibility';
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
  TabStrip,
} from '../shared/ui';
import { ConnectorActionTemplatesPanel } from './ConnectorActionTemplatesPanel';
import { SkillSandboxDialog } from './SkillSandboxDialog';
import {
  customSkillToFormState,
  EMPTY_SKILL_FORM,
  SkillStudioDialog,
  SkillStudioFormState,
} from './SkillStudioDialog';
import { TencentMeetingConfigPanel } from './TencentMeetingConfigPanel';

const LazyIntegrationsView = lazy(() => import('./IntegrationsView').then((m) => ({ default: m.IntegrationsView })));
const LazyOrganizationView = lazy(() => import('./OrganizationView').then((m) => ({ default: m.OrganizationView })));
const LazyAgentsView = lazy(() => import('./AgentsView').then((m) => ({ default: m.AgentsView })));

type AdminSection = 'setup' | 'skills' | 'governance' | 'tencent_meeting' | 'action_templates' | 'channels' | 'agents' | 'organization';

const EXECUTION_MODE_LABELS: Record<CustomSkillExecutionMode, string> = {
  knowledge_evidence_check: '知识与规则核验',
  llm_grounded_analysis: '大模型循证研判',
  connector_action_query: '连接器实时取数',
  template_drafting: '零幻觉模板起草',
  proposed_action_guard: '高风险审批提案',
};

export function SystemAdminConsoleView() {
  const navigate = useAppStore((s) => s.navigate);
  const permissions = useAppStore((s) => s.permissions);
  const sources = useAppStore((s) => s.sources);
  const roles = useAppStore((s) => s.roles);
  const departments = useAppStore((s) => s.departments);
  const canManage = permissions.includes('org:manage');

  const [section, setSection] = useState<AdminSection>('setup');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [overview, setOverview] = useState<PlatformAdminOverview | null>(null);
  const [catalog, setCatalog] = useState<EnterpriseSkillInfo[]>([]);
  const [customSkills, setCustomSkills] = useState<EnterpriseCustomSkill[]>([]);
  const [actionTemplates, setActionTemplates] = useState<ConnectorActionTemplate[]>([]);
  const [docTemplates, setDocTemplates] = useState<KnowledgeDocTemplate[]>([]);
  const [policy, setPolicy] = useState<AgentGovernancePolicy | null>(null);
  const [skillModalOpen, setSkillModalOpen] = useState(false);
  const [skillModalError, setSkillModalError] = useState<string | null>(null);
  const [skillForm, setSkillForm] = useState<SkillStudioFormState>(EMPTY_SKILL_FORM);
  const [sandboxSkill, setSandboxSkill] = useState<EnterpriseSkillInfo | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, sk, gov, tpl, docs] = await Promise.all([
        apiRequest<PlatformAdminOverview>('/admin/platform/overview'),
        apiRequest<{ catalog: EnterpriseSkillInfo[]; customSkills: EnterpriseCustomSkill[] }>('/admin/platform/skills'),
        apiRequest<AgentGovernancePolicy>('/admin/platform/governance'),
        apiRequest<{ items?: ConnectorActionTemplate[] }>('/admin/platform/action-templates').catch(() => ({ items: [] })),
        apiRequest<{ templates?: KnowledgeDocTemplate[] }>('/knowledge/templates?includeObsolete=false').catch(() => ({ templates: [] })),
      ]);
      setOverview(ov);
      setCatalog(sk.catalog || []);
      setCustomSkills(sk.customSkills || []);
      setActionTemplates(Array.isArray(tpl.items) ? tpl.items : []);
      setDocTemplates(Array.isArray(docs.templates) ? docs.templates : []);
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

  const sandboxCustomDetail = sandboxSkill
    ? customSkills.find((c) => c.skillName === sandboxSkill.name)
    : undefined;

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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold text-[#0D306F]">企业受控技能池（{catalog.length}）</div>
              <div className="text-[12px] text-[#465B78] mt-0.5">
                每个技能包含发现元数据、强类型入参契约、企业知识/外部连接器绑定、执行 SOP 与 RBAC 治理边界，支持实时沙箱评测与 SKILL.md 导入导出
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
                新建企业技能
              </button>
            )}
          </div>
          <div className="divide-y divide-[#DCE5F2] text-[13px]">
            {catalog.map((sk) => {
              const custom = customSkills.find((c) => c.skillName === sk.name);
              const metaParts = [
                sk.name,
                sk.category,
                sk.source === 'custom' ? `自定义 · ${sk.version || 'v1.0'}` : '底座内置',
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
                      沙箱试跑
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
        onNavigateActionTemplates={() => setSection('action_templates')}
      />

      <SkillSandboxDialog
        open={Boolean(sandboxSkill)}
        onClose={() => setSandboxSkill(null)}
        skill={sandboxSkill}
        customDetail={sandboxCustomDetail}
        onRunCompleted={() => void loadAll()}
      />
    </div>
  );
}

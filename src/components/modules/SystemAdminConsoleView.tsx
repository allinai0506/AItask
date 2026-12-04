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

const EMPTY_SKILL = {
  id: '',
  skillKey: '',
  displayName: '',
  category: '企业自定义' as EnterpriseCustomSkill['category'],
  description: '',
  executionMode: 'knowledge_evidence_check' as CustomSkillExecutionMode,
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
        apiRequest<{ policy: AgentGovernancePolicy }>('/admin/platform/governance'),
        apiRequest<{ templates?: ConnectorActionTemplate[] } | ConnectorActionTemplate[]>('/admin/platform/action-templates').catch(() => []),
      ]);
      setOverview(ov);
      setCatalog(sk.catalog || []);
      setCustomSkills(sk.customSkills || []);
      setActionTemplates(Array.isArray(tpl) ? tpl : tpl.templates || []);
      setPolicy(gov.policy);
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
        method: skillForm.id ? 'PUT' : 'POST',
        body: {
          skillKey: skillForm.skillKey.trim(),
          displayName: skillForm.displayName.trim(),
          category: skillForm.category,
          description: skillForm.description.trim(),
          executionMode: skillForm.executionMode,
          requiresHumanApproval: skillForm.requiresHumanApproval,
          enabled: skillForm.enabled,
          config: {},
          inputFields: [],
        },
      });
      setSkillModalOpen(false);
      setNotice({ type: 'success', text: '企业技能已保存' });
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
      const res = await apiRequest<{ result: { summary: string; status: string; durationMs: number } }>('/admin/platform/skills/test', {
        method: 'POST',
        body: { skillName, params: {} },
      });
      setTestOutput(`[${res.result.status} · ${res.result.durationMs}ms] ${res.result.summary}`);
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
      const res = await apiRequest<{ policy: AgentGovernancePolicy }>('/admin/platform/governance', {
        method: 'PUT',
        body: policy,
      });
      setPolicy(res.policy);
      setNotice({ type: 'success', text: '智能体治理策略已更新' });
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : '保存治理策略失败' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-3">
        <SectionHeader
          title="系统管理与配置中心"
          subtitle="统一管理企业技能工厂、AI 治理边界、腾讯会议、连接器动作模板与组织权限"
          icon={<SlidersHorizontal className="w-5 h-5 text-blue-700 shrink-0" />}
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
            { id: 'action_templates', label: '动作模板' },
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
            <div className="font-semibold text-slate-900">系统就绪状态</div>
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
                      <div className="font-medium text-[#0D306F] pt-1">方式二：私有化 / OpenAI 兼容网关（Qwen / DeepSeek / vLLM）</div>
                      <div>LLM_PROVIDER=openai_compatible</div>
                      <div>LLM_BASE_URL=https://你的网关地址/v1</div>
                      <div>LLM_MODEL=你的模型名称</div>
                      <div>LLM_API_KEY=你的网关密钥</div>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#697D9B]">写入部署环境变量或 .env 并重启服务后，点击右上角「刷新」即生效。</span>
                      <button
                        type="button"
                        onClick={() => {
                          const snippet =
                            '# 方式一：Gemini（默认）\nGEMINI_API_KEY=\n# LLM_MODEL=gemini-4-hydrogen\n\n# 方式二：私有化 / OpenAI 兼容网关\n# LLM_PROVIDER=openai_compatible\n# LLM_BASE_URL=https://your-gateway/v1\n# LLM_MODEL=qwen-max\n# LLM_API_KEY=';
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
              <div className="p-3 bg-slate-50 rounded border border-slate-200">
                <div className="font-medium text-slate-800">数据库持久化</div>
                <div className="text-slate-600 mt-0.5">SQLite WAL · 迁移版本 {overview.runtimeHealth.latestMigration || '最新'}</div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              <button type="button" onClick={() => navigate('knowledge')} className={btnSecondary}>进入知识与规则库</button>
              <button type="button" onClick={() => navigate('goalagent')} className={btnSecondary}>进入目标自主智能体</button>
            </div>
          </Card>
        </div>
      )}

      {section === 'skills' && (
        <Card className="p-4 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-semibold text-slate-900">企业受控技能池（{catalog.length}）</div>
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
          {testOutput && <div className="p-3 rounded bg-blue-50 border border-blue-200 text-xs text-slate-800">{testOutput}</div>}
          <div className="divide-y divide-slate-200 text-[13px]">
            {catalog.map((sk) => {
              const custom = customSkills.find((c) => c.skillName === sk.name);
              return (
                <div key={sk.name} className="py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-slate-900">
                      {sk.displayName} <span className="text-xs font-normal text-slate-500">({sk.name} · {sk.category})</span>
                    </div>
                    <div className="text-slate-600">{sk.description}</div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button type="button" disabled={busy !== null} onClick={() => void testSkill(sk.name)} className={btnSecondary}>
                      <Play className="w-3.5 h-3.5" />
                      试跑
                    </button>
                    {custom && canManage && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setSkillForm({
                              id: custom.id,
                              skillKey: custom.skillName,
                              displayName: custom.displayName,
                              category: custom.category,
                              description: custom.description,
                              executionMode: custom.executionMode,
                              requiresHumanApproval: custom.requiresHumanApproval,
                              enabled: custom.enabled,
                            });
                            setSkillModalOpen(true);
                          }}
                          className={btnSecondary}
                        >
                          编辑
                        </button>
                        <button type="button" disabled={busy !== null} onClick={() => void deleteSkill(custom.id)} className={btnDanger}>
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
              <Field label="单次最多自主轮次">
                <input type="number" min={1} max={10} value={policy.maxAutonomousRounds} onChange={(e) => setPolicy({ ...policy, maxAutonomousRounds: Number(e.target.value) })} className={inputCls} />
              </Field>
              <Field label="单次最多调用技能数">
                <input type="number" min={1} max={20} value={policy.maxSkillsPerMission} onChange={(e) => setPolicy({ ...policy, maxSkillsPerMission: Number(e.target.value) })} className={inputCls} />
              </Field>
              <Field label="人审金额门槛（万元）">
                <input type="number" min={0} value={policy.approvalAmountThresholdWan} onChange={(e) => setPolicy({ ...policy, approvalAmountThresholdWan: Number(e.target.value) })} className={inputCls} />
              </Field>
            </div>
            <label className="flex items-center gap-2 text-[13px] text-slate-700">
              <input type="checkbox" checked={policy.requireHumanApprovalForHighRisk} onChange={(e) => setPolicy({ ...policy, requireHumanApprovalForHighRisk: e.target.checked })} />
              高风险动作必须经人工审批
            </label>
            <label className="flex items-center gap-2 text-[13px] text-slate-700">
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
      {section === 'channels' && <Suspense fallback={<div className="p-6 text-sm text-slate-500">加载中...</div>}><LazyIntegrationsView /></Suspense>}
      {section === 'agents' && <Suspense fallback={<div className="p-6 text-sm text-slate-500">加载中...</div>}><LazyAgentsView /></Suspense>}
      {section === 'organization' && <Suspense fallback={<div className="p-6 text-sm text-slate-500">加载中...</div>}><LazyOrganizationView /></Suspense>}

      <NativeDialog open={skillModalOpen} onClose={() => setSkillModalOpen(false)} ariaLabel="配置企业技能" className="max-w-lg">
        <form onSubmit={(e) => void saveSkill(e)} className="bg-white rounded-lg border border-slate-200 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">{skillForm.id ? '编辑企业技能' : '新建企业技能'}</h3>
            <button type="button" onClick={() => setSkillModalOpen(false)} className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"><X className="w-4 h-4" /></button>
          </div>
          <div className="p-5 space-y-3">
            <Field label="技能标识 (英文 Key)">
              <input required disabled={Boolean(skillForm.id)} value={skillForm.skillKey} onChange={(e) => setSkillForm({ ...skillForm, skillKey: e.target.value })} className={inputCls} />
            </Field>
            <Field label="展示名称">
              <input required value={skillForm.displayName} onChange={(e) => setSkillForm({ ...skillForm, displayName: e.target.value })} className={inputCls} />
            </Field>
            <Field label="执行模式">
              <select value={skillForm.executionMode} onChange={(e) => setSkillForm({ ...skillForm, executionMode: e.target.value as CustomSkillExecutionMode })} className={`${selectCls} w-full`}>
                <option value="knowledge_evidence_check">查企业知识与档案</option>
                <option value="connector_action">调用连接器动作模板</option>
                <option value="llm_structured_analysis">大模型结构化分析</option>
              </select>
            </Field>
            <Field label="能力说明">
              <textarea rows={2} value={skillForm.description} onChange={(e) => setSkillForm({ ...skillForm, description: e.target.value })} className={inputCls} />
            </Field>
            <label className="flex items-center gap-2 text-[13px] text-slate-700">
              <input type="checkbox" checked={skillForm.requiresHumanApproval} onChange={(e) => setSkillForm({ ...skillForm, requiresHumanApproval: e.target.checked })} />
              执行前需人工审批
            </label>
          </div>
          <div className="px-5 py-3 border-t border-slate-200 flex justify-end gap-2 bg-slate-50">
            <button type="button" onClick={() => setSkillModalOpen(false)} className={btnSecondary}>取消</button>
            <button type="submit" disabled={busy !== null} className={btnPrimary}>保存</button>
          </div>
        </form>
      </NativeDialog>
    </div>
  );
}

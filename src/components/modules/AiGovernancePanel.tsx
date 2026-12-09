import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Lock,
  Play,
  Power,
  Save,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest, peekApiCache } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  AgentGovernancePolicy,
  ConfidentialityLevel,
  GovernanceDashboardResponse,
  GovernanceSimulationRequest,
  GovernanceSimulationResult,
} from '../../types/domain';
import {
  btnDanger,
  btnPrimary,
  btnSecondary,
  Card,
  EmptyBox,
  Field,
  HelpTip,
  inputCls,
  KpiStrip,
  selectCls,
  TabStrip,
} from '../shared/ui';

type GovernanceSubTab = 'policy' | 'agent_obo' | 'skills_matrix' | 'simulator' | 'approvals_audit';
type AuditFilter = 'all' | 'blocked' | 'policy_change';

interface AiGovernancePanelProps {
  canManage: boolean;
  onSuccess: (text: string) => void;
  onError: (err: unknown) => void;
  onPolicySaved: (policy: AgentGovernancePolicy) => void;
  onNavigateGoalAgent: () => void;
  refreshTrigger?: number;
}

const ENFORCEMENT_MODE_LABELS: Record<
  GovernanceDashboardResponse['guardrails'][number]['enforcementMode'],
  string
> = {
  hard_code: '代码级硬拦截',
  hard_and_prompt: '代码硬拦截 + 提示词约束',
  locked_system: '底座锁定 · 不可关闭',
};

const DATA_SCOPE_TEXT: Record<string, string> = {
  enterprise: '全企业范围',
  department: '本部门范围',
  project: '项目范围',
  integration: '集成管理范围',
  self_department: '本部门只读 + 本人任务',
};

export function AiGovernancePanel({
  canManage,
  onSuccess,
  onError,
  onPolicySaved,
  onNavigateGoalAgent,
  refreshTrigger = 0,
}: AiGovernancePanelProps) {
  const agents = useAppStore((s) => s.agents);
  const refreshBootstrap = useAppStore((s) => s.refreshBootstrap);
  const initialGov = peekApiCache<GovernanceDashboardResponse>('/admin/platform/governance/dashboard');
  const [subTab, setSubTab] = useState<GovernanceSubTab>('policy');
  const [loading, setLoading] = useState(!initialGov);
  const [busy, setBusy] = useState<string | null>(null);
  const [dashboard, setDashboard] = useState<GovernanceDashboardResponse | null>(() => initialGov);
  const [draftPolicy, setDraftPolicy] = useState<AgentGovernancePolicy | null>(() => initialGov?.policy || null);
  const [agentPolicyDrafts, setAgentPolicyDrafts] = useState<
    Record<string, { maxConfidentialityLevel: ConfidentialityLevel; enforceCallerObo: boolean }>
  >({});
  const [selectedRoleCode, setSelectedRoleCode] = useState<string>(() => {
    const editable = (initialGov?.roles || []).filter((r) => r.code !== 'EXECUTIVE');
    return editable[0]?.code || '';
  });
  const [roleDraftAllowlist, setRoleDraftAllowlist] = useState<string[]>([]);
  const [roleRestrictedMode, setRoleRestrictedMode] = useState<boolean>(false);

  const [simForm, setSimForm] = useState<{
    roleCode: string;
    skillName: string;
    amountWan: string;
    actionType: NonNullable<GovernanceSimulationRequest['actionType']>;
  }>({
    roleCode: 'MEMBER',
    skillName: initialGov?.skills?.[0]?.name || 'enterprise.cross_system_reconcile',
    amountWan: '80',
    actionType: 'external_write',
  });
  const [simResult, setSimResult] = useState<GovernanceSimulationResult | null>(null);
  const [auditFilter, setAuditFilter] = useState<AuditFilter>('all');

  const loadDashboard = useCallback(async (opts?: { silent?: boolean }) => {
    const hasWarm = Boolean(peekApiCache('/admin/platform/governance/dashboard'));
    if (!opts?.silent && !hasWarm) setLoading(true);
    try {
      const data = await apiRequest<GovernanceDashboardResponse>('/admin/platform/governance/dashboard');
      setDashboard(data);
      setDraftPolicy(data.policy);
      const editableRoles = data.roles.filter((r) => r.code !== 'EXECUTIVE');
      setSelectedRoleCode((prev) => {
        if (prev && editableRoles.some((r) => r.code === prev)) return prev;
        return editableRoles[0]?.code || '';
      });
      setSimForm((prev) => ({
        ...prev,
        roleCode: data.roles.some((r) => r.code === prev.roleCode)
          ? prev.roleCode
          : editableRoles[0]?.code || data.roles[0]?.code || 'MEMBER',
        skillName:
          prev.skillName && data.skills.some((s) => s.name === prev.skillName)
            ? prev.skillName
            : data.skills[0]?.name || '',
      }));
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void loadDashboard({ silent: Boolean(initialGov) });
  }, [loadDashboard, refreshTrigger]);

  useEffect(() => {
    if (!dashboard || !selectedRoleCode) return;
    const configured = dashboard.policy.roleSkillAllowlist[selectedRoleCode];
    if (Array.isArray(configured) && configured.length > 0) {
      setRoleRestrictedMode(true);
      setRoleDraftAllowlist(configured);
    } else {
      setRoleRestrictedMode(false);
      setRoleDraftAllowlist([]);
    }
  }, [dashboard, selectedRoleCode]);

  useEffect(() => {
    setAgentPolicyDrafts((prev) => {
      const next = { ...prev };
      for (const a of agents) {
        if (!next[a.id]) {
          next[a.id] = {
            maxConfidentialityLevel: a.maxConfidentialityLevel || 'confidential',
            enforceCallerObo: a.enforceCallerObo !== false,
          };
        }
      }
      return next;
    });
  }, [agents]);

  const editableRoles = useMemo(
    () => (dashboard?.roles || []).filter((r) => r.code !== 'EXECUTIVE'),
    [dashboard]
  );

  const filteredAudits = useMemo(() => {
    const list = dashboard?.recentAudits || [];
    if (auditFilter === 'blocked') {
      return list.filter((a) => a.result === '拒绝' || a.action.includes('拦截'));
    }
    if (auditFilter === 'policy_change') {
      return list.filter((a) => a.action.includes('治理') || a.action.includes('技能'));
    }
    return list;
  }, [dashboard, auditFilter]);

  const persistPolicyPatch = async (
    patch: Partial<AgentGovernancePolicy>,
    busyKey: string,
    successMsg: string
  ) => {
    setBusy(busyKey);
    try {
      const updated = await apiRequest<AgentGovernancePolicy>('/admin/platform/governance', {
        method: 'PATCH',
        body: patch,
      });
      setDraftPolicy(updated);
      onPolicySaved(updated);
      onSuccess(successMsg);
      await loadDashboard();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleSaveCorePolicy = async (e: FormEvent) => {
    e.preventDefault();
    if (!draftPolicy) return;
    await persistPolicyPatch(
      {
        maxAutonomousRounds: draftPolicy.maxAutonomousRounds,
        maxSkillsPerMission: draftPolicy.maxSkillsPerMission,
        approvalAmountThresholdWan: draftPolicy.approvalAmountThresholdWan,
        requireHumanApprovalForHighRisk: draftPolicy.requireHumanApprovalForHighRisk,
        requireHumanApprovalForExternalWrite: draftPolicy.requireHumanApprovalForExternalWrite,
        enforceStrictEvidenceGrounding: draftPolicy.enforceStrictEvidenceGrounding,
        governanceNotes: draftPolicy.governanceNotes,
      },
      'save_policy',
      'AI 治理策略与审批红线已落库并实时生效'
    );
  };

  const handleToggleSkillKillSwitch = async (skillName: string, displayName: string) => {
    if (!dashboard) return;
    const current = dashboard.policy.disabledSkillNames;
    const isKilled = current.includes(skillName);
    const nextDisabled = isKilled
      ? current.filter((s) => s !== skillName)
      : [...current, skillName];
    await persistPolicyPatch(
      { disabledSkillNames: nextDisabled },
      `kill_${skillName}`,
      isKilled
        ? `已恢复启用技能「${displayName}」`
        : `已通过全局急停熔断技能「${displayName}」，运行期调用将立即拦截`
    );
  };

  const handleSaveRoleAllowlist = async () => {
    if (!dashboard || !selectedRoleCode) return;
    const nextMatrix: Record<string, string[]> = { ...dashboard.policy.roleSkillAllowlist };
    if (!roleRestrictedMode || roleDraftAllowlist.length === 0) {
      delete nextMatrix[selectedRoleCode];
    } else {
      nextMatrix[selectedRoleCode] = roleDraftAllowlist;
    }
    const roleLabel =
      editableRoles.find((r) => r.code === selectedRoleCode)?.name || selectedRoleCode;
    await persistPolicyPatch(
      { roleSkillAllowlist: nextMatrix },
      'save_role_matrix',
      !roleRestrictedMode || roleDraftAllowlist.length === 0
        ? `已恢复角色「${roleLabel}」为默认技能权限`
        : `已更新角色「${roleLabel}」技能白名单（仅开放 ${roleDraftAllowlist.length} 项技能）`
    );
  };

  const handleRunSimulation = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('simulate');
    try {
      const amountNum = simForm.amountWan.trim() === '' ? null : Number(simForm.amountWan);
      const res = await apiRequest<GovernanceSimulationResult>('/admin/platform/governance/simulate', {
        method: 'POST',
        body: {
          roleCode: simForm.roleCode,
          skillName: simForm.skillName || undefined,
          amountWan: amountNum,
          actionType: simForm.actionType,
        },
      });
      setSimResult(res);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleRejectPendingAction = async (missionId: string, actionId: string, title: string) => {
    setBusy(`reject_${actionId}`);
    try {
      await apiRequest(`/goal-agent/missions/${missionId}/actions/${actionId}/decide`, {
        method: 'POST',
        body: { decision: 'reject', note: '由 AI 治理中心人工驳回，未执行' },
      });
      onSuccess(`已驳回待放行动作「${title}」并写入不可篡改审计记录`);
      await loadDashboard();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleSaveAgentOboPolicy = async (agentId: string, agentName: string) => {
    const draft = agentPolicyDrafts[agentId];
    if (!draft) return;
    setBusy(`obo_${agentId}`);
    try {
      await apiRequest(`/agents/${encodeURIComponent(agentId)}/security-policy`, {
        method: 'PATCH',
        body: {
          maxConfidentialityLevel: draft.maxConfidentialityLevel,
          enforceCallerObo: draft.enforceCallerObo,
        },
      });
      await Promise.all([refreshBootstrap(), loadDashboard()]);
      onSuccess(`已更新智能体「${agentName}」OBO 权限继承与密级封顶策略`);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  if (loading && !dashboard) {
    return (
      <Card className="p-6 text-[13px] text-[#465B78]" aria-busy="true">
        正在加载 AI 治理中心实时状态与审计数据...
      </Card>
    );
  }

  if (!dashboard || !draftPolicy) {
    return (
      <EmptyBox
        title="暂未加载到 AI 治理策略"
        desc="请点击右上角刷新重试，或确认当前账号已登录。"
      />
    );
  }

  const disabledSet = new Set(dashboard.policy.disabledSkillNames);

  return (
    <div className="space-y-4">
      <KpiStrip
        items={[
          {
            label: '受控技能运行态',
            value: `${dashboard.stats.activeSkills}/${dashboard.stats.totalSkills}`,
            sub:
              dashboard.stats.globallyDisabledSkills > 0
                ? `已急停熔断 ${dashboard.stats.globallyDisabledSkills} 项`
                : '全部正常运行',
            tone: dashboard.stats.globallyDisabledSkills > 0 ? 'text-amber-700' : 'text-[#0D306F]',
            onClick: () => setSubTab('skills_matrix'),
            active: subTab === 'skills_matrix',
          },
          {
            label: '角色白名单收口',
            value: dashboard.stats.restrictedRolesCount,
            sub: `共 ${editableRoles.length} 个非高管角色`,
            onClick: () => setSubTab('skills_matrix'),
          },
          {
            label: '待人工放行动作',
            value: dashboard.stats.pendingMissionActionCount,
            sub: `保护 ${dashboard.stats.writeActionTemplateCount} 个外部写模板`,
            tone: dashboard.stats.pendingMissionActionCount > 0 ? 'text-amber-700' : 'text-[#0D9478]',
            onClick: () => setSubTab('approvals_audit'),
            active: subTab === 'approvals_audit',
          },
          {
            label: '拦截与治理审计',
            value: dashboard.stats.interceptedAuditCount,
            sub: `策略变更 ${dashboard.stats.policyUpdateCount} 次`,
            tone: dashboard.stats.interceptedAuditCount > 0 ? 'text-red-700' : 'text-[#0D306F]',
            onClick: () => setSubTab('approvals_audit'),
          },
        ]}
      />

      <Card className="p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#DCE5F2]">
          <TabStrip
            active={subTab}
            onChange={setSubTab}
            tabs={[
              {
                id: 'policy',
                label: '护栏策略与限额',
                tooltip: '配置自主规划最大轮次、单次技能上限、人审金额红线与外部写操作拦截开关。',
              },
              {
                id: 'agent_obo',
                label: '智能体 OBO 密级护栏',
                count: agents.length,
                tooltip: 'OBO（代表用户执行）：为每个智能体设置密级封顶上限，实时计算「调用人有效权限 ∩ 智能体上限」。',
              },
              {
                id: 'skills_matrix',
                label: '技能急停与角色矩阵',
                count: dashboard.stats.globallyDisabledSkills,
                tooltip: '一键熔断异常技能（Kill-Switch），或按角色收口允许 AI 调用的企业技能白名单。',
              },
              {
                id: 'simulator',
                label: '策略沙箱验证',
                tooltip: '零 Token 消耗实测当前急停开关、角色白名单与金额红线的服务端真实判定结果。',
              },
              {
                id: 'approvals_audit',
                label: '待放行与审计流水',
                count: dashboard.stats.pendingMissionActionCount,
                tooltip: '集中审批或驳回目标自主智能体挂起的高风险提案动作，并追溯拦截审计流水。',
              },
            ]}
          />
          <div className="text-[13px] text-[#697D9B] tabular-nums">
            最近更新：{dashboard.policy.updatedBy} · {dashboard.policy.updatedAt || '系统默认'}
          </div>
        </div>

        {subTab === 'policy' && (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            <form onSubmit={(e) => void handleSaveCorePolicy(e)} className="xl:col-span-7 space-y-4">
              <div>
                <h3 className="text-base font-semibold text-[#0D306F]">硬约束参数与审批红线</h3>
                <p className="text-[13px] text-[#465B78] mt-0.5">
                  以下策略实时落库，并直接作用于目标自主智能体、企业技能沙箱与个人审批代理。
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <Field label="单次自主规划上限（1~5 轮）" hint="代码级硬截断循环次数">
                  <input
                    type="number"
                    min={1}
                    max={5}
                    disabled={!canManage}
                    value={draftPolicy.maxAutonomousRounds}
                    onChange={(e) =>
                      setDraftPolicy({ ...draftPolicy, maxAutonomousRounds: Number(e.target.value) })
                    }
                    className={`${inputCls} tabular-nums`}
                  />
                </Field>
                <Field label="单次最多调用技能（1~8 次）" hint="防止失控循环调用工具">
                  <input
                    type="number"
                    min={1}
                    max={8}
                    disabled={!canManage}
                    value={draftPolicy.maxSkillsPerMission}
                    onChange={(e) =>
                      setDraftPolicy({ ...draftPolicy, maxSkillsPerMission: Number(e.target.value) })
                    }
                    className={`${inputCls} tabular-nums`}
                  />
                </Field>
                <Field label="企业人审金额红线（万元）" hint="个人审批规则不可突破此上限">
                  <input
                    type="number"
                    min={0}
                    max={100000}
                    disabled={!canManage}
                    value={draftPolicy.approvalAmountThresholdWan}
                    onChange={(e) =>
                      setDraftPolicy({
                        ...draftPolicy,
                        approvalAmountThresholdWan: Number(e.target.value),
                      })
                    }
                    className={`${inputCls} tabular-nums`}
                  />
                </Field>
              </div>

              <div className="divide-y divide-[#DCE5F2] border-t border-b border-[#DCE5F2]">
                <label className="flex items-start gap-3 py-3 text-[13px] text-[#0F2544] cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={!canManage}
                    checked={draftPolicy.requireHumanApprovalForHighRisk}
                    onChange={(e) =>
                      setDraftPolicy({
                        ...draftPolicy,
                        requireHumanApprovalForHighRisk: e.target.checked,
                      })
                    }
                    className="mt-0.5 h-4 w-4 accent-[#21569E]"
                  />
                  <span>
                    <span className="font-medium block">高风险动作（P0 / 发现立项 / 高风险整改）必须人工审批</span>
                    <span className="text-[#465B78] block mt-0.5">
                      开启后，个人审批代理禁止将 P0 紧急事项与战略立项归为「建议通过」，目标智能体提案全部标为高风险待批。
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-3 py-3 text-[13px] text-[#0F2544] cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={!canManage}
                    checked={draftPolicy.requireHumanApprovalForExternalWrite}
                    onChange={(e) =>
                      setDraftPolicy({
                        ...draftPolicy,
                        requireHumanApprovalForExternalWrite: e.target.checked,
                      })
                    }
                    className="mt-0.5 h-4 w-4 accent-[#21569E]"
                  />
                  <span className="flex-1 min-w-0">
                    <span className="flex items-center justify-between gap-2">
                      <span className="font-medium">外部系统写操作（ERP / OA / 企微外发）必须人工放行</span>
                      <HelpTip terms={['Fail-Closed', 'ERP', 'OA']} title="外部写操作与 Fail-Closed 说明" />
                    </span>
                    <span className="text-[#465B78] block mt-0.5">
                      阻断 AI 擅自触发外部写入接口；未配置真实外部凭据时严格 Fail-Closed，绝不伪造成功。
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-3 py-3 text-[13px] text-[#0F2544] cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={!canManage}
                    checked={draftPolicy.enforceStrictEvidenceGrounding}
                    onChange={(e) =>
                      setDraftPolicy({
                        ...draftPolicy,
                        enforceStrictEvidenceGrounding: e.target.checked,
                      })
                    }
                    className="mt-0.5 h-4 w-4 accent-[#21569E]"
                  />
                  <span>
                    <span className="font-medium block">严格证据溯源模式（禁止无据编造金额、日期与单号）</span>
                    <span className="text-[#465B78] block mt-0.5">
                      要求智能体研判报告每条结论注明真实台账/知识库证据来源，屏蔽已废止制度版本。
                    </span>
                  </span>
                </label>

                <div className="flex items-start gap-3 py-3 text-[13px] text-[#0F2544] bg-[#F4F7FB] px-3 -mx-0">
                  <Lock className="w-4 h-4 text-[#21569E] shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    <span className="font-medium block">七要素全入口强制门禁（底座锁定 · 不可关闭）</span>
                    <span className="text-[#465B78] block mt-0.5">
                      服务端强制锁定：凡缺失目标、责任人、起止时间、优先级、验收标准或项目的建单，仅可暂存「待确认」，严禁静默填默认值。
                    </span>
                  </span>
                </div>
              </div>

              <Field
                label="企业 AI 治理补充章程"
                hint="自动注入目标自主智能体规划与研判上下文，用于补充本公司特定风控口径。"
              >
                <textarea
                  rows={3}
                  disabled={!canManage}
                  value={draftPolicy.governanceNotes}
                  onChange={(e) =>
                    setDraftPolicy({ ...draftPolicy, governanceNotes: e.target.value })
                  }
                  className={inputCls}
                />
              </Field>

              {canManage ? (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button type="submit" disabled={busy !== null} className={btnPrimary}>
                    <Save className="w-4 h-4" />
                    <span>{busy === 'save_policy' ? '正在保存...' : '保存治理策略'}</span>
                    <HelpTip
                      invert
                      title="保存并实时生效 AI 治理策略"
                      content="写入 SQLite 持久化库并立即作用于所有智能体与审批引擎，同时写入不可篡改审计日志。"
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => setSubTab('simulator')}
                    className={btnSecondary}
                  >
                    <Play className="w-3.5 h-3.5 text-[#21569E]" />
                    <span>去沙箱验证策略效果</span>
                    <HelpTip
                      title="零成本 AI 治理策略沙箱"
                      content="不消耗大模型 Token，直接调用服务端真实治理引擎实测急停开关、角色白名单与金额红线的拦截效果。"
                    />
                  </button>
                </div>
              ) : (
                <p className="text-[13px] text-[#697D9B]">
                  当前账号为只读权限，仅企业管理员（org:manage）可修改 AI 治理红线。
                </p>
              )}
            </form>

            <div className="xl:col-span-5 xl:border-l xl:border-[#DCE5F2] xl:pl-6 space-y-3">
              <div>
                <h3 className="text-base font-semibold text-[#0D306F]">运行态护栏生效覆盖</h3>
                <p className="text-[13px] text-[#465B78] mt-0.5">
                  逐项披露每条治理规则的真实执行机制与覆盖引擎，杜绝虚标。
                </p>
              </div>
              <div className="divide-y divide-[#DCE5F2]">
                {dashboard.guardrails.map((g) => (
                  <div key={g.id} className="py-3 space-y-1 text-[13px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#0F2544]">{g.title}</span>
                      <span
                        className={`inline-flex items-center gap-1 font-medium whitespace-nowrap shrink-0 ${
                          g.active ? 'text-[#0D9478]' : 'text-amber-700'
                        }`}
                      >
                        {g.active ? (
                          <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        {g.active ? '生效中' : '未开启'}
                      </span>
                    </div>
                    <div className="text-[#21569E] font-medium tabular-nums">{g.currentValue}</div>
                    <div className="text-[#697D9B]">
                      {ENFORCEMENT_MODE_LABELS[g.enforcementMode]}
                      <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                      覆盖：{g.scopeEngines.join(' / ')}
                    </div>
                    <p className="text-[#465B78] leading-relaxed">{g.description}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {subTab === 'agent_obo' && (
          <div className="space-y-4">
            <div className="relative p-3.5 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] flex items-start gap-2.5 text-[13px] text-[#0F2544]">
              <Bot className="w-4 h-4 text-[#21569E] shrink-0 mt-0.5" />
              <div className="space-y-1 flex-1 min-w-0">
                <div className="flex items-start justify-between gap-2">
                  <div className="font-semibold text-[#0D306F]">
                    OBO（On-Behalf-Of）权限继承公式：有效权限 = 调用人有效权限 ∩ 智能体密级上限
                  </div>
                  <HelpTip terms={['OBO', 'RAG']} title="智能体 OBO 权限继承说明" />
                </div>
                <p className="text-[#465B78] leading-relaxed">
                  所有智能体任务派发、企业受控技能执行与分类知识库 RAG 检索均实时计算交集边界：即使企业高管持有「绝密」权限，调用密级上限为「机密」的智能体时也会在服务端硬拦截绝密任务与绝密文档；普通成员调用高密级智能体时同样不可突破本人权限。
                </p>
              </div>
            </div>

            {agents.length === 0 ? (
              <EmptyBox title="暂无已注册的企业智能体" desc="请先在智能体调度中心初始化智能体节点。" />
            ) : (
              <div className="overflow-x-auto border border-[#DCE5F2] rounded-lg">
                <table className="w-full text-left border-collapse text-[13px]">
                  <thead>
                    <tr className="bg-[#F4F7FB] border-b border-[#DCE5F2] text-[#465B78]">
                      <th className="py-2.5 px-3 font-semibold">智能体名称与类型</th>
                      <th className="py-2.5 px-3 font-semibold">密级封顶上限</th>
                      <th className="py-2.5 px-3 font-semibold">调用人 OBO 继承</th>
                      <th className="py-2.5 px-3 font-semibold text-right">保存策略</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#DCE5F2]">
                    {agents.map((agent) => {
                      const draft = agentPolicyDrafts[agent.id] || {
                        maxConfidentialityLevel: agent.maxConfidentialityLevel || 'confidential',
                        enforceCallerObo: agent.enforceCallerObo !== false,
                      };
                      const changed =
                        draft.maxConfidentialityLevel !== (agent.maxConfidentialityLevel || 'confidential') ||
                        draft.enforceCallerObo !== (agent.enforceCallerObo !== false);
                      return (
                        <tr key={agent.id} className="hover:bg-[#F4F7FB]/60 transition-colors">
                          <td className="py-2.5 px-3">
                            <div className="font-semibold text-[#0F2544]">{agent.name}</div>
                            <div className="text-xs text-[#697D9B]">
                              {agent.role} · {agent.capabilities.slice(0, 3).join(' / ') || '通用能力'}
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <select
                              disabled={!canManage}
                              value={draft.maxConfidentialityLevel}
                              onChange={(e) =>
                                setAgentPolicyDrafts((prev) => ({
                                  ...prev,
                                  [agent.id]: {
                                    ...draft,
                                    maxConfidentialityLevel: e.target.value as ConfidentialityLevel,
                                  },
                                }))
                              }
                              className={selectCls}
                            >
                              <option value="public">普通（仅允许公开数据）</option>
                              <option value="confidential">机密（默认 · 拦截绝密）</option>
                              <option value="top_secret">绝密（仅高密级调用人可达）</option>
                            </select>
                          </td>
                          <td className="py-2.5 px-3">
                            <label className="inline-flex items-center gap-2 text-[#0F2544] cursor-pointer">
                              <input
                                type="checkbox"
                                disabled={!canManage}
                                checked={draft.enforceCallerObo}
                                onChange={(e) =>
                                  setAgentPolicyDrafts((prev) => ({
                                    ...prev,
                                    [agent.id]: {
                                      ...draft,
                                      enforceCallerObo: e.target.checked,
                                    },
                                  }))
                                }
                                className="h-4 w-4 accent-[#21569E]"
                              />
                              <span>{draft.enforceCallerObo ? '强制 OBO 交集校验' : '仅密级封顶'}</span>
                            </label>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            {canManage ? (
                              <button
                                type="button"
                                disabled={busy !== null || !changed}
                                onClick={() => void handleSaveAgentOboPolicy(agent.id, agent.name)}
                                className={changed ? btnPrimary : btnSecondary}
                              >
                                <Save className="w-3.5 h-3.5" />
                                {busy === `obo_${agent.id}` ? '保存中...' : '保存'}
                              </button>
                            ) : (
                              <span className="text-xs text-[#697D9B]">只读</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {subTab === 'skills_matrix' && (
          <div className="space-y-6">
            <div className="space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-base font-semibold text-[#0D306F] inline-flex items-center gap-1.5">
                    <span>全局技能急停开关（Kill-Switch）</span>
                    <HelpTip term="Kill-Switch" />
                  </h3>
                  <p className="text-[13px] text-[#465B78] mt-0.5">
                    任一技能熔断后将立即从智能体技能池隐藏，且任何直接或间接调用都会在沙箱硬拦截并写入不可篡改审计日志。
                  </p>
                </div>
                <span className="text-[13px] text-[#465B78] tabular-nums">
                  正常运行 {dashboard.stats.activeSkills} 项 · 已熔断 {dashboard.stats.globallyDisabledSkills} 项
                </span>
              </div>

              <div className="overflow-x-auto border border-[#DCE5F2] rounded-lg">
                <table className="w-full text-left border-collapse text-[13px]">
                  <thead>
                    <tr className="bg-[#F4F7FB] border-b border-[#DCE5F2] text-[#465B78]">
                      <th className="py-2.5 px-3 font-semibold">技能名称与标识</th>
                      <th className="py-2.5 px-3 font-semibold">分类与来源</th>
                      <th className="py-2.5 px-3 font-semibold">风控属性</th>
                      <th className="py-2.5 px-3 font-semibold">当前状态</th>
                      <th className="py-2.5 px-3 font-semibold text-right">治理开关</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#DCE5F2]">
                    {dashboard.skills.map((sk) => {
                      const isGloballyKilled = disabledSet.has(sk.name);
                      const isCustomOff = sk.source === 'custom' && sk.enabled === false && !isGloballyKilled;
                      return (
                        <tr key={sk.name} className="hover:bg-[#F4F7FB]/60 transition-colors">
                          <td className="py-2.5 px-3">
                            <div className="font-semibold text-[#0F2544]">{sk.displayName}</div>
                            <div className="text-[#697D9B] tabular-nums">{sk.name}</div>
                          </td>
                          <td className="py-2.5 px-3 text-[#465B78]">
                            {sk.category}
                            <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                            {sk.source === 'custom' ? '企业自定义' : '底座内置'}
                          </td>
                          <td className="py-2.5 px-3 text-[#465B78]">
                            <span className={sk.riskLevel === 'high' ? 'text-red-700 font-medium' : ''}>
                              {sk.riskLevel === 'high' ? '高风险' : '标准'}
                            </span>
                            {sk.requiresHumanApproval && (
                              <>
                                <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                                <span className="text-amber-700">需人工审批</span>
                              </>
                            )}
                            {sk.runCount !== undefined && (
                              <>
                                <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                                <span className="tabular-nums">运行 {sk.runCount} 次</span>
                              </>
                            )}
                          </td>
                          <td className="py-2.5 px-3">
                            {isGloballyKilled ? (
                              <span className="inline-flex items-center gap-1 text-red-700 font-medium whitespace-nowrap">
                                <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                                已全局熔断
                              </span>
                            ) : isCustomOff ? (
                              <span className="inline-flex items-center gap-1 text-amber-700 font-medium whitespace-nowrap">
                                <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                                技能已停用
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[#0D9478] font-medium whitespace-nowrap">
                                <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                                运行中
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            {canManage ? (
                              <button
                                type="button"
                                disabled={busy !== null}
                                onClick={() => void handleToggleSkillKillSwitch(sk.name, sk.displayName)}
                                className={isGloballyKilled ? btnSecondary : btnDanger}
                              >
                                <Power className="w-3.5 h-3.5" />
                                <span>
                                  {busy === `kill_${sk.name}`
                                    ? '处理中...'
                                    : isGloballyKilled
                                      ? '恢复启用'
                                      : '立即熔断'}
                                </span>
                                <HelpTip
                                  tone={isGloballyKilled ? 'info' : 'caution'}
                                  title={isGloballyKilled ? '恢复启用该技能' : '高危注意 · 立即熔断技能（Kill-Switch）'}
                                  content={
                                    isGloballyKilled
                                      ? '解除全局急停熔断状态，恢复智能体按既有角色白名单和红线策略调用此技能。'
                                      : '将立刻全局阻断所有智能体调用此技能并写入只追加审计日志，确认无关键运行任务受影响后再操作。'
                                  }
                                />
                              </button>
                            ) : (
                              <span className="text-[#697D9B]">只读</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="pt-4 border-t border-[#DCE5F2] space-y-3">
              <div>
                <h3 className="text-base font-semibold text-[#0D306F] inline-flex items-center gap-1.5">
                  <span>按角色开放技能白名单（RBAC 权限收口）</span>
                  <HelpTip term="RBAC" />
                </h3>
                <p className="text-[13px] text-[#465B78] mt-0.5">
                  可为每个非高管角色收口允许 AI 调用的技能范围；未勾选限制时遵循技能自身默认授权（企业高管 EXECUTIVE 始终保留全局监督权）。
                </p>
              </div>

              {editableRoles.length === 0 ? (
                <EmptyBox title="暂无可配置的非高管角色" desc="可在「组织与权限」中新增业务角色后再分配技能白名单。" />
              ) : (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center gap-2">
                    {editableRoles.map((r) => {
                      const allowCount = dashboard.policy.roleSkillAllowlist[r.code]?.length || 0;
                      const active = selectedRoleCode === r.code;
                      return (
                        <button
                          key={r.code}
                          type="button"
                          onClick={() => setSelectedRoleCode(r.code)}
                          className={`px-3 py-1.5 rounded-lg border text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active
                              ? 'bg-[#21569E] text-white border-[#21569E]'
                              : 'bg-white text-[#0F2544] border-[#DCE5F2] hover:bg-[#EEF4FB]'
                          }`}
                        >
                          {r.name}
                          {allowCount > 0 ? ` · 限 ${allowCount} 项` : ' · 默认开放'}
                        </button>
                      );
                    })}
                  </div>

                  {selectedRoleCode && (
                    <div className="p-4 bg-[#F4F7FB] border border-[#DCE5F2] rounded-lg space-y-3 text-[13px]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-semibold text-[#0D306F]">
                            {editableRoles.find((r) => r.code === selectedRoleCode)?.name || selectedRoleCode}
                          </span>
                          <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                          <span className="text-[#465B78]">
                            {DATA_SCOPE_TEXT[
                              editableRoles.find((r) => r.code === selectedRoleCode)?.dataScope || ''
                            ] || selectedRoleCode}
                          </span>
                        </div>
                        <div className="flex items-center gap-4">
                          <label className="inline-flex items-center gap-1.5 cursor-pointer text-[#0F2544]">
                            <input
                              type="radio"
                              name="roleAllowMode"
                              disabled={!canManage}
                              checked={!roleRestrictedMode}
                              onChange={() => setRoleRestrictedMode(false)}
                              className="accent-[#21569E]"
                            />
                            默认按技能授权开放
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer text-[#0F2544]">
                            <input
                              type="radio"
                              name="roleAllowMode"
                              disabled={!canManage}
                              checked={roleRestrictedMode}
                              onChange={() => {
                                setRoleRestrictedMode(true);
                                if (roleDraftAllowlist.length === 0) {
                                  const firstSafe = dashboard.skills
                                    .filter((s) => !disabledSet.has(s.name) && s.riskLevel !== 'high')
                                    .slice(0, 2)
                                    .map((s) => s.name);
                                  setRoleDraftAllowlist(firstSafe);
                                }
                              }}
                              className="accent-[#21569E]"
                            />
                            仅允许下方勾选技能
                          </label>
                        </div>
                      </div>

                      {roleRestrictedMode && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1">
                          {dashboard.skills.map((sk) => {
                            const checked = roleDraftAllowlist.includes(sk.name);
                            const killed = disabledSet.has(sk.name);
                            return (
                              <label
                                key={sk.name}
                                className="flex items-start gap-2.5 p-2.5 bg-white border border-[#DCE5F2] rounded-lg cursor-pointer hover:border-[#87B0DF] transition-colors"
                              >
                                <input
                                  type="checkbox"
                                  disabled={!canManage}
                                  checked={checked}
                                  onChange={(e) => {
                                    setRoleDraftAllowlist((prev) =>
                                      e.target.checked
                                        ? Array.from(new Set([...prev, sk.name]))
                                        : prev.filter((item) => item !== sk.name)
                                    );
                                  }}
                                  className="mt-0.5 h-4 w-4 accent-[#21569E]"
                                />
                                <span className="min-w-0">
                                  <span className="font-medium text-[#0F2544] block">
                                    {sk.displayName}
                                    {killed ? '（全局已熔断）' : ''}
                                  </span>
                                  <span className="text-[#697D9B] block truncate">
                                    {sk.name} · {sk.riskLevel === 'high' ? '高风险' : '标准'}
                                  </span>
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      )}

                      {canManage && (
                        <div className="flex items-center justify-between gap-2 pt-1">
                          <span className="text-[#465B78]">
                            {roleRestrictedMode
                              ? `已勾选 ${roleDraftAllowlist.length} 项技能；未勾选的技能该角色运行时将被直接拦截。`
                              : '当前角色未设置额外白名单限制（仍受全局急停开关与金额/审批红线约束）。'}
                          </span>
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => void handleSaveRoleAllowlist()}
                            className={btnPrimary}
                          >
                            <Save className="w-4 h-4" />
                            {busy === 'save_role_matrix' ? '保存中...' : '保存角色白名单'}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {subTab === 'simulator' && (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            <form onSubmit={(e) => void handleRunSimulation(e)} className="xl:col-span-5 space-y-3.5">
              <div>
                <h3 className="text-base font-semibold text-[#0D306F]">AI 治理策略实时校验</h3>
                <p className="text-[13px] text-[#465B78] mt-0.5">
                  不消耗大模型 Token，直接调用服务端真实治理引擎测试当前急停开关、角色白名单与金额/写操作红线是否生效。
                </p>
              </div>

              <Field label="模拟调用角色">
                <select
                  value={simForm.roleCode}
                  onChange={(e) => setSimForm({ ...simForm, roleCode: e.target.value })}
                  className={`${selectCls} w-full`}
                >
                  {dashboard.roles.map((r) => (
                    <option key={r.code} value={r.code}>
                      {r.name} ({r.code})
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="模拟调用技能">
                <select
                  value={simForm.skillName}
                  onChange={(e) => setSimForm({ ...simForm, skillName: e.target.value })}
                  className={`${selectCls} w-full`}
                >
                  <option value="">不校验具体技能（仅测金额/动作红线）</option>
                  {dashboard.skills.map((s) => (
                    <option key={s.name} value={s.name}>
                      {s.displayName} ({s.name}){disabledSet.has(s.name) ? ' [已熔断]' : ''}
                    </option>
                  ))}
                </select>
              </Field>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="涉及金额（万元，可选）">
                  <input
                    type="number"
                    min={0}
                    step="any"
                    placeholder="如 80"
                    value={simForm.amountWan}
                    onChange={(e) => setSimForm({ ...simForm, amountWan: e.target.value })}
                    className={`${inputCls} tabular-nums`}
                  />
                </Field>
                <Field label="触发动作类型">
                  <select
                    value={simForm.actionType}
                    onChange={(e) =>
                      setSimForm({
                        ...simForm,
                        actionType: e.target.value as NonNullable<GovernanceSimulationRequest['actionType']>,
                      })
                    }
                    className={`${selectCls} w-full`}
                  >
                    <option value="read_only">只读查询与研判</option>
                    <option value="create_workitem">新建任务 / 整改立项</option>
                    <option value="external_write">外部系统写操作（ERP/OA/外发）</option>
                    <option value="high_risk_approval">高风险审批（P0 / 发现立项）</option>
                  </select>
                </Field>
              </div>

              <button type="submit" disabled={busy !== null} className={btnPrimary}>
                <Play className="w-4 h-4" />
                <span>{busy === 'simulate' ? '正在校验...' : '执行策略校验'}</span>
                <HelpTip
                  invert
                  title="零成本治理策略实时校验"
                  content="不消耗大模型额度，直连服务端治理引擎测试当前配置是否按预期拦截或转人工审批。"
                />
              </button>
            </form>

            <div className="xl:col-span-7 xl:border-l xl:border-[#DCE5F2] xl:pl-6 space-y-3">
              <h3 className="text-base font-semibold text-[#0D306F]">服务端实时判定结果</h3>
              {!simResult ? (
                <EmptyBox
                  title="尚未执行策略校验"
                  desc="在左侧选择角色、技能、金额或写操作类型，点击「执行策略校验」即可看到实时拦截与人审判定链。"
                />
              ) : (
                <div className="space-y-3" role="status" aria-live="polite">
                  <div
                    className={`p-4 rounded-lg border text-[13px] space-y-1.5 ${
                      simResult.verdict === 'blocked'
                        ? 'bg-red-50 border-red-200 text-red-700'
                        : simResult.verdict === 'escalated_to_human'
                          ? 'bg-amber-50 border-amber-200 text-amber-800'
                          : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
                        {simResult.verdict === 'blocked' ? (
                          <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
                        ) : simResult.verdict === 'escalated_to_human' ? (
                          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                        ) : (
                          <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                        )}
                        {simResult.verdictLabel}
                      </span>
                      <span className="tabular-nums opacity-80">{simResult.evaluatedAt}</span>
                    </div>
                    <p className="leading-relaxed">{simResult.summary}</p>
                    <div className="opacity-85 tabular-nums">
                      角色：{simResult.roleName} ({simResult.roleCode})
                      {simResult.skillDisplayName ? ` · 技能：${simResult.skillDisplayName}` : ''}
                      {simResult.amountWan !== null ? ` · 金额：${simResult.amountWan} 万元` : ''}
                    </div>
                  </div>

                  <div className="divide-y divide-[#DCE5F2] border border-[#DCE5F2] rounded-lg bg-white text-[13px]">
                    {simResult.triggeredRules.map((rule, idx) => (
                      <div key={`${rule.ruleId}_${idx}`} className="p-3 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#0F2544]">{rule.title}</span>
                          <span
                            className={`font-medium whitespace-nowrap shrink-0 ${
                              rule.effect === 'block'
                                ? 'text-red-700'
                                : rule.effect === 'escalate'
                                  ? 'text-amber-700'
                                  : 'text-[#0D9478]'
                            }`}
                          >
                            {rule.effect === 'block'
                              ? '阻断执行'
                              : rule.effect === 'escalate'
                                ? '强制人工审批'
                                : '通过'}
                          </span>
                        </div>
                        <p className="text-[#465B78] leading-relaxed">{rule.detail}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {subTab === 'approvals_audit' && (
          <div className="space-y-6">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-semibold text-[#0D306F]">
                    待人工放行的智能体动作（{dashboard.pendingActions.length}）
                  </h3>
                  <p className="text-[13px] text-[#465B78] mt-0.5">
                    目标自主智能体产出的建单与外部提醒动作默认全部挂起于此，需人工核验七要素后批准或直接驳回。
                  </p>
                </div>
                <button type="button" onClick={onNavigateGoalAgent} className={btnSecondary}>
                  前往 AI 专项排查
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </div>

              {dashboard.pendingActions.length === 0 ? (
                <EmptyBox
                  title="当前暂无待放行的智能体提案动作"
                  desc="当目标自主智能体识别出高风险整改或外部预警建议时，会按治理红线自动挂起在此等待人工批复。"
                />
              ) : (
                <div className="divide-y divide-[#DCE5F2] border border-[#DCE5F2] rounded-lg text-[13px]">
                  {dashboard.pendingActions.map((act) => (
                    <div
                      key={`${act.missionId}_${act.actionId}`}
                      className="p-3.5 flex flex-wrap items-start justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="font-semibold text-[#0F2544]">{act.title}</div>
                        <div className="text-[#697D9B] tabular-nums">
                          {act.focusArea}
                          <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                          {act.actionType === 'send_external_reminder' ? '外部预警外发' : '整改建单（需七要素）'}
                          <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                          <span className={act.riskLevel === 'high' ? 'text-red-700 font-medium' : ''}>
                            {act.riskLevel === 'high' ? '高风险待批' : '标准待批'}
                          </span>
                          <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                          发起人：{act.createdBy} · {act.createdAt}
                        </div>
                        <p className="text-[#465B78] leading-relaxed">{act.detail}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button type="button" onClick={onNavigateGoalAgent} className={btnSecondary}>
                          核验并批准
                        </button>
                        {canManage && (
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() =>
                              void handleRejectPendingAction(act.missionId, act.actionId, act.title)
                            }
                            className={btnDanger}
                          >
                            <span>{busy === `reject_${act.actionId}` ? '处理中...' : '驳回'}</span>
                            <HelpTip
                              tone="caution"
                              title="注意 · 驳回智能体提案动作"
                              content="驳回后该整改建单或外部预警不会被执行，驳回记录将永久归档至只追加审计流水。"
                            />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-[#DCE5F2] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-semibold text-[#0D306F]">
                    AI 治理变更与安全拦截审计流水（数据库只追加保护）
                  </h3>
                  <p className="text-[13px] text-[#465B78] mt-0.5">
                    由底层 SQLite 触发器禁止篡改与删除，完整留痕策略变更、技能熔断与运行期越权拦截。
                  </p>
                </div>
                <TabStrip
                  active={auditFilter}
                  onChange={setAuditFilter}
                  tabs={[
                    { id: 'all', label: '全部记录', count: dashboard.recentAudits.length },
                    {
                      id: 'blocked',
                      label: '安全拦截',
                      count: dashboard.recentAudits.filter(
                        (a) => a.result === '拒绝' || a.action.includes('拦截')
                      ).length,
                    },
                    {
                      id: 'policy_change',
                      label: '策略与技能变更',
                      count: dashboard.recentAudits.filter(
                        (a) => a.action.includes('治理') || a.action.includes('技能')
                      ).length,
                    },
                  ]}
                />
              </div>

              {filteredAudits.length === 0 ? (
                <EmptyBox
                  title="当前筛选下暂无治理审计流水"
                  desc="修改治理策略、熔断某个技能或触发越权拦截后，系统会自动写入不可篡改审计记录。"
                />
              ) : (
                <div className="overflow-x-auto border border-[#DCE5F2] rounded-lg cv-auto">
                  <table className="w-full text-left border-collapse text-[13px]">
                    <thead>
                      <tr className="bg-[#F4F7FB] border-b border-[#DCE5F2] text-[#465B78]">
                        <th className="py-2.5 px-3 font-semibold whitespace-nowrap">时间</th>
                        <th className="py-2.5 px-3 font-semibold whitespace-nowrap">执行主体</th>
                        <th className="py-2.5 px-3 font-semibold whitespace-nowrap">动作与结果</th>
                        <th className="py-2.5 px-3 font-semibold">治理详情</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#DCE5F2]">
                      {filteredAudits.map((log) => (
                        <tr key={log.id} className="hover:bg-[#F4F7FB]/60 transition-colors">
                          <td className="py-2.5 px-3 text-[#697D9B] whitespace-nowrap tabular-nums">
                            {log.timestamp}
                          </td>
                          <td className="py-2.5 px-3 text-[#0F2544] whitespace-nowrap">
                            {log.actorName}
                            <span aria-hidden="true" className="mx-1 text-[#B8D0EC]">·</span>
                            <span className="text-[#697D9B]">
                              {log.actorType === 'agent' ? '智能体' : log.actorType === 'system' ? '系统' : '人工'}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className="font-medium text-[#0F2544]">{log.action}</span>
                            <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                            <span
                              className={
                                log.result === '拒绝' || log.result === '失败'
                                  ? 'text-red-700 font-medium'
                                  : 'text-[#0D9478] font-medium'
                              }
                            >
                              {log.result || '成功'}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-[#465B78] leading-relaxed">{log.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

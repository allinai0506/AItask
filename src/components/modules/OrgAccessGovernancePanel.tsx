import {
  CheckCircle2,
  Clock,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  AccessSimulationResult,
  DelegationScopeType,
  EffectiveAccessReport,
  PermissionDelegation,
} from '../../types/domain';
import { JitAccessModal } from '../shared/JitAccessModal';
import { NativeDialog } from '../shared/NativeDialog';
import {
  btnDanger,
  btnPrimary,
  btnSecondary,
  Card,
  EmptyBox,
  Field,
  HelpTip,
  inputCls,
  NoticeBar,
  selectCls,
} from '../shared/ui';
import {
  ApprovalsAndRecertificationPanel,
  ResourceAclAndAbacPanel,
  SodRulesManagementPanel,
  SubAdminManagementPanel,
} from './OrgEnterpriseCompliancePanels';
import { getConfidentialityLabel } from './OrgRolesMatrixPanel';

interface HydratedDelegation extends PermissionDelegation {
  effectiveStatus: 'active' | 'scheduled' | 'expired' | 'revoked';
  scopeLabel: string;
  delegatorName: string;
  delegatorTitle: string;
  delegatorDepartmentName: string;
  delegateName: string;
  delegateTitle: string;
  delegateDepartmentName: string;
  roleName: string | null;
}

const DELEGATION_SCOPE_OPTIONS: ReadonlyArray<{
  value: DelegationScopeType;
  label: string;
  desc: string;
}> = [
  {
    value: 'all_approvals',
    label: '审批代签（任务/流程/高风险审批）',
    desc: '请假或出差期间授权代理人代为审批工作流、交付验收与洞察立项',
  },
  {
    value: 'department_management',
    label: '部门日常管理代管',
    desc: '临时授权代理人管理委托人所属部门的工作事项、项目与部门看板',
  },
  {
    value: 'role_permissions',
    label: '指定角色权限代理',
    desc: '仅代理委托人名下某一指定业务角色权限（自动剔除三员治理权限）',
  },
];

const SIMULATION_PERMISSION_OPTIONS: ReadonlyArray<{ code: string; label: string }> = [
  { code: 'workitem:read', label: '查看工作事项 (workitem:read)' },
  { code: 'workitem:write', label: '新建与编辑任务 (workitem:write)' },
  { code: 'workitem:accept', label: '任务验收终审 (workitem:accept)' },
  { code: 'project:write', label: '管理项目与成员 (project:write)' },
  { code: 'workflow:approve', label: '审批工作流节点 (workflow:approve)' },
  { code: 'agent:execute_high_risk', label: '高风险智能体审批 (agent:execute_high_risk)' },
  { code: 'analytics:department', label: '部门效能看板 (analytics:department)' },
  { code: 'analytics:enterprise', label: '全企业经营看板 (analytics:enterprise)' },
  { code: 'field:sensitive_read', label: '查看敏感字段明文 (field:sensitive_read)' },
  { code: 'role:manage', label: '角色与授权管理 (role:manage)' },
  { code: 'org:manage', label: '组织架构与系统配置 (org:manage)' },
  { code: 'audit:read', label: '查看审计日志 (audit:read)' },
];

function toLocalDatetimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function OrgAccessGovernancePanel() {
  const {
    users,
    departments,
    roles,
    workItems,
    projects,
    currentUserId,
    permissions,
    refreshBootstrap,
  } = useAppStore();

  const canManageRoles = permissions.includes('role:manage');
  const canInspectAny = canManageRoles || permissions.includes('audit:read');

  const [subMode, setSubMode] = useState<'inspector' | 'sod' | 'delegations' | 'sub_admins' | 'acl_abac' | 'compliance'>('inspector');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [jitOpen, setJitOpen] = useState(false);

  // ---- Effective Access Inspector & Simulator state ----
  const [selectedUserId, setSelectedUserId] = useState<string>(currentUserId || users[0]?.id || '');
  const [report, setReport] = useState<EffectiveAccessReport | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);

  const [simTargetType, setSimTargetType] = useState<'permission' | 'department' | 'workitem' | 'project'>('department');
  const [simMode, setSimMode] = useState<'read' | 'write'>('read');
  const [simPermission, setSimPermission] = useState<string>('field:sensitive_read');
  const [simDepartmentId, setSimDepartmentId] = useState<string>(departments[0]?.id || '');
  const [simWorkItemId, setSimWorkItemId] = useState<string>(workItems[0]?.id || '');
  const [simProjectId, setSimProjectId] = useState<string>(projects[0]?.id || '');
  const [simRunning, setSimRunning] = useState(false);
  const [simResult, setSimResult] = useState<AccessSimulationResult | null>(null);

  // ---- Delegations state ----
  const [delegations, setDelegations] = useState<HydratedDelegation[]>([]);
  const [loadingDelegations, setLoadingDelegations] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [formState, setFormState] = useState(() => {
    const now = new Date();
    const next7 = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    return {
      delegatorUserId: currentUserId || users[0]?.id || '',
      delegateUserId: '',
      scopeType: 'department_management' as DelegationScopeType,
      roleId: '',
      startsAt: toLocalDatetimeInput(now),
      expiresAt: toLocalDatetimeInput(next7),
      reason: '',
    };
  });

  const activeUsers = useMemo(() => users.filter((u) => u.active), [users]);

  const effectiveInspectUserId = canInspectAny
    ? selectedUserId || currentUserId || users[0]?.id || ''
    : currentUserId || '';

  const loadEffectiveReport = useCallback(async (uid: string) => {
    if (!uid) return;
    setLoadingReport(true);
    try {
      const res = await apiRequest<{ report: EffectiveAccessReport }>(
        `/rbac/effective-access/${encodeURIComponent(uid)}`
      );
      setReport(res.report);
      setSimResult(null);
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof ApiRequestError ? err.message : '加载有效权限诊断失败',
      });
    } finally {
      setLoadingReport(false);
    }
  }, []);

  const loadDelegations = useCallback(async () => {
    setLoadingDelegations(true);
    try {
      const res = await apiRequest<{ delegations: HydratedDelegation[] }>('/rbac/delegations');
      setDelegations(res.delegations || []);
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof ApiRequestError ? err.message : '加载代理委托列表失败',
      });
    } finally {
      setLoadingDelegations(false);
    }
  }, []);

  useEffect(() => {
    if (effectiveInspectUserId) void loadEffectiveReport(effectiveInspectUserId);
  }, [effectiveInspectUserId, loadEffectiveReport]);

  useEffect(() => {
    void loadDelegations();
  }, [loadDelegations]);

  const runSimulation = async (e: FormEvent) => {
    e.preventDefault();
    if (!effectiveInspectUserId) return;
    setSimRunning(true);
    setNotice(null);
    try {
      const res = await apiRequest<{ result: AccessSimulationResult }>('/rbac/simulate-access', {
        method: 'POST',
        body: {
          userId: effectiveInspectUserId,
          targetType: simTargetType,
          mode: simMode,
          permission: simTargetType === 'permission' ? simPermission : undefined,
          departmentId: simTargetType === 'department' ? simDepartmentId : undefined,
          workItemId: simTargetType === 'workitem' ? simWorkItemId : undefined,
          projectId: simTargetType === 'project' ? simProjectId : undefined,
        },
      });
      setSimResult(res.result);
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof ApiRequestError ? err.message : '访问模拟校验失败',
      });
    } finally {
      setSimRunning(false);
    }
  };

  const delegatorRoles = useMemo(() => {
    const delegator = users.find((u) => u.id === formState.delegatorUserId);
    if (!delegator) return [];
    const rids = delegator.roleIds && delegator.roleIds.length > 0 ? delegator.roleIds : [delegator.roleId];
    return roles.filter((r) => rids.includes(r.id));
  }, [users, roles, formState.delegatorUserId]);

  const applyQuickDuration = (days: number) => {
    const start = new Date();
    const end = new Date(start.getTime() + days * 24 * 60 * 60 * 1000);
    setFormState((prev) => ({
      ...prev,
      startsAt: toLocalDatetimeInput(start),
      expiresAt: toLocalDatetimeInput(end),
    }));
  };

  const handleCreateDelegation = async (e: FormEvent) => {
    e.preventDefault();
    setBusyId('create');
    setNotice(null);
    try {
      await apiRequest('/rbac/delegations', {
        method: 'POST',
        body: {
          delegatorUserId: canManageRoles ? formState.delegatorUserId : currentUserId,
          delegateUserId: formState.delegateUserId,
          scopeType: formState.scopeType,
          roleId: formState.scopeType === 'role_permissions' ? formState.roleId : null,
          startsAt: new Date(formState.startsAt).toISOString(),
          expiresAt: new Date(formState.expiresAt).toISOString(),
          reason: formState.reason.trim(),
        },
      });
      setCreateOpen(false);
      setFormState((prev) => ({ ...prev, delegateUserId: '', roleId: '', reason: '' }));
      setNotice({ type: 'success', text: '代理委托已生效并写入不可篡改审计日志' });
      await Promise.all([loadDelegations(), loadEffectiveReport(effectiveInspectUserId), refreshBootstrap()]);
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof ApiRequestError ? err.message : '创建代理委托失败',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokeDelegation = async (id: string) => {
    setBusyId(id);
    setNotice(null);
    try {
      await apiRequest(`/rbac/delegations/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: {} });
      setNotice({ type: 'success', text: '已提前撤销代理委托，受托人代理权限即刻失效' });
      await Promise.all([loadDelegations(), loadEffectiveReport(effectiveInspectUserId), refreshBootstrap()]);
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof ApiRequestError ? err.message : '撤销代理委托失败',
      });
    } finally {
      setBusyId(null);
    }
  };

  const activeDelegationCount = useMemo(
    () => delegations.filter((d) => d.effectiveStatus === 'active').length,
    [delegations]
  );

  return (
    <div className="space-y-4">
      <NoticeBar notice={notice} onClose={() => setNotice(null)} />

      {/* Sub-navigation bar */}
      <Card className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSubMode('inspector')}
            className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-[13px] transition-colors cursor-pointer ${
              subMode === 'inspector'
                ? 'bg-[#EEF4FB] text-[#0D306F] font-semibold border border-[#C6D8EE]'
                : 'text-[#465B78] font-medium hover:text-[#0D306F]'
            }`}
          >
            <span>有效权限诊断与模拟</span>
            <HelpTip
              title="有效权限诊断与模拟"
              content="查看任意成员合并后的最终生效角色、按人绑定作用域、部门可见边界与密级上限，并实时模拟访问判定。"
            />
          </button>
          <button
            type="button"
            onClick={() => setSubMode('sod')}
            className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-[13px] transition-colors cursor-pointer ${
              subMode === 'sod'
                ? 'bg-[#EEF4FB] text-[#0D306F] font-semibold border border-[#C6D8EE]'
                : 'text-[#465B78] font-medium hover:text-[#0D306F]'
            }`}
          >
            <span>角色互斥规则 (SoD)</span>
            <HelpTip
              term="SoD"
              title="角色互斥规则 (SoD · 职责分离)"
              content="管理内置三员互斥及自定义角色/权限冲突组，触发冲突时在建人、改角、代理委托与提权全入口强制硬拦截。"
            />
          </button>
          <button
            type="button"
            onClick={() => setSubMode('delegations')}
            className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-[13px] transition-colors cursor-pointer tabular-nums ${
              subMode === 'delegations'
                ? 'bg-[#EEF4FB] text-[#0D306F] font-semibold border border-[#C6D8EE]'
                : 'text-[#465B78] font-medium hover:text-[#0D306F]'
            }`}
          >
            <span>代理委托 ({activeDelegationCount})</span>
            <HelpTip
              title="临时代理委托台账"
              content="请假或出差期间临时委托同事代为审批或代管部门；严格单跳禁止转委托，自动剔除三员管理权，到期自动回收。"
            />
          </button>
          <button
            type="button"
            onClick={() => setSubMode('sub_admins')}
            className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-[13px] transition-colors cursor-pointer ${
              subMode === 'sub_admins'
                ? 'bg-[#EEF4FB] text-[#0D306F] font-semibold border border-[#C6D8EE]'
                : 'text-[#465B78] font-medium hover:text-[#0D306F]'
            }`}
          >
            <span>子公司分级子管理员</span>
            <HelpTip
              title="子公司分级子管理员"
              content="为子公司/事业部委派分级子管理员，仅可管理其管辖部门子树内的组织与成员，不可越界触达总部或高管。"
            />
          </button>
          <button
            type="button"
            onClick={() => setSubMode('acl_abac')}
            className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-[13px] transition-colors cursor-pointer ${
              subMode === 'acl_abac'
                ? 'bg-[#EEF4FB] text-[#0D306F] font-semibold border border-[#C6D8EE]'
                : 'text-[#465B78] font-medium hover:text-[#0D306F]'
            }`}
          >
            <span>资源白名单与 ABAC</span>
            <HelpTip
              term="ABAC"
              title="资源白名单（ACL）与 ABAC 规则"
              content="针对单条任务/项目/文档配置白/黑名单（ACL），或按密级、部门、标签设置动态属性规则（ABAC），严格遵循拒绝优先。"
            />
          </button>
          <button
            type="button"
            onClick={() => setSubMode('compliance')}
            className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-[13px] transition-colors cursor-pointer ${
              subMode === 'compliance'
                ? 'bg-[#EEF4FB] text-[#0D306F] font-semibold border border-[#C6D8EE]'
                : 'text-[#465B78] font-medium hover:text-[#0D306F]'
            }`}
          >
            <span>双人审批与季度复核</span>
            <HelpTip
              title="双人审批与季度权限复核"
              content="审批高危权限变更与业务侧 JIT 临时提权申请（四眼原则严禁自批），并发起季度存量权限盘点一键回收。"
            />
          </button>
        </div>

        <div className="flex items-center gap-2">
          {subMode === 'inspector' && (
            <>
              <select
                value={effectiveInspectUserId}
                disabled={!canInspectAny}
                onChange={(e) => setSelectedUserId(e.target.value)}
                className={`${selectCls} min-w-[220px]`}
                aria-label="选择要诊断的成员"
              >
                {users.map((u) => {
                  const deptName = departments.find((d) => d.id === u.departmentId)?.name || '未分配';
                  return (
                    <option key={u.id} value={u.id}>
                      {u.name}（{deptName} · {u.title}）
                    </option>
                  );
                })}
              </select>
              <button
                type="button"
                disabled={loadingReport}
                onClick={() => void loadEffectiveReport(effectiveInspectUserId)}
                className={btnSecondary}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingReport ? 'animate-spin' : ''}`} />
                重新计算
              </button>
              <button
                type="button"
                onClick={() => setJitOpen(true)}
                className={btnPrimary}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>JIT 临时提权</span>
                <HelpTip
                  term="JIT"
                  invert
                  title="JIT · 即时按需临时提权"
                  content="日常保持最小权限，业务临时需要时自助申请 24h / 3天 / 7天限时权限，经双人复核审批后生效，到期自动回收。"
                />
              </button>
            </>
          )}
          {subMode === 'delegations' && (
            <button
              type="button"
              onClick={() => {
                applyQuickDuration(7);
                setFormState((prev) => ({
                  ...prev,
                  delegatorUserId: currentUserId || activeUsers[0]?.id || '',
                }));
                setCreateOpen(true);
              }}
              className={btnPrimary}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新建代理委托</span>
              <HelpTip
                invert
                title="新建临时代理委托"
                content="指定受托人在限定时间窗内代为审批或代管部门；严格单跳禁止转委托，自动剔除三员管理权。"
              />
            </button>
          )}
        </div>
      </Card>

      {/* Panel A: Effective Access Inspector & Live Access Simulator */}
      {subMode === 'inspector' && (
        <div className="space-y-4">
          {report ? (
            <>
              {/* Summary Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <Card className="p-3.5">
                  <div className="text-xs text-[#697D9B]">当前生效角色来源</div>
                  <div className="text-xl font-semibold text-[#0D306F] mt-1 tabular-nums">
                    {report.activeRoles.length} 个
                  </div>
                  <div className="text-xs text-[#697D9B] mt-0.5 tabular-nums">
                    直授 {report.activeRoles.filter((r) => r.source === 'direct').length} · 代理{' '}
                    {report.activeRoles.filter((r) => r.source === 'delegated').length} · 已过期{' '}
                    {report.expiredGrants.length}
                  </div>
                </Card>
                <Card className="p-3.5">
                  <div className="text-xs text-[#697D9B]">合并后有效动作权限</div>
                  <div className="text-xl font-semibold text-[#0D306F] mt-1 tabular-nums">
                    {report.permissions.length} / 38
                  </div>
                  <div className="text-xs text-[#697D9B] mt-0.5">
                    {report.isEnterpriseScope
                      ? '全企业数据范围'
                      : report.isStrictSelfOnly
                        ? '严格仅本人数据'
                        : `可读 ${report.readableDepartments.length} 部门 · 可管 ${report.manageableDepartments.length} 部门`}
                  </div>
                </Card>
                <Card className="p-3.5">
                  <div className="text-xs text-[#697D9B]">密级访问上限</div>
                  <div className="text-xl font-semibold text-[#0D306F] mt-1">
                    {getConfidentialityLabel(report.maxConfidentialityLevel)}级
                  </div>
                  <div className="text-xs text-[#697D9B] mt-0.5">
                    {report.maxConfidentialityLevel === 'top_secret'
                      ? '普通 / 机密 / 绝密均可访问'
                      : report.maxConfidentialityLevel === 'confidential'
                        ? '可访问普通与机密，拦截绝密'
                        : '仅可访问普通公开数据'}
                  </div>
                </Card>
                <Card className="p-3.5">
                  <div className="text-xs text-[#697D9B]">敏感字段（邮箱明文）</div>
                  <div
                    className={`text-xl font-semibold mt-1 ${
                      report.canViewSensitiveFields ? 'text-[#0D9478]' : 'text-[#465B78]'
                    }`}
                  >
                    {report.canViewSensitiveFields ? '允许明文' : '自动脱敏'}
                  </div>
                  <div className="text-xs text-[#697D9B] mt-0.5">
                    {report.canViewSensitiveFields
                      ? '已持有 field:sensitive_read 权限'
                      : '他人邮箱自动掩码保护'}
                  </div>
                </Card>
              </div>

              <div className="grid grid-cols-1 xl:grid-cols-[1.15fr_1fr] gap-4 items-start">
                {/* Left: Role Sources & Effective Department Scope */}
                <div className="space-y-4">
                  <Card className="overflow-hidden">
                    <div className="px-4 py-3 border-b border-[#DCE5F2] flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-[13px] font-semibold text-[#0D306F]">
                          授权来源拆解 · {report.user.name}（主部门：{report.user.departmentName}）
                        </div>
                        <div className="text-xs text-[#697D9B] mt-0.5 flex flex-wrap items-center gap-x-2">
                          <span>
                            身份：{report.user.employmentType === 'external' ? '外部/外包协作者（已开启通讯录与全员知识隔离）' : '内部正式员工'}
                          </span>
                          {report.user.directManagerName && (
                            <span>· 直属上级：{report.user.directManagerName}</span>
                          )}
                          {report.user.secondaryDepartmentNames && report.user.secondaryDepartmentNames.length > 0 && (
                            <span>· 兼职/分管：{report.user.secondaryDepartmentNames.join('、')}</span>
                          )}
                        </div>
                      </div>
                      <span className="text-xs text-[#697D9B] tabular-nums">
                        {report.user.active ? '在职生效' : '账号已停用'}
                      </span>
                    </div>
                    <div className="divide-y divide-[#EEF4FB]">
                      {report.activeRoles.map((r, idx) => (
                        <div key={`${r.id}-${r.source}-${idx}`} className="px-4 py-3 flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-[13px] font-medium text-[#0F2544]">
                              {r.name}{' '}
                              <span className="text-xs font-mono text-[#697D9B]">{r.code}</span>
                            </div>
                            <div className="text-xs text-[#697D9B] mt-0.5">
                              {r.source === 'delegated'
                                ? `代理委托自 ${r.delegatorName || '委托人'}`
                                : '直接角色授权'}{' '}
                              · {r.dataScopeLabel} · {getConfidentialityLabel(r.maxConfidentialityLevel)}级上限
                            </div>
                            {r.scopeDepartmentNames && r.scopeDepartmentNames.length > 0 && (
                              <div className="text-xs text-[#21569E] mt-0.5">
                                按人绑定管辖作用域：{r.scopeDepartmentNames.join('、')}
                              </div>
                            )}
                          </div>
                          <div className="text-xs text-right shrink-0 tabular-nums">
                            {r.expiresAt ? (
                              <span className="text-[#21569E] font-medium inline-flex items-center gap-1">
                                <Clock className="w-3 h-3" />
                                至 {r.expiresAt.slice(0, 10)}
                              </span>
                            ) : (
                              <span className="text-[#697D9B]">永久有效</span>
                            )}
                          </div>
                        </div>
                      ))}
                      {report.expiredGrants.map((eg) => (
                        <div key={`exp-${eg.roleId}`} className="px-4 py-2.5 bg-[#FFF7F7] flex items-center justify-between gap-3">
                          <div className="text-xs text-rose-800">
                            已失效临时角色：{eg.roleName}（已于 {eg.expiresAt.slice(0, 16).replace('T', ' ')} 自动过期）
                          </div>
                          <span className="text-xs text-rose-700 font-medium shrink-0">未计入权限</span>
                        </div>
                      ))}
                      {report.subAdminScope && (
                        <div className="px-4 py-2.5 bg-[#F0F7FF] flex items-center justify-between gap-3">
                          <div className="text-xs text-[#0D306F]">
                            子公司分级子管理员：管辖 {report.subAdminScope.scopeDepartments.map((d) => d.name).join(' · ')}（可授密级上限：
                            {getConfidentialityLabel(report.subAdminScope.maxAssignableClearance)}级）
                          </div>
                          <span className="text-xs text-[#21569E] font-medium shrink-0">分级委派生效中</span>
                        </div>
                      )}
                    </div>
                  </Card>

                  <Card className="p-4 space-y-3">
                    <div className="text-[13px] font-semibold text-[#0D306F]">有效组织与部门数据边界</div>
                    {report.isEnterpriseScope ? (
                      <div className="text-[13px] text-[#0F2544]">
                        全企业数据范围（覆盖全部 {departments.length} 个部门，仍受数据密级上限「
                        {getConfidentialityLabel(report.maxConfidentialityLevel)}级」约束）
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                        <div className="p-3 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2] space-y-1">
                          <div className="font-semibold text-[#0D306F] tabular-nums">
                            可管理部门（{report.manageableDepartments.length}）
                          </div>
                          <div className="text-[#465B78] leading-relaxed">
                            {report.manageableDepartments.length > 0
                              ? report.manageableDepartments.map((d) => d.name).join(' · ')
                              : '无部门级管理权限（仅本人/项目维度）'}
                          </div>
                        </div>
                        <div className="p-3 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2] space-y-1">
                          <div className="font-semibold text-[#0D306F] tabular-nums">
                            可读取部门（{report.readableDepartments.length}）
                          </div>
                          <div className="text-[#465B78] leading-relaxed">
                            {report.readableDepartments.length > 0
                              ? report.readableDepartments.map((d) => d.name).join(' · ')
                              : '仅限本人参与的任务与项目'}
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="pt-2 border-t border-[#EEF4FB] space-y-1.5">
                      <div className="text-xs font-semibold text-[#0D306F] tabular-nums">
                        有效功能权限清单（{report.permissions.length} 项）
                      </div>
                      <div className="text-xs font-mono text-[#465B78] leading-relaxed break-words">
                        {report.permissions.length > 0 ? report.permissions.join(' · ') : '无有效动作权限'}
                      </div>
                    </div>
                  </Card>
                </div>

                {/* Right: Interactive Live Access Simulator */}
                <Card className="p-4 space-y-4">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#21569E]" />
                    <div>
                      <div className="text-[13px] font-semibold text-[#0D306F]">实时访问模拟器</div>
                      <div className="text-xs text-[#697D9B]">
                        调用服务端真实安全引擎校验「{report.user.name}」对任意动作、部门、任务或项目的准入结果
                      </div>
                    </div>
                  </div>

                  <form onSubmit={(e) => void runSimulation(e)} className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <Field label="模拟对象类型">
                        <select
                          value={simTargetType}
                          onChange={(e) => {
                            setSimTargetType(e.target.value as 'permission' | 'department' | 'workitem' | 'project');
                            setSimResult(null);
                          }}
                          className={`${selectCls} w-full`}
                        >
                          <option value="department">部门数据边界</option>
                          <option value="permission">功能动作权限</option>
                          <option value="workitem">工作事项（含密级校验）</option>
                          <option value="project">项目（含密级与 ACL 校验）</option>
                        </select>
                      </Field>

                      {simTargetType !== 'permission' && (
                        <Field label="访问模式">
                          <select
                            value={simMode}
                            onChange={(e) => setSimMode(e.target.value as 'read' | 'write')}
                            className={`${selectCls} w-full`}
                          >
                            <option value="read">只读查看 (read)</option>
                            <option value="write">编辑与管理 (write)</option>
                          </select>
                        </Field>
                      )}
                    </div>

                    {simTargetType === 'permission' && (
                      <Field label="选择校验动作">
                        <select
                          value={simPermission}
                          onChange={(e) => setSimPermission(e.target.value)}
                          className={`${selectCls} w-full`}
                        >
                          {SIMULATION_PERMISSION_OPTIONS.map((opt) => (
                            <option key={opt.code} value={opt.code}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </Field>
                    )}

                    {simTargetType === 'department' && (
                      <Field label="选择目标部门">
                        <select
                          value={simDepartmentId}
                          onChange={(e) => setSimDepartmentId(e.target.value)}
                          className={`${selectCls} w-full`}
                        >
                          {departments.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.name}（{d.code}）
                            </option>
                          ))}
                        </select>
                      </Field>
                    )}

                    {simTargetType === 'workitem' && (
                      <Field label="选择目标工作事项">
                        <select
                          value={simWorkItemId}
                          onChange={(e) => setSimWorkItemId(e.target.value)}
                          className={`${selectCls} w-full`}
                        >
                          {workItems.map((w) => (
                            <option key={w.id} value={w.id}>
                              [{w.id}] {w.title}（{getConfidentialityLabel(w.confidentialityLevel)}级）
                            </option>
                          ))}
                        </select>
                      </Field>
                    )}

                    {simTargetType === 'project' && (
                      <Field label="选择目标项目">
                        <select
                          value={simProjectId}
                          onChange={(e) => setSimProjectId(e.target.value)}
                          className={`${selectCls} w-full`}
                        >
                          {projects.map((p) => (
                            <option key={p.id} value={p.id}>
                              [{p.code}] {p.name}（{getConfidentialityLabel(p.confidentialityLevel)}级）
                            </option>
                          ))}
                        </select>
                      </Field>
                    )}

                    <button type="submit" disabled={simRunning} className={btnPrimary}>
                      <Play className="w-3.5 h-3.5" />
                      <span>{simRunning ? '正在校验...' : '运行实时访问判定'}</span>
                      <HelpTip
                        invert
                        title="服务端实时权限模拟"
                        content="直连服务端真实安全引擎重算最终放行或拦截结论，只读演练，不会产生任何实际权限或数据改动。"
                      />
                    </button>
                  </form>

                  {simResult && (
                    <div
                      className={`p-3.5 rounded-lg border space-y-2 ${
                        simResult.allowed
                          ? 'bg-[#F0FDF9] border-[#A7F3D0]'
                          : 'bg-[#FFF5F5] border-[#FECACA]'
                      }`}
                    >
                      <div className="flex items-center gap-2 text-[13px] font-semibold">
                        {simResult.allowed ? (
                          <CheckCircle2 className="w-4 h-4 text-[#0D9478] shrink-0" />
                        ) : (
                          <XCircle className="w-4 h-4 text-rose-700 shrink-0" />
                        )}
                        <span className={simResult.allowed ? 'text-[#065F46]' : 'text-rose-800'}>
                          {simResult.summary}
                        </span>
                      </div>
                      <ul className="space-y-1 text-xs text-[#465B78] pl-6 list-disc">
                        {simResult.reasons.map((r, i) => (
                          <li key={i}>{r}</li>
                        ))}
                      </ul>
                      <div className="text-xs text-[#697D9B] pt-1 border-t border-black/5">
                        当前有效密级：{getConfidentialityLabel(simResult.effectiveClearance)}级 · 生效范围：
                        {simResult.effectiveScopes.join(' / ')}
                      </div>
                    </div>
                  )}
                </Card>
              </div>
            </>
          ) : (
            <EmptyBox title={loadingReport ? '正在计算有效权限...' : '暂无诊断数据'} />
          )}
        </div>
      )}

      {/* Panel B: Acting Permission Delegations */}
      {subMode === 'delegations' && (
        <Card className="overflow-hidden">
          <div className="px-4 py-3 border-b border-[#DCE5F2] flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[13px] font-semibold text-[#0D306F]">请假 / 临时代理委托台账</div>
              <div className="text-xs text-[#697D9B]">
                代理权限严格单跳生效（禁止二次转委托）、自动剔除三员治理权限且密级封顶为机密，到期自动回收
              </div>
            </div>
            <button
              type="button"
              disabled={loadingDelegations}
              onClick={() => void loadDelegations()}
              className={btnSecondary}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingDelegations ? 'animate-spin' : ''}`} />
              刷新
            </button>
          </div>

          {delegations.length === 0 ? (
            <div className="p-6">
              <EmptyBox
                title="暂无代理委托记录"
                desc="当负责人请假或出差时，可点击右上角「新建代理委托」指定受托人在限定时间窗内代为审批或代管部门。"
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="bg-[#F7FAFE] border-b border-[#DCE5F2] text-xs text-[#697D9B]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">委托人 → 受托人</th>
                    <th className="px-4 py-2.5 font-medium">代理范围</th>
                    <th className="px-4 py-2.5 font-medium">生效时间窗</th>
                    <th className="px-4 py-2.5 font-medium">事由</th>
                    <th className="px-4 py-2.5 font-medium">状态</th>
                    <th className="px-4 py-2.5 font-medium text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF4FB]">
                  {delegations.map((d) => {
                    const canRevoke =
                      d.effectiveStatus === 'active' &&
                      (canManageRoles || d.delegatorUserId === currentUserId || d.createdBy === currentUserId);
                    const statusLabel =
                      d.effectiveStatus === 'active'
                        ? '生效中'
                        : d.effectiveStatus === 'scheduled'
                          ? '待生效'
                          : d.effectiveStatus === 'expired'
                            ? '已到期'
                            : '已撤销';
                    const statusColor =
                      d.effectiveStatus === 'active'
                        ? 'text-[#0D9478] font-medium'
                        : d.effectiveStatus === 'scheduled'
                          ? 'text-[#21569E] font-medium'
                          : 'text-[#697D9B]';
                    return (
                      <tr key={d.id} className="hover:bg-[#F7FAFE]">
                        <td className="px-4 py-3">
                          <div className="font-medium text-[#0F2544]">
                            {d.delegatorName} → {d.delegateName}
                          </div>
                          <div className="text-xs text-[#697D9B]">
                            {d.delegatorDepartmentName} → {d.delegateDepartmentName}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="text-[#0D306F] font-medium">{d.scopeLabel}</div>
                          {d.roleName && <div className="text-xs text-[#697D9B]">代理角色：{d.roleName}</div>}
                        </td>
                        <td className="px-4 py-3 text-xs text-[#465B78] tabular-nums whitespace-nowrap">
                          <div>{d.startsAt.slice(0, 16).replace('T', ' ')}</div>
                          <div>至 {d.expiresAt.slice(0, 16).replace('T', ' ')}</div>
                        </td>
                        <td className="px-4 py-3 text-xs text-[#465B78] max-w-xs">{d.reason}</td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className={`text-xs ${statusColor}`}>{statusLabel}</span>
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {canRevoke ? (
                            <button
                              type="button"
                              disabled={busyId !== null}
                              onClick={() => void handleRevokeDelegation(d.id)}
                              className={btnDanger}
                            >
                              <span>提前撤销</span>
                              <HelpTip
                                tone="caution"
                                title="注意 · 立即撤销代理委托"
                                content="撤销后受托人的代理审批与部门代管权限即刻失效，操作不可逆并永久记录至审计日志。"
                              />
                            </button>
                          ) : (
                            <span className="text-xs text-[#697D9B]">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* Panel A2: SoD Mutual-Exclusion Rules */}
      {subMode === 'sod' && <SodRulesManagementPanel onNotice={setNotice} />}

      {/* Panel C: Subsidiary Delegated Sub-Admins */}
      {subMode === 'sub_admins' && <SubAdminManagementPanel onNotice={setNotice} />}

      {/* Panel D: Resource ACL Allowlist/Denylist & ABAC Policy Engine */}
      {subMode === 'acl_abac' && <ResourceAclAndAbacPanel onNotice={setNotice} />}

      {/* Panel E: Dual-Control Approvals & Quarterly Access Recertification */}
      {subMode === 'compliance' && <ApprovalsAndRecertificationPanel onNotice={setNotice} />}

      {/* Create Delegation Modal */}
      <NativeDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建权限代理委托"
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={(e) => void handleCreateDelegation(e)} className="space-y-4">
          <div className="p-3 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2] flex items-start gap-2 text-xs text-[#465B78]">
            <ShieldAlert className="w-4 h-4 text-[#21569E] shrink-0 mt-0.5" />
            <div>
              安全护栏：代理委托单次最长 90 天、严格单跳不转委托、自动剔除组织/角色/审计三员权限，且代理密级上限最高为「机密」。
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="委托人">
              <select
                value={canManageRoles ? formState.delegatorUserId : currentUserId || ''}
                disabled={!canManageRoles}
                onChange={(e) =>
                  setFormState({ ...formState, delegatorUserId: e.target.value, roleId: '' })
                }
                className={`${selectCls} w-full`}
              >
                {activeUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}（{u.title}）
                  </option>
                ))}
              </select>
            </Field>

            <Field label="受托代理人 *">
              <select
                required
                value={formState.delegateUserId}
                onChange={(e) => setFormState({ ...formState, delegateUserId: e.target.value })}
                className={`${selectCls} w-full`}
              >
                <option value="">选择代理人...</option>
                {activeUsers
                  .filter((u) => u.id !== (canManageRoles ? formState.delegatorUserId : currentUserId))
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}（{departments.find((d) => d.id === u.departmentId)?.name || '未分配'} · {u.title}）
                    </option>
                  ))}
              </select>
            </Field>
          </div>

          <Field label="代理范围 *">
            <select
              value={formState.scopeType}
              onChange={(e) =>
                setFormState({ ...formState, scopeType: e.target.value as DelegationScopeType })
              }
              className={`${selectCls} w-full`}
            >
              {DELEGATION_SCOPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <div className="text-xs text-[#697D9B] mt-1">
              {DELEGATION_SCOPE_OPTIONS.find((o) => o.value === formState.scopeType)?.desc}
            </div>
          </Field>

          {formState.scopeType === 'role_permissions' && (
            <Field label="指定代理角色 *">
              <select
                required
                value={formState.roleId}
                onChange={(e) => setFormState({ ...formState, roleId: e.target.value })}
                className={`${selectCls} w-full`}
              >
                <option value="">选择委托人名下角色...</option>
                {delegatorRoles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}（{r.code}）
                  </option>
                ))}
              </select>
            </Field>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[#0D306F]">代理生效时间窗 *</span>
              <div className="flex items-center gap-1.5">
                {[3, 7, 14, 30].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => applyQuickDuration(d)}
                    className="px-2 py-0.5 rounded text-xs bg-[#F4F7FB] border border-[#DCE5F2] text-[#21569E] hover:bg-[#EEF4FB] cursor-pointer tabular-nums"
                  >
                    {d} 天
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="开始时间">
                <input
                  type="datetime-local"
                  required
                  value={formState.startsAt}
                  onChange={(e) => setFormState({ ...formState, startsAt: e.target.value })}
                  className={inputCls}
                />
              </Field>
              <Field label="结束时间">
                <input
                  type="datetime-local"
                  required
                  value={formState.expiresAt}
                  onChange={(e) => setFormState({ ...formState, expiresAt: e.target.value })}
                  className={inputCls}
                />
              </Field>
            </div>
          </div>

          <Field label="委托事由 *">
            <input
              required
              minLength={2}
              maxLength={200}
              value={formState.reason}
              onChange={(e) => setFormState({ ...formState, reason: e.target.value })}
              placeholder="例如：华南客户现场实施出差 7 天，委托林工代管部门任务与审批"
              className={inputCls}
            />
          </Field>

          <div className="flex justify-end gap-2 pt-2 border-t border-[#DCE5F2]">
            <button type="button" onClick={() => setCreateOpen(false)} className={btnSecondary}>
              取消
            </button>
            <button type="submit" disabled={busyId !== null} className={btnPrimary}>
              <UserCheck className="w-3.5 h-3.5" />
              确认生效
            </button>
          </div>
        </form>
      </NativeDialog>

      <JitAccessModal open={jitOpen} onClose={() => setJitOpen(false)} />
    </div>
  );
}

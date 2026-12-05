import { Check, Clock, Plus, RotateCcw, Save, Shield, Trash2, UserMinus, UserPlus } from 'lucide-react';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { ConfidentialityLevel, Department, Role, RoleDataScope, User } from '../../types/domain';
import { NativeDialog } from '../shared/NativeDialog';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, Field, inputCls, selectCls } from '../shared/ui';

interface PermissionGroup {
  groupName: string;
  description: string;
  items: ReadonlyArray<{ code: string; label: string }>;
}

const PERMISSION_GROUPS: ReadonlyArray<PermissionGroup> = [
  {
    groupName: '任务与项目管理',
    description: '工作事项生命周期、交付验收与项目维护',
    items: [
      { code: 'workitem:read', label: '查看任务' },
      { code: 'workitem:write', label: '新建与编辑任务' },
      { code: 'workitem:delete', label: '删除任务' },
      { code: 'workitem:accept', label: '任务验收终审' },
      { code: 'project:read', label: '查看项目' },
      { code: 'project:write', label: '管理项目与成员' },
    ],
  },
  {
    groupName: '知识库与智能文档',
    description: '分类知识库、业务规范文档与零幻觉协作文档',
    items: [
      { code: 'knowledge:read', label: '查看企业知识库' },
      { code: 'knowledge:write', label: '上传与维护知识' },
      { code: 'knowledge:delete', label: '删除知识文档' },
      { code: 'doc:read', label: '查看智能文档' },
      { code: 'doc:write', label: '新建与编辑文档' },
      { code: 'doc:delete', label: '删除智能文档' },
    ],
  },
  {
    groupName: '收件箱与智能洞察',
    description: '多渠道消息接入、AI 洞察发现与立项审批',
    items: [
      { code: 'signal:read', label: '查看消息待办' },
      { code: 'signal:write', label: '录入与处理消息' },
      { code: 'discovery:read', label: '查看智能洞察' },
      { code: 'discovery:synthesize', label: '触发 AI 洞察分析' },
      { code: 'discovery:approve', label: '审批洞察立项' },
    ],
  },
  {
    groupName: '智能体执行与风控',
    description: 'DAG 调度执行、高风险人工审批与风险催办',
    items: [
      { code: 'execution:read', label: '查看执行实例' },
      { code: 'execution:control', label: '暂停/重试/人工接管' },
      { code: 'agent:execute_standard', label: '常规智能体调度' },
      { code: 'agent:execute_high_risk', label: '高风险操作审批' },
      { code: 'risk:read', label: '查看风险预警' },
      { code: 'risk:scan', label: '触发风险巡检' },
      { code: 'risk:manage', label: '风险处置与催办' },
    ],
  },
  {
    groupName: '连接器与自动化流程',
    description: '外部系统对接、动作回写、低代码工作流与事务',
    items: [
      { code: 'connector:read', label: '查看外部连接器' },
      { code: 'connector:manage', label: '配置连接器与回写' },
      { code: 'workflow:read', label: '查看工作流' },
      { code: 'workflow:manage', label: '编排与发布工作流' },
      { code: 'workflow:approve', label: '审批工作流节点' },
      { code: 'transaction:read', label: '查看跨系统事务' },
    ],
  },
  {
    groupName: '经营看板与三员治理',
    description: '多层级经营报表、数据导出与三员分立安全治理',
    items: [
      { code: 'analytics:self', label: '个人效能看板' },
      { code: 'analytics:department', label: '部门效能看板' },
      { code: 'analytics:enterprise', label: '全企业经营看板' },
      { code: 'audit:read', label: '查看审计日志（审计员）' },
      { code: 'data:export', label: '导出数据与报表' },
      { code: 'field:sensitive_read', label: '查看敏感字段（邮箱明文）' },
      { code: 'role:manage', label: '角色与授权管理（安全保密员）' },
      { code: 'org:manage', label: '组织架构与平台参数（系统管理员）' },
    ],
  },
];

const ALL_PERM_COUNT = PERMISSION_GROUPS.reduce((sum, g) => sum + g.items.length, 0);

const DATA_SCOPE_OPTIONS: ReadonlyArray<{ value: RoleDataScope; label: string; desc: string }> = [
  { value: 'enterprise', label: '全企业数据范围', desc: '可跨部门查看与管理全公司业务与经营数据' },
  { value: 'dept_and_sub', label: '本部门及下级子部门', desc: '覆盖直属部门及组织树下全部子部门数据' },
  { value: 'department', label: '仅直属本部门', desc: '仅限本人所在直属部门及授权协作项目数据' },
  { value: 'custom_departments', label: '自定义指定多部门', desc: '自由勾选允许访问的跨部门边界（如华东+华南）' },
  { value: 'project', label: '严格仅参与项目 + 本人', desc: '仅限已加入的项目与本人任务，同部门同事互不可见' },
  { value: 'self', label: '严格仅本人数据', desc: '仅本人负责/审批/创建的数据，彻底隔离同部门他人数据' },
];

const LEGACY_SCOPE_LABELS: Partial<Record<RoleDataScope, { label: string; desc: string }>> = {
  self_department: {
    label: '本部门只读 + 本人执行（兼容档）',
    desc: '兼容原预置成员策略：可查看本部门进展并执行个人任务',
  },
  integration: {
    label: '仅系统集成 + 本人（兼容档）',
    desc: '聚焦连接器、流程运维及本人任务',
  },
};

const CONFIDENTIALITY_OPTIONS: ReadonlyArray<{ value: ConfidentialityLevel; label: string; desc: string }> = [
  { value: 'public', label: '普通（内部公开）', desc: '仅可访问普通公开事项与项目，机密/绝密内容自动屏蔽' },
  { value: 'confidential', label: '机密（部门受控）', desc: '可访问普通与机密事项，绝密内容仍受拦截保护' },
  { value: 'top_secret', label: '绝密（核心机密）', desc: '具备最高密级准入资格，可查阅绝密级任务与项目' },
];

export function getConfidentialityLabel(level?: ConfidentialityLevel): string {
  if (level === 'top_secret') return '绝密';
  if (level === 'confidential') return '机密';
  return '普通';
}

function defaultClearanceForRole(r?: Role): ConfidentialityLevel {
  if (r?.maxConfidentialityLevel) return r.maxConfidentialityLevel;
  if (r?.code === 'EXECUTIVE') return 'top_secret';
  if (r?.code === 'MEMBER') return 'public';
  return 'confidential';
}

interface RolePresetTemplate {
  id: string;
  label: string;
  name: string;
  code: string;
  description: string;
  dataScope: RoleDataScope;
  maxConfidentialityLevel: ConfidentialityLevel;
  permissions: string[];
}

const ENTERPRISE_ROLE_PRESETS: ReadonlyArray<RolePresetTemplate> = [
  {
    id: 'security_officer',
    label: '三员 · 安全保密员',
    name: '安全保密员',
    code: 'SECURITY_OFFICER',
    description: '三员分立安全保密员：专责角色定义、数据边界与成员授权，不可修改平台参数或查看独立审计日志',
    dataScope: 'enterprise',
    maxConfidentialityLevel: 'confidential',
    permissions: ['role:manage', 'workitem:read', 'project:read', 'knowledge:read', 'analytics:self', 'field:sensitive_read'],
  },
  {
    id: 'sys_admin',
    label: '三员 · 系统运维管理员',
    name: '系统运维管理员',
    code: 'SYS_ADMIN',
    description: '三员分立系统管理员：专责部门组织、连接器、工作流与平台运维，无权自行给自己授予角色',
    dataScope: 'enterprise',
    maxConfidentialityLevel: 'confidential',
    permissions: [
      'org:manage',
      'connector:read',
      'connector:manage',
      'workflow:read',
      'workflow:manage',
      'transaction:read',
      'analytics:self',
    ],
  },
  {
    id: 'security_auditor',
    label: '三员 · 独立安全审计员',
    name: '独立安全审计员',
    code: 'SECURITY_AUDITOR',
    description: '三员分立审计员：具备全企业审计日志核验、风险只读与合规导出权限，无业务修改与授权权限',
    dataScope: 'enterprise',
    maxConfidentialityLevel: 'top_secret',
    permissions: [
      'audit:read',
      'data:export',
      'field:sensitive_read',
      'transaction:read',
      'risk:read',
      'analytics:enterprise',
      'analytics:self',
    ],
  },
  {
    id: 'bu_director',
    label: '事业部总经理',
    name: '事业部总经理',
    code: 'BU_DIRECTOR',
    description: '分管本部门及全部下级子部门的任务交付、项目立项、知识文档与部门效能看板',
    dataScope: 'dept_and_sub',
    maxConfidentialityLevel: 'confidential',
    permissions: [
      'workitem:read',
      'workitem:write',
      'workitem:accept',
      'project:read',
      'project:write',
      'knowledge:read',
      'knowledge:write',
      'doc:read',
      'doc:write',
      'signal:read',
      'signal:write',
      'discovery:read',
      'discovery:synthesize',
      'discovery:approve',
      'execution:read',
      'execution:control',
      'agent:execute_standard',
      'risk:read',
      'risk:scan',
      'risk:manage',
      'workflow:read',
      'workflow:approve',
      'analytics:department',
      'analytics:self',
      'data:export',
      'field:sensitive_read',
    ],
  },
  {
    id: 'strict_specialist',
    label: '严格隔离专员',
    name: '机密项目专员',
    code: 'STRICT_SPECIALIST',
    description: '严格项目级隔离：仅可见本人已加入项目与本人任务，屏蔽同部门其他同事数据',
    dataScope: 'project',
    maxConfidentialityLevel: 'confidential',
    permissions: [
      'workitem:read',
      'workitem:write',
      'project:read',
      'knowledge:read',
      'doc:read',
      'doc:write',
      'signal:read',
      'signal:write',
      'analytics:self',
    ],
  },
];

export function getDataScopeLabel(scope?: RoleDataScope): string {
  if (!scope) return '仅直属本部门';
  const std = DATA_SCOPE_OPTIONS.find((o) => o.value === scope);
  if (std) return std.label;
  return LEGACY_SCOPE_LABELS[scope]?.label || '仅直属本部门';
}

export function getUserRoleIds(u: User): string[] {
  return u.roleIds && u.roleIds.length > 0 ? u.roleIds : u.roleId ? [u.roleId] : [];
}

function flattenDeptsWithDepth(departments: Department[]): Array<{ dept: Department; depth: number }> {
  const byParent = new Map<string, Department[]>();
  const deptIds = new Set(departments.map((d) => d.id));
  for (const d of departments) {
    const key = d.parentDepartmentId && deptIds.has(d.parentDepartmentId) ? d.parentDepartmentId : '__root__';
    const list = byParent.get(key) || [];
    list.push(d);
    byParent.set(key, list);
  }
  const result: Array<{ dept: Department; depth: number }> = [];
  const visited = new Set<string>();
  const walk = (parentKey: string, depth: number) => {
    for (const d of byParent.get(parentKey) || []) {
      if (visited.has(d.id)) continue;
      visited.add(d.id);
      result.push({ dept: d, depth });
      walk(d.id, depth + 1);
    }
  };
  walk('__root__', 0);
  for (const d of departments) {
    if (!visited.has(d.id)) result.push({ dept: d, depth: 0 });
  }
  return result;
}

export function OrgRolesMatrixPanel() {
  const {
    roles,
    users,
    departments,
    permissions,
    busyAction,
    createCustomRole,
    updateCustomRole,
    deleteCustomRole,
    assignUserRoles,
  } = useAppStore();

  const canManageRoles = permissions.includes('role:manage');
  const [selectedRoleId, setSelectedRoleId] = useState<string>(roles[0]?.id || '');
  const [detailTab, setDetailTab] = useState<'permissions' | 'members'>('permissions');
  const [draftName, setDraftName] = useState('');
  const [draftDesc, setDraftDesc] = useState('');
  const [draftScope, setDraftScope] = useState<RoleDataScope>('department');
  const [draftCustomDeptIds, setDraftCustomDeptIds] = useState<string[]>([]);
  const [draftClearance, setDraftClearance] = useState<ConfidentialityLevel>('confidential');
  const [draftPerms, setDraftPerms] = useState<string[]>([]);
  const [addMemberUserId, setAddMemberUserId] = useState('');
  const [grantDuration, setGrantDuration] = useState<'permanent' | '7d' | '30d' | 'custom'>('permanent');
  const [customExpiresDate, setCustomExpiresDate] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [newRoleForm, setNewRoleForm] = useState({
    name: '',
    code: '',
    description: '',
    dataScope: 'department' as RoleDataScope,
    customDepartmentIds: [] as string[],
    maxConfidentialityLevel: 'confidential' as ConfidentialityLevel,
    permissions: ['workitem:read', 'workitem:write', 'project:read', 'knowledge:read', 'doc:read', 'signal:read', 'analytics:self'] as string[],
  });

  const orderedDepts = useMemo(() => flattenDeptsWithDepth(departments), [departments]);

  const selectedRole: Role | undefined = useMemo(
    () => roles.find((r) => r.id === selectedRoleId) || roles[0],
    [roles, selectedRoleId]
  );

  useEffect(() => {
    if (selectedRole) {
      setDraftName(selectedRole.name);
      setDraftDesc(selectedRole.description || '');
      setDraftScope(selectedRole.dataScope || 'department');
      setDraftCustomDeptIds([...(selectedRole.customDepartmentIds || [])]);
      setDraftClearance(defaultClearanceForRole(selectedRole));
      setDraftPerms([...selectedRole.permissions]);
    }
  }, [selectedRole]);

  const roleMembers = useMemo(
    () => (selectedRole ? users.filter((u) => getUserRoleIds(u).includes(selectedRole.id)) : []),
    [users, selectedRole]
  );

  const nonRoleMembers = useMemo(
    () => (selectedRole ? users.filter((u) => u.active && !getUserRoleIds(u).includes(selectedRole.id)) : []),
    [users, selectedRole]
  );

  const isDirty = useMemo(() => {
    if (!selectedRole) return false;
    if (draftName.trim() !== selectedRole.name) return true;
    if (draftDesc.trim() !== (selectedRole.description || '')) return true;
    if (draftScope !== (selectedRole.dataScope || 'department')) return true;
    if (draftClearance !== defaultClearanceForRole(selectedRole)) return true;
    const origDepts = selectedRole.customDepartmentIds || [];
    if (draftCustomDeptIds.length !== origDepts.length) return true;
    const origDeptSet = new Set(origDepts);
    if (draftCustomDeptIds.some((id) => !origDeptSet.has(id))) return true;
    if (draftPerms.length !== selectedRole.permissions.length) return true;
    const orig = new Set(selectedRole.permissions);
    return draftPerms.some((p) => !orig.has(p));
  }, [selectedRole, draftName, draftDesc, draftScope, draftClearance, draftCustomDeptIds, draftPerms]);

  const isExecutiveRole = selectedRole?.code === 'EXECUTIVE';
  const isLockedExecPerm = (code: string) => isExecutiveRole && (code === 'org:manage' || code === 'role:manage');

  const togglePerm = (code: string) => {
    if (!canManageRoles) return;
    if (isLockedExecPerm(code)) return;
    setDraftPerms((prev) =>
      prev.includes(code) ? prev.filter((p) => p !== code) : [...prev, code]
    );
  };

  const toggleGroup = (group: PermissionGroup) => {
    if (!canManageRoles) return;
    const codes = group.items.map((i) => i.code);
    const allSelected = codes.every((c) => draftPerms.includes(c));
    if (allSelected) {
      setDraftPerms((prev) =>
        prev.filter((p) => !codes.includes(p) || isLockedExecPerm(p))
      );
    } else {
      setDraftPerms((prev) => Array.from(new Set([...prev, ...codes])));
    }
  };

  const toggleDraftCustomDept = (deptId: string) => {
    if (!canManageRoles || isExecutiveRole) return;
    setDraftCustomDeptIds((prev) =>
      prev.includes(deptId) ? prev.filter((id) => id !== deptId) : [...prev, deptId]
    );
  };

  const customDeptInvalid = draftScope === 'custom_departments' && draftCustomDeptIds.length === 0;
  const createCustomDeptInvalid =
    newRoleForm.dataScope === 'custom_departments' && newRoleForm.customDepartmentIds.length === 0;

  const handleSaveRole = async () => {
    if (!selectedRole || !canManageRoles || customDeptInvalid) return;
    await updateCustomRole(selectedRole.id, {
      name: draftName.trim() || selectedRole.name,
      description: draftDesc.trim(),
      dataScope: isExecutiveRole ? 'enterprise' : draftScope,
      customDepartmentIds: draftScope === 'custom_departments' ? draftCustomDeptIds : [],
      maxConfidentialityLevel: isExecutiveRole ? 'top_secret' : draftClearance,
      permissions: draftPerms,
    });
  };

  const handleResetDraft = () => {
    if (!selectedRole) return;
    setDraftName(selectedRole.name);
    setDraftDesc(selectedRole.description || '');
    setDraftScope(selectedRole.dataScope || 'department');
    setDraftCustomDeptIds([...(selectedRole.customDepartmentIds || [])]);
    setDraftClearance(defaultClearanceForRole(selectedRole));
    setDraftPerms([...selectedRole.permissions]);
  };

  const applyPreset = (preset: RolePresetTemplate) => {
    setNewRoleForm({
      name: preset.name,
      code: preset.code,
      description: preset.description,
      dataScope: preset.dataScope,
      customDepartmentIds: [],
      maxConfidentialityLevel: preset.maxConfidentialityLevel,
      permissions: [...preset.permissions],
    });
  };

  const handleCreateRole = async (e: FormEvent) => {
    e.preventDefault();
    if (!newRoleForm.name.trim() || !newRoleForm.code.trim() || createCustomDeptInvalid) return;
    const created = await createCustomRole({
      name: newRoleForm.name.trim(),
      code: newRoleForm.code.trim().toUpperCase(),
      description: newRoleForm.description.trim(),
      dataScope: newRoleForm.dataScope,
      customDepartmentIds:
        newRoleForm.dataScope === 'custom_departments' ? newRoleForm.customDepartmentIds : [],
      maxConfidentialityLevel: newRoleForm.maxConfidentialityLevel,
      permissions: newRoleForm.permissions,
    });
    if (created) {
      setSelectedRoleId(created.id);
      setCreateOpen(false);
      setNewRoleForm({
        name: '',
        code: '',
        description: '',
        dataScope: 'department',
        customDepartmentIds: [],
        maxConfidentialityLevel: 'confidential',
        permissions: ['workitem:read', 'workitem:write', 'project:read', 'knowledge:read', 'doc:read', 'signal:read', 'analytics:self'],
      });
    }
  };

  const handleDeleteRole = async () => {
    if (!selectedRole || selectedRole.isSystem) return;
    const ok = await deleteCustomRole(selectedRole.id);
    if (ok) {
      const fallback = roles.find((r) => r.id !== selectedRole.id);
      setSelectedRoleId(fallback?.id || '');
    }
  };

  const buildUserGrantsPayload = (target: User): Array<{ roleId: string; expiresAt: string | null }> => {
    if (target.roleGrants && target.roleGrants.length > 0) {
      return target.roleGrants.map((g) => ({ roleId: g.roleId, expiresAt: g.expiresAt ?? null }));
    }
    return getUserRoleIds(target).map((rid) => ({ roleId: rid, expiresAt: null }));
  };

  const handleGrantRoleToMember = async () => {
    if (!selectedRole || !addMemberUserId) return;
    const target = users.find((u) => u.id === addMemberUserId);
    if (!target) return;
    let expiresAt: string | null = null;
    if (grantDuration === '7d') {
      expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    } else if (grantDuration === '30d') {
      expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    } else if (grantDuration === 'custom' && customExpiresDate) {
      expiresAt = new Date(`${customExpiresDate}T23:59:59`).toISOString();
    }
    const existingGrants = buildUserGrantsPayload(target).filter((g) => g.roleId !== selectedRole.id);
    const nextGrants = [...existingGrants, { roleId: selectedRole.id, expiresAt }];
    const ok = await assignUserRoles(
      addMemberUserId,
      nextGrants.map((g) => g.roleId),
      nextGrants
    );
    if (ok) {
      setAddMemberUserId('');
      setGrantDuration('permanent');
      setCustomExpiresDate('');
    }
  };

  const handleRevokeRoleFromMember = async (target: User) => {
    if (!selectedRole) return;
    const existingGrants = buildUserGrantsPayload(target);
    if (existingGrants.length <= 1) return;
    const nextGrants = existingGrants.filter((g) => g.roleId !== selectedRole.id);
    await assignUserRoles(
      target.id,
      nextGrants.map((g) => g.roleId),
      nextGrants
    );
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[268px_1fr] gap-4 items-start">
      {/* Left Pane: Role List */}
      <Card className="overflow-hidden">
        <div className="px-4 py-3 border-b border-[#DCE5F2] flex items-center justify-between gap-2">
          <div className="text-[13px] font-semibold text-[#0D306F]">角色列表（{roles.length}）</div>
          {canManageRoles && (
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#21569E] hover:text-[#0D306F] whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              新建角色
            </button>
          )}
        </div>
        <div className="p-2 space-y-1">
          {roles.map((r) => {
            const active = selectedRole?.id === r.id;
            const memberCnt = users.filter((u) => getUserRoleIds(u).includes(r.id)).length;
            return (
              <button
                key={r.id}
                type="button"
                onClick={() => setSelectedRoleId(r.id)}
                className={`w-full text-left px-3 py-2.5 rounded-lg transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#EEF4FB] text-[#0D306F]'
                    : 'text-[#0F2544] hover:bg-[#F4F7FB]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className={`text-[13px] truncate ${active ? 'font-semibold' : 'font-medium'}`}>
                    {r.name}
                  </span>
                  <span className="text-xs text-[#697D9B] tabular-nums shrink-0">{memberCnt} 人</span>
                </div>
                <div className="text-xs text-[#697D9B] mt-0.5 truncate tabular-nums">
                  {getDataScopeLabel(r.dataScope)} · {getConfidentialityLabel(defaultClearanceForRole(r))}级 · {r.permissions.length} 项
                </div>
              </button>
            );
          })}
        </div>
      </Card>

      {/* Right Pane: Role Permission Matrix & Members */}
      {selectedRole ? (
        <Card className="overflow-hidden">
          <div className="px-5 py-4 border-b border-[#DCE5F2] space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Shield className="w-4 h-4 text-[#21569E] shrink-0" />
                  <h3 className="text-[15px] font-semibold text-[#0D306F]">{selectedRole.name}</h3>
                  <span className="text-xs font-mono text-[#697D9B]">{selectedRole.code}</span>
                  <span aria-hidden="true" className="text-[#B8D0EC]">·</span>
                  <span className="text-xs text-[#697D9B]">
                    {selectedRole.isSystem !== false ? '系统内置角色（支持实时生效调整）' : '企业自定义角色'}
                  </span>
                </div>
                <p className="text-[13px] text-[#465B78]">{selectedRole.description || '配置该角色的功能权限与数据隔离边界'}</p>
              </div>
              {canManageRoles && selectedRole.isSystem === false && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleDeleteRole()}
                  className={btnDanger}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  删除角色
                </button>
              )}
            </div>

            {!canManageRoles && (
              <div className="text-xs text-[#465B78] bg-[#F4F7FB] border border-[#DCE5F2] rounded-md px-3 py-2">
                当前账号为只读查看模式，按三员分立原则，仅具备「角色与授权管理」权限的安全保密员或企业管理员可变更权限策略。
              </div>
            )}

            <div className="flex items-center gap-5 border-b border-[#DCE5F2] -mx-5 px-5">
              <button
                type="button"
                onClick={() => setDetailTab('permissions')}
                className={`relative pb-2 text-[13px] transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
                  detailTab === 'permissions'
                    ? 'text-[#0D306F] font-semibold'
                    : 'text-[#465B78] font-medium hover:text-[#0D306F]'
                }`}
              >
                功能与数据权限 ({draftPerms.length}/{ALL_PERM_COUNT})
                {detailTab === 'permissions' && (
                  <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 bg-[#21569E]" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setDetailTab('members')}
                className={`relative pb-2 text-[13px] transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
                  detailTab === 'members'
                    ? 'text-[#0D306F] font-semibold'
                    : 'text-[#465B78] font-medium hover:text-[#0D306F]'
                }`}
              >
                已授权成员 ({roleMembers.length})
                {detailTab === 'members' && (
                  <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 bg-[#21569E]" />
                )}
              </button>
            </div>
          </div>

          {detailTab === 'permissions' && (
            <div className="p-5 space-y-5">
              {/* 6-Tier Enterprise Data Scope */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[13px] font-semibold text-[#0D306F]">数据可见范围（6 档企业行级隔离策略）</div>
                    <div className="text-xs text-[#697D9B]">
                      单人拥有多个角色时，系统按多角色并集计算最终可见数据范围
                    </div>
                  </div>
                  {isExecutiveRole && (
                    <span className="text-xs text-[#697D9B]">企业高管固定为全企业数据范围</span>
                  )}
                </div>

                {LEGACY_SCOPE_LABELS[draftScope] && (
                  <div className="text-xs text-[#21569E] bg-[#EEF4FB] border border-[#C6D8EE] rounded-md px-3 py-2">
                    当前角色正使用兼容档位「{LEGACY_SCOPE_LABELS[draftScope]!.label}」，可直接点击下方 6 档标准企业策略进行切换升级。
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
                  {DATA_SCOPE_OPTIONS.map((opt) => {
                    const checked = draftScope === opt.value;
                    const disabled = !canManageRoles || isExecutiveRole;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={disabled}
                        onClick={() => setDraftScope(opt.value)}
                        className={`text-left p-2.5 rounded-lg border transition-colors ${
                          checked
                            ? 'bg-[#EEF4FB] border-[#21569E] text-[#0D306F]'
                            : 'bg-white border-[#DCE5F2] text-[#0F2544] hover:border-[#B8D0EC]'
                        } ${disabled ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer'}`}
                      >
                        <div className="flex items-center justify-between gap-2 text-[13px] font-medium">
                          <span>{opt.label}</span>
                          {checked && <Check className="w-3.5 h-3.5 text-[#21569E] shrink-0" />}
                        </div>
                        <div className="text-xs text-[#697D9B] mt-0.5 leading-snug">{opt.desc}</div>
                      </button>
                    );
                  })}
                </div>

                {draftScope === 'custom_departments' && (
                  <div className="p-3.5 rounded-lg bg-[#F7FAFE] border border-[#C6D8EE] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-semibold text-[#0D306F]">
                        指定授权部门范围（已选 {draftCustomDeptIds.length} 个部门）
                      </div>
                      {customDeptInvalid && (
                        <span className="text-xs text-amber-700">请至少勾选 1 个授权部门</span>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-1.5 max-h-44 overflow-y-auto">
                      {orderedDepts.map(({ dept, depth }) => {
                        const checked = draftCustomDeptIds.includes(dept.id);
                        return (
                          <label
                            key={dept.id}
                            className={`inline-flex items-center gap-2 text-xs px-2 py-1.5 rounded border transition-colors ${
                              checked
                                ? 'bg-[#EEF4FB] border-[#21569E] text-[#0D306F] font-medium'
                                : 'bg-white border-[#DCE5F2] text-[#465B78]'
                            } ${!canManageRoles || isExecutiveRole ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer'}`}
                            style={{ paddingLeft: `${8 + depth * 12}px` }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={!canManageRoles || isExecutiveRole}
                              onChange={() => toggleDraftCustomDept(dept.id)}
                              className="rounded border-[#B8D0EC]"
                            />
                            <span className="truncate">{dept.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* 3-Tier Confidentiality Clearance */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[13px] font-semibold text-[#0D306F]">数据密级访问上限（分级保密控制）</div>
                    <div className="text-xs text-[#697D9B]">
                      超出该角色密级上限的工作事项与项目将在服务端强制拦截（直接责任人除外）
                    </div>
                  </div>
                  {isExecutiveRole && (
                    <span className="text-xs text-[#697D9B]">企业高管固定为绝密上限</span>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {CONFIDENTIALITY_OPTIONS.map((opt) => {
                    const checked = draftClearance === opt.value;
                    const disabled = !canManageRoles || isExecutiveRole;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={disabled}
                        onClick={() => setDraftClearance(opt.value)}
                        className={`text-left p-2.5 rounded-lg border transition-colors ${
                          checked
                            ? 'bg-[#EEF4FB] border-[#21569E] text-[#0D306F]'
                            : 'bg-white border-[#DCE5F2] text-[#0F2544] hover:border-[#B8D0EC]'
                        } ${disabled ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer'}`}
                      >
                        <div className="flex items-center justify-between gap-2 text-[13px] font-medium">
                          <span>{opt.label}</span>
                          {checked && <Check className="w-3.5 h-3.5 text-[#21569E] shrink-0" />}
                        </div>
                        <div className="text-xs text-[#697D9B] mt-0.5 leading-snug">{opt.desc}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 38-Action Permission Matrix */}
              <div className="space-y-2">
                <div className="text-[13px] font-semibold text-[#0D306F]">功能权限矩阵（细粒度动作级控制）</div>
                <div className="border border-[#DCE5F2] rounded-lg overflow-hidden divide-y divide-[#DCE5F2]">
                  {PERMISSION_GROUPS.map((group) => {
                    const selectedInGroup = group.items.filter((i) => draftPerms.includes(i.code)).length;
                    const allSelected = selectedInGroup === group.items.length;
                    return (
                      <div
                        key={group.groupName}
                        className="grid grid-cols-1 md:grid-cols-[216px_1fr] bg-white"
                      >
                        <div className="px-4 py-3 bg-[#F7FAFE] border-b md:border-b-0 md:border-r border-[#DCE5F2] flex flex-col justify-between gap-1">
                          <div>
                            <div className="text-[13px] font-semibold text-[#0D306F]">{group.groupName}</div>
                            <div className="text-xs text-[#697D9B] mt-0.5">{group.description}</div>
                          </div>
                          {canManageRoles && (
                            <button
                              type="button"
                              onClick={() => toggleGroup(group)}
                              className="self-start text-xs font-medium text-[#21569E] hover:text-[#0D306F] mt-1 cursor-pointer"
                            >
                              {allSelected ? '取消全选' : '全选本组'}
                            </button>
                          )}
                        </div>
                        <div className="px-4 py-3 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-2.5 items-center">
                          {group.items.map((item) => {
                            const checked = draftPerms.includes(item.code);
                            const locked = isLockedExecPerm(item.code);
                            return (
                              <label
                                key={item.code}
                                className={`inline-flex items-center gap-2 text-[13px] select-none ${
                                  !canManageRoles || locked ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={!canManageRoles || locked}
                                  onChange={() => togglePerm(item.code)}
                                  className="rounded border-[#B8D0EC] text-[#21569E] focus:ring-[#21569E]/20"
                                />
                                <span className={checked ? 'text-[#0F2544] font-medium' : 'text-[#465B78]'}>
                                  {item.label}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {canManageRoles && (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#DCE5F2]">
                  <div className="text-xs text-[#697D9B] tabular-nums">
                    {isDirty
                      ? `有未保存的权限更改 · 当前已勾选 ${draftPerms.length}/${ALL_PERM_COUNT} 项`
                      : `当前已实时生效 ${draftPerms.length}/${ALL_PERM_COUNT} 项权限`}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!isDirty || busyAction !== null}
                      onClick={handleResetDraft}
                      className={btnSecondary}
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      重置
                    </button>
                    <button
                      type="button"
                      disabled={!isDirty || draftPerms.length === 0 || customDeptInvalid || busyAction !== null}
                      onClick={() => void handleSaveRole()}
                      className={btnPrimary}
                    >
                      <Save className="w-3.5 h-3.5" />
                      保存权限策略
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {detailTab === 'members' && (
            <div className="p-5 space-y-4">
              {canManageRoles && nonRoleMembers.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 p-3 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2]">
                  <span className="text-[13px] font-medium text-[#0D306F]">为成员叠加授予此角色：</span>
                  <select
                    value={addMemberUserId}
                    onChange={(e) => setAddMemberUserId(e.target.value)}
                    className={`${selectCls} min-w-[200px]`}
                  >
                    <option value="">选择成员（支持一人多角色并集）...</option>
                    {nonRoleMembers.map((u) => {
                      const dept = departments.find((d) => d.id === u.departmentId)?.name || '未分配部门';
                      return (
                        <option key={u.id} value={u.id}>
                          {u.name}（{dept} · {u.title}）
                        </option>
                      );
                    })}
                  </select>
                  <select
                    value={grantDuration}
                    onChange={(e) => setGrantDuration(e.target.value as 'permanent' | '7d' | '30d' | 'custom')}
                    className={selectCls}
                    aria-label="授权有效期"
                  >
                    <option value="permanent">永久有效</option>
                    <option value="7d">7 天临时授权</option>
                    <option value="30d">30 天临时授权</option>
                    <option value="custom">指定到期日期</option>
                  </select>
                  {grantDuration === 'custom' && (
                    <input
                      type="date"
                      value={customExpiresDate}
                      min={new Date(Date.now() + 86400_000).toISOString().slice(0, 10)}
                      onChange={(e) => setCustomExpiresDate(e.target.value)}
                      className={inputCls}
                      aria-label="临时授权到期日"
                    />
                  )}
                  <button
                    type="button"
                    disabled={!addMemberUserId || (grantDuration === 'custom' && !customExpiresDate) || busyAction !== null}
                    onClick={() => void handleGrantRoleToMember()}
                    className={btnPrimary}
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    叠加授予
                  </button>
                </div>
              )}

              {roleMembers.length === 0 ? (
                <EmptyBox title="该角色暂无成员" desc="可通过上方选择器为成员叠加授予当前角色，支持永久授权或限时临时授权。" />
              ) : (
                <div className="border border-[#DCE5F2] rounded-lg overflow-x-auto">
                  <table className="w-full text-left text-[13px]">
                    <thead className="bg-[#F7FAFE] border-b border-[#DCE5F2] text-xs text-[#697D9B]">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">成员</th>
                        <th className="px-4 py-2.5 font-medium">部门与职务</th>
                        <th className="px-4 py-2.5 font-medium">已持全部角色</th>
                        <th className="px-4 py-2.5 font-medium">本角色有效期</th>
                        <th className="px-4 py-2.5 font-medium">状态</th>
                        {canManageRoles && <th className="px-4 py-2.5 font-medium text-right">操作</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EEF4FB]">
                      {roleMembers.map((u) => {
                        const deptName = departments.find((d) => d.id === u.departmentId)?.name || '未分配部门';
                        const memberRoleIds = getUserRoleIds(u);
                        const grantForSelected = u.roleGrants?.find((g) => g.roleId === selectedRole.id);
                        const memberRoleNames = memberRoleIds
                          .map((rid, idx) => {
                            const rn = roles.find((r) => r.id === rid)?.name || rid;
                            return idx === 0 && memberRoleIds.length > 1 ? `${rn}(主)` : rn;
                          })
                          .join(' · ');
                        return (
                          <tr key={u.id} className="hover:bg-[#F7FAFE]">
                            <td className="px-4 py-2.5">
                              <div className="font-medium text-[#0F2544]">{u.name}</div>
                              <div className="text-xs text-[#697D9B] font-mono">{u.email}</div>
                            </td>
                            <td className="px-4 py-2.5 text-[#465B78]">
                              {deptName} · {u.title}
                            </td>
                            <td className="px-4 py-2.5 text-xs text-[#0D306F] font-medium">
                              {memberRoleNames}
                            </td>
                            <td className="px-4 py-2.5 text-xs whitespace-nowrap tabular-nums">
                              {grantForSelected?.expiresAt ? (
                                <span className={`inline-flex items-center gap-1 ${grantForSelected.expired ? 'text-rose-700 font-medium' : 'text-[#21569E] font-medium'}`}>
                                  <Clock className="w-3 h-3" />
                                  {grantForSelected.expired
                                    ? `已到期 (${grantForSelected.expiresAt.slice(0, 10)})`
                                    : `临时至 ${grantForSelected.expiresAt.slice(0, 10)}`}
                                </span>
                              ) : (
                                <span className="text-[#697D9B]">永久有效</span>
                              )}
                            </td>
                            <td className="px-4 py-2.5 whitespace-nowrap">
                              <span className={u.active ? 'text-[#0D9478] font-medium' : 'text-[#697D9B]'}>
                                {u.active ? '在职' : '已停用'}
                              </span>
                            </td>
                            {canManageRoles && (
                              <td className="px-4 py-2.5 text-right whitespace-nowrap">
                                {memberRoleIds.length > 1 ? (
                                  <button
                                    type="button"
                                    disabled={busyAction !== null}
                                    onClick={() => void handleRevokeRoleFromMember(u)}
                                    className={btnSecondary}
                                  >
                                    <UserMinus className="w-3.5 h-3.5" />
                                    移出此角色
                                  </button>
                                ) : (
                                  <span className="text-xs text-[#697D9B]">唯一主角色</span>
                                )}
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </Card>
      ) : (
        <EmptyBox title="暂无角色配置" />
      )}

      {/* Create Custom Role Modal */}
      <NativeDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建自定义角色"
        maxWidthClass="max-w-2xl"
      >
        <form onSubmit={(e) => void handleCreateRole(e)} className="space-y-4">
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-[#0D306F]">一键套用企业合规模板（含三员分立）</div>
            <div className="flex flex-wrap gap-1.5">
              {ENTERPRISE_ROLE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset)}
                  className="px-2.5 py-1 rounded-md text-xs font-medium bg-[#F4F7FB] border border-[#DCE5F2] text-[#0D306F] hover:bg-[#EEF4FB] hover:border-[#21569E] transition-colors cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="角色名称 *">
              <input
                required
                value={newRoleForm.name}
                onChange={(e) => setNewRoleForm({ ...newRoleForm, name: e.target.value })}
                placeholder="如：安全保密员 / 事业部总经理"
                className={inputCls}
              />
            </Field>
            <Field label="角色编码 *" hint="大写字母、数字或下划线，如 SECURITY_OFFICER">
              <input
                required
                value={newRoleForm.code}
                onChange={(e) => setNewRoleForm({ ...newRoleForm, code: e.target.value.toUpperCase() })}
                placeholder="SECURITY_OFFICER"
                className={`${inputCls} font-mono`}
              />
            </Field>
          </div>
          <Field label="角色说明">
            <input
              value={newRoleForm.description}
              onChange={(e) => setNewRoleForm({ ...newRoleForm, description: e.target.value })}
              placeholder="简述该角色的业务职责与权限边界"
              className={inputCls}
            />
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="数据可见范围（6 档企业隔离）">
              <select
                value={newRoleForm.dataScope}
                onChange={(e) =>
                  setNewRoleForm({
                    ...newRoleForm,
                    dataScope: e.target.value as RoleDataScope,
                    customDepartmentIds:
                      e.target.value === 'custom_departments' ? newRoleForm.customDepartmentIds : [],
                  })
                }
                className={`${selectCls} w-full`}
              >
                {DATA_SCOPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="密级访问上限">
              <select
                value={newRoleForm.maxConfidentialityLevel}
                onChange={(e) =>
                  setNewRoleForm({
                    ...newRoleForm,
                    maxConfidentialityLevel: e.target.value as ConfidentialityLevel,
                  })
                }
                className={`${selectCls} w-full`}
              >
                {CONFIDENTIALITY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          {newRoleForm.dataScope === 'custom_departments' && (
            <div className="p-3 rounded-lg bg-[#F7FAFE] border border-[#C6D8EE] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#0D306F]">
                  选择允许访问的部门（已选 {newRoleForm.customDepartmentIds.length} 个）
                </span>
                {createCustomDeptInvalid && (
                  <span className="text-xs text-amber-700">请至少勾选 1 个部门</span>
                )}
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 max-h-36 overflow-y-auto">
                {orderedDepts.map(({ dept, depth }) => {
                  const checked = newRoleForm.customDepartmentIds.includes(dept.id);
                  return (
                    <label
                      key={dept.id}
                      className="inline-flex items-center gap-1.5 text-xs text-[#465B78] cursor-pointer"
                      style={{ paddingLeft: `${depth * 10}px` }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setNewRoleForm((prev) => ({
                            ...prev,
                            customDepartmentIds: checked
                              ? prev.customDepartmentIds.filter((id) => id !== dept.id)
                              : [...prev.customDepartmentIds, dept.id],
                          }))
                        }
                        className="rounded border-[#B8D0EC]"
                      />
                      <span className="truncate">{dept.name}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          <div className="space-y-2">
            <div className="text-xs font-medium text-[#0D306F]">初始勾选权限（已选 {newRoleForm.permissions.length} 项）</div>
            <div className="max-h-52 overflow-y-auto border border-[#DCE5F2] rounded-lg divide-y divide-[#EEF4FB]">
              {PERMISSION_GROUPS.map((g) => (
                <div key={g.groupName} className="p-3 space-y-1.5">
                  <div className="text-xs font-semibold text-[#0D306F]">{g.groupName}</div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                    {g.items.map((it) => {
                      const checked = newRoleForm.permissions.includes(it.code);
                      return (
                        <label key={it.code} className="inline-flex items-center gap-1.5 text-xs text-[#465B78] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setNewRoleForm((prev) => ({
                                ...prev,
                                permissions: checked
                                  ? prev.permissions.filter((p) => p !== it.code)
                                  : [...prev.permissions, it.code],
                              }))
                            }
                            className="rounded border-[#B8D0EC]"
                          />
                          {it.label}
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-[#DCE5F2]">
            <button type="button" onClick={() => setCreateOpen(false)} className={btnSecondary}>取消</button>
            <button
              type="submit"
              disabled={busyAction !== null || newRoleForm.permissions.length === 0 || createCustomDeptInvalid}
              className={btnPrimary}
            >
              创建角色
            </button>
          </div>
        </form>
      </NativeDialog>
    </div>
  );
}

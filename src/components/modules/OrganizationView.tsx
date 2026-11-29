import { Building2, FileText, Link2, Pencil, Plus, ShieldCheck, Trash2, UserPlus, Users, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { EligibleProjectMember, useAppStore } from '../../store/useAppStore';
import { ProjectMemberRole, Role, RoleDataScope } from '../../types/domain';
import { getUserWorkload } from '../../utils/metrics';
import { DirectorySyncAndSsoPanel } from './DirectorySyncAndSsoPanel';

const AUDIT_CATEGORIES = [
  '全部',
  '任务创建',
  '任务编辑',
  '任务拆解',
  '任务派发',
  'Agent执行',
  '催办升级',
  '审批验收',
  '系统集成',
  '权限变更',
  '异常告警',
];

const DATA_SCOPE_OPTIONS: Array<{ value: RoleDataScope; label: string }> = [
  { value: 'enterprise', label: '全企业范围（可跨所有部门读写）' },
  { value: 'department', label: '本部门 + 授权项目范围' },
  { value: 'project', label: '仅被显式授权的项目范围' },
  { value: 'integration', label: '系统集成域（连接器/流程/事务 + 授权项目）' },
  { value: 'self_department', label: '仅个人负责/参与任务 + 授权项目' },
];

const PROJECT_ROLE_LABELS: Record<ProjectMemberRole, string> = {
  project_admin: '项目管理员（可管理成员/验收/编辑）',
  project_editor: '项目编辑成员（可创建/编辑项目任务）',
  project_viewer: '项目只读成员（仅可查看项目与任务）',
};

const PERMISSION_GROUP_LABELS: Record<string, string> = {
  workitem: '工作事项',
  project: '项目管理',
  signal: '收件箱信号',
  agent: 'Agent 执行',
  execution: '执行控制',
  discovery: 'AI 工作发现',
  risk: '风控巡检',
  connector: '企业连接器',
  workflow: '低代码工作流',
  transaction: '跨系统事务',
  analytics: '管理看板',
  audit: '审计日志',
  org: '组织与权限',
};

export function OrganizationView() {
  const {
    organization,
    departments,
    roles,
    users,
    projects,
    projectMembers,
    workItems,
    events,
    auditIntegrity,
    currentUserId,
    currentRole,
    permissions,
    rbacMatrix,
    allPermissionActions,
    busyAction,
    navigate,
    createCustomRole,
    updateCustomRole,
    deleteCustomRole,
    assignUserRole,
    fetchProjectEligibleMembers,
    addProjectMember,
    removeProjectMember,
  } = useAppStore();

  const [tab, setTab] = useState<'org' | 'rbac' | 'directory_sso' | 'audit'>('org');
  const [auditCat, setAuditCat] = useState('全部');

  // Custom RBAC role modal state
  const [roleModalOpen, setRoleModalOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<Role | null>(null);
  const [roleName, setRoleName] = useState('');
  const [roleCode, setRoleCode] = useState('');
  const [roleDesc, setRoleDesc] = useState('');
  const [roleScope, setRoleScope] = useState<RoleDataScope>('department');
  const [rolePerms, setRolePerms] = useState<string[]>(['workitem:read', 'project:read', 'analytics:self']);

  // Project-level cross-department membership panel state
  const [selectedProjectId, setSelectedProjectId] = useState(projects[0]?.id || '');
  const [eligibleUsers, setEligibleUsers] = useState<EligibleProjectMember[]>([]);
  const [selectedCandidateId, setSelectedCandidateId] = useState('');
  const [selectedProjectRole, setSelectedProjectRole] = useState<ProjectMemberRole>('project_editor');

  const canManageOrg = permissions.includes('org:manage');

  const activeProject = projects.find((p) => p.id === selectedProjectId) || projects[0];
  const currentProjectMembers = useMemo(
    () => (activeProject ? projectMembers.filter((m) => m.projectId === activeProject.id) : []),
    [activeProject, projectMembers]
  );

  const canManageSelectedProject = useMemo(() => {
    if (!activeProject) return false;
    if (canManageOrg || currentRole?.dataScope === 'enterprise' || currentRole?.code === 'EXECUTIVE') return true;
    const myDeptId = users.find((u) => u.id === currentUserId)?.departmentId;
    if (
      (currentRole?.code === 'DEPT_LEAD' || currentRole?.dataScope === 'department') &&
      myDeptId === activeProject.departmentId
    ) {
      return true;
    }
    return projectMembers.some(
      (m) => m.projectId === activeProject.id && m.userId === currentUserId && m.projectRole === 'project_admin'
    );
  }, [activeProject, canManageOrg, currentRole, currentUserId, projectMembers, users]);

  useEffect(() => {
    if (!selectedProjectId && projects[0]?.id) {
      setSelectedProjectId(projects[0].id);
    }
  }, [projects, selectedProjectId]);

  useEffect(() => {
    if (tab !== 'rbac' || !activeProject || !canManageSelectedProject) {
      setEligibleUsers([]);
      return;
    }
    let alive = true;
    void fetchProjectEligibleMembers(activeProject.id).then((list) => {
      if (!alive) return;
      setEligibleUsers(list);
      if (list.length > 0 && !list.some((u) => u.id === selectedCandidateId)) {
        setSelectedCandidateId(list[0].id);
      }
    });
    return () => {
      alive = false;
    };
  }, [tab, activeProject?.id, canManageSelectedProject, fetchProjectEligibleMembers]);

  const groupedPermissions = useMemo(() => {
    const groups: Record<string, string[]> = {};
    for (const perm of allPermissionActions) {
      const prefix = perm.split(':')[0] || 'other';
      if (!groups[prefix]) groups[prefix] = [];
      groups[prefix].push(perm);
    }
    return groups;
  }, [allPermissionActions]);

  const openCreateRoleModal = () => {
    setEditingRole(null);
    setRoleName('');
    setRoleCode('');
    setRoleDesc('');
    setRoleScope('project');
    setRolePerms(['workitem:read', 'workitem:write', 'project:read', 'analytics:self']);
    setRoleModalOpen(true);
  };

  const openEditRoleModal = (role: Role) => {
    setEditingRole(role);
    setRoleName(role.name);
    setRoleCode(role.code);
    setRoleDesc(role.description);
    setRoleScope(role.dataScope || 'department');
    setRolePerms([...role.permissions]);
    setRoleModalOpen(true);
  };

  const togglePermission = (perm: string) => {
    setRolePerms((prev) => (prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm]));
  };

  const handleSaveRole = async () => {
    if (editingRole) {
      const updated = await updateCustomRole(editingRole.id, {
        name: roleName.trim(),
        description: roleDesc.trim(),
        dataScope: roleScope,
        permissions: rolePerms,
      });
      if (updated) setRoleModalOpen(false);
    } else {
      const created = await createCustomRole({
        name: roleName.trim(),
        code: roleCode.trim().toUpperCase(),
        description: roleDesc.trim(),
        dataScope: roleScope,
        permissions: rolePerms,
      });
      if (created) setRoleModalOpen(false);
    }
  };

  const filteredEvents = events.filter((e) => auditCat === '全部' || e.category === auditCat);

  return (
    <div className="space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-[-0.025em]">组织架构、服务端 RBAC 与全链路审计</h1>
          <p className="text-[13px] text-slate-500 mt-1 tabular-nums">
            {organization.name} ({organization.code}) · 当前服务端认证角色：{currentRole?.name || '成员'}（已授权限 {permissions.length} 项）
          </p>
        </div>

        <div className="inline-flex flex-wrap bg-white border border-slate-200 rounded-lg p-1 gap-1 self-start">
          {[
            { id: 'org', label: '组织与成员能力画像', icon: Building2 },
            { id: 'rbac', label: '角色与项目级权限', icon: ShieldCheck },
            { id: 'directory_sso', label: '通讯录同步与 SSO 认证', icon: Link2 },
            { id: 'audit', label: '全链路服务端审计日志', icon: FileText },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as 'org' | 'rbac' | 'directory_sso' | 'audit')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] rounded-md transition-colors ${
                  active ? 'bg-blue-700 text-white font-medium' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {tab === 'directory_sso' && <DirectorySyncAndSsoPanel />}

      {tab === 'org' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {departments.map((d) => {
              const mgr = users.find((u) => u.id === d.managerId);
              const members = users.filter((u) => u.departmentId === d.id);
              return (
                <div key={d.id} className="bg-white border border-slate-200 rounded-lg p-4 space-y-2 text-[13px]">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-900">{d.name}</span>
                    <span className="tabular-nums text-slate-500">{d.code}</span>
                  </div>
                  <p className="text-slate-600">{d.description}</p>
                  <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-slate-500">
                    <span>负责人：{mgr?.name || d.managerId}</span>
                    <span className="tabular-nums">{members.length} 人 · {d.capacityHoursPerWeek}h/周</span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-1.5 tabular-nums">
                <Users className="w-4 h-4 text-blue-700" />
                <span>成员技能图谱与角色分配 ({users.length})</span>
              </h2>
              {canManageOrg && (
                <span className="text-[13px] text-slate-500">管理员可直接调整成员的 RBAC 角色（服务端实时生效并记审计）</span>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[13px] text-left">
                <thead className="text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="py-2.5">成员 / 岗位</th>
                    <th className="py-2.5">部门 / 角色</th>
                    <th className="py-2.5">专业技能标签</th>
                    <th className="py-2.5 text-right">按期率</th>
                    <th className="py-2.5 text-right">当前负载</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {users.map((u) => {
                    const dept = departments.find((d) => d.id === u.departmentId);
                    const role = roles.find((r) => r.id === u.roleId);
                    const wl = getUserWorkload(u, workItems);
                    return (
                      <tr
                        key={u.id}
                        onClick={() => navigate('workitems', { filterOwnerId: u.id })}
                        className="hover:bg-slate-50 cursor-pointer"
                      >
                        <td className="py-2.5">
                          <div className="font-semibold text-slate-900">{u.name}</div>
                          <div className="text-[13px] text-slate-500">{u.title}</div>
                        </td>
                        <td className="py-2.5" onClick={(e) => e.stopPropagation()}>
                          <div className="text-slate-800">{dept?.name}</div>
                          {canManageOrg ? (
                            <select
                              aria-label={`修改 ${u.name} 的角色`}
                              value={u.roleId}
                              disabled={busyAction === `rbac:assign-user:${u.id}`}
                              onChange={(e) => void assignUserRole(u.id, e.target.value)}
                              className="mt-1 text-[13px] text-blue-700 font-medium bg-white border border-slate-300 rounded-md px-2 py-1 focus:border-blue-700 focus:outline-none"
                            >
                              {roles.map((r) => (
                                <option key={r.id} value={r.id}>
                                  {r.name} ({r.code})
                                </option>
                              ))}
                            </select>
                          ) : (
                            <div className="text-[13px] text-blue-700 font-medium">{role?.name}</div>
                          )}
                        </td>
                        <td className="py-2.5 text-slate-600 max-w-sm">
                          {(u.skills || []).join(' · ') || '通用协同'}
                        </td>
                        <td className="py-2.5 text-right tabular-nums text-emerald-700 font-medium">
                          {wl.onTimeRate}%
                        </td>
                        <td className="py-2.5 text-right tabular-nums">
                          <span className={wl.loadPercent >= 100 ? 'text-red-600 font-semibold' : 'text-slate-700'}>
                            {wl.loadPercent}%
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'rbac' && (
        <div className="space-y-4">
          {/* Custom RBAC Roles Management */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">自定义角色与权限策略（服务端权威校验）</h2>
                <p className="text-[13px] text-slate-500 mt-0.5">
                  支持按岗位创建自定义角色并配置细粒度权限与数据隔离域，所有变更立即生效并写入不可篡改审计日志
                </p>
              </div>
              {canManageOrg && (
                <button
                  type="button"
                  onClick={openCreateRoleModal}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  <span>新建自定义角色</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {roles.map((r) => {
                const policy = rbacMatrix.find((m) => m.roleCode === r.code);
                const boundCount = users.filter((u) => u.roleId === r.id).length;
                return (
                  <div key={r.id} className="bg-slate-50/80 rounded-lg p-4 space-y-2 text-[13px]">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-semibold text-slate-900 truncate">{r.name}</span>
                        <span className="text-slate-500 shrink-0">{r.isSystem ? '系统内置' : '自定义'}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono text-blue-700">{r.code}</span>
                        {canManageOrg && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEditRoleModal(r)}
                              className="text-slate-500 hover:text-blue-700 p-1"
                              title="编辑角色权限"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            {!r.isSystem && (
                              <button
                                type="button"
                                onClick={() => void deleteCustomRole(r.id)}
                                className="text-slate-500 hover:text-red-600 p-1"
                                title="删除自定义角色"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                    <p className="text-slate-600">{r.description}</p>
                    {policy && (
                      <div className="text-[13px] text-slate-700 bg-white rounded-md px-3 py-1.5 flex items-center justify-between gap-2">
                        <span>
                          数据范围：<span className="font-semibold text-slate-900">{policy.dataScopeLabel}</span>
                        </span>
                        <span className="tabular-nums text-slate-500 shrink-0">{boundCount} 人</span>
                      </div>
                    )}
                    <div className="text-[13px] text-slate-600 pt-1">
                      高风险 Agent 授权：{r.canApproveHighRiskAgent ? '允许' : '禁止 (403)'} ｜ AI 发现立项审批：
                      {r.canApproveDiscovery ? '允许' : '禁止 (403)'}
                    </div>
                    <div className="pt-2 border-t border-slate-200/70 text-[13px] text-slate-700 break-words">
                      权限项（{r.permissions.length}）：{r.permissions.join(' · ')}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Project-Level Cross-Department Authorization Panel */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <h2 className="text-base font-semibold text-slate-900 flex items-center gap-1.5">
                  <UserPlus className="w-4 h-4 text-blue-700" />
                  <span>项目级跨部门权限授权（Project-Level ACL）</span>
                </h2>
                <p className="text-[13px] text-slate-500 mt-0.5">
                  在保持部门级严格隔离的前提下，按项目授予跨部门协作成员只读（Viewer）、编辑（Editor）或管理验收（Admin）权限
                </p>
              </div>
              {projects.length > 0 && (
                <select
                  aria-label="选择需要管理成员的项目"
                  value={activeProject?.id || ''}
                  onChange={(e) => setSelectedProjectId(e.target.value)}
                  className="text-[13px] border border-slate-300 rounded-md px-3 py-2 bg-white font-medium text-slate-800"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} · {p.name}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {activeProject ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50/90 rounded-md px-3.5 py-2.5 text-[13px] text-slate-700">
                  <span>
                    归属部门：
                    <strong className="text-slate-900">
                      {departments.find((d) => d.id === activeProject.departmentId)?.name || activeProject.departmentId}
                    </strong>
                    {' · '}项目负责人：
                    <strong className="text-slate-900">
                      {users.find((u) => u.id === activeProject.ownerId)?.name || activeProject.ownerId}
                    </strong>
                  </span>
                  <span className="tabular-nums text-slate-500">
                    显式项目授权成员：{currentProjectMembers.length} 人
                  </span>
                </div>

                {canManageSelectedProject && (
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 text-[13px] items-center">
                    <select
                      value={selectedCandidateId}
                      onChange={(e) => setSelectedCandidateId(e.target.value)}
                      className="md:col-span-5 border border-slate-300 rounded-md px-3 py-2 bg-white"
                    >
                      {eligibleUsers.length === 0 && <option value="">正在加载候选成员...</option>}
                      {eligibleUsers.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} · {c.departmentName} ({c.title})
                        </option>
                      ))}
                    </select>
                    <select
                      value={selectedProjectRole}
                      onChange={(e) => setSelectedProjectRole(e.target.value as ProjectMemberRole)}
                      className="md:col-span-5 border border-slate-300 rounded-md px-3 py-2 bg-white"
                    >
                      {(Object.keys(PROJECT_ROLE_LABELS) as ProjectMemberRole[]).map((roleKey) => (
                        <option key={roleKey} value={roleKey}>
                          {PROJECT_ROLE_LABELS[roleKey]}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!selectedCandidateId || busyAction === `project-member:add:${activeProject.id}`}
                      onClick={() => void addProjectMember(activeProject.id, selectedCandidateId, selectedProjectRole)}
                      className="md:col-span-2 inline-flex items-center justify-center gap-1 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      授予权限
                    </button>
                  </div>
                )}

                {currentProjectMembers.length === 0 ? (
                  <p className="text-[13px] text-slate-500">
                    该项目当前未添加额外跨部门授权成员（仅所属部门成员、项目负责人与企业高管可见）。
                  </p>
                ) : (
                  <div className="overflow-x-auto border border-slate-200 rounded-md">
                    <table className="w-full text-[13px] text-left">
                      <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="py-2 px-3 font-medium">授权成员</th>
                          <th className="py-2 px-3 font-medium">项目级角色</th>
                          <th className="py-2 px-3 font-medium">授权人 / 时间</th>
                          {canManageSelectedProject && <th className="py-2 px-3 text-right font-medium">操作</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {currentProjectMembers.map((m) => {
                          const userInfo =
                            users.find((u) => u.id === m.userId) ||
                            eligibleUsers.find((c) => c.id === m.userId);
                          const deptName =
                            departments.find((d) => d.id === userInfo?.departmentId)?.name ||
                            (userInfo && 'departmentName' in userInfo ? userInfo.departmentName : userInfo?.departmentId) ||
                            '';
                          return (
                            <tr key={m.id}>
                              <td className="py-2.5 px-3">
                                <span className="font-semibold text-slate-900">{userInfo?.name || m.userId}</span>
                                {deptName && <span className="text-slate-500 ml-2">{deptName}</span>}
                              </td>
                              <td className="py-2.5 px-3 font-medium text-blue-700">
                                {PROJECT_ROLE_LABELS[m.projectRole]}
                              </td>
                              <td className="py-2.5 px-3 text-slate-500 tabular-nums">
                                {m.grantedBy} · {m.createdAt}
                              </td>
                              {canManageSelectedProject && (
                                <td className="py-2.5 px-3 text-right">
                                  <button
                                    type="button"
                                    onClick={() => void removeProjectMember(activeProject.id, m.userId)}
                                    className="text-red-600 hover:underline font-medium"
                                  >
                                    撤销授权
                                  </button>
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
            ) : (
              <p className="text-[13px] text-slate-500">当前可见范围内暂无项目</p>
            )}
          </div>

          {/* Authoritative RBAC Matrix */}
          {rbacMatrix.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-2.5">
              <h2 className="text-base font-semibold text-slate-900">角色 × 资源 × 操作权限矩阵（服务端权威策略）</h2>
              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-[13px] text-left">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap">资源域</th>
                      {rbacMatrix.map((entry) => (
                        <th key={entry.roleCode} className="py-2.5 px-3 font-semibold min-w-[200px]">
                          <div className="text-slate-900">{entry.roleName}</div>
                          <div className="font-mono text-[13px] text-blue-700 font-normal">
                            {entry.roleCode} · {entry.dataScopeLabel}
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {Object.keys(rbacMatrix[0].resources).map((resourceKey) => (
                      <tr key={resourceKey} className="align-top hover:bg-slate-50/70">
                        <td className="py-2.5 px-3 font-mono font-semibold text-slate-800 whitespace-nowrap">
                          {resourceKey}
                        </td>
                        {rbacMatrix.map((entry) => {
                          const cell = entry.resources[resourceKey];
                          const hasActions = cell && cell.actions.length > 0;
                          return (
                            <td key={`${entry.roleCode}-${resourceKey}`} className="py-2.5 px-3">
                              {hasActions ? (
                                <div className="space-y-1">
                                  <div className="font-mono text-[13px] text-emerald-800 break-words">
                                    {cell.actions.join(', ')}
                                  </div>
                                  <div className="text-[13px] text-slate-500">{cell.scopeRule}</div>
                                </div>
                              ) : (
                                <div className="space-y-0.5">
                                  <div className="font-semibold text-[13px] text-red-600">禁止 (403)</div>
                                  <div className="text-[13px] text-slate-500">{cell?.scopeRule || '无权访问'}</div>
                                </div>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'audit' && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900 tabular-nums">全链路服务端不可变审计日志 ({filteredEvents.length})</h2>
            <div className="flex flex-wrap gap-1">
              {AUDIT_CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setAuditCat(cat)}
                  className={`px-2.5 py-1 text-[13px] rounded-md transition-colors ${
                    auditCat === cat ? 'bg-blue-700 text-white font-medium' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          {!permissions.includes('audit:read') ? (
            <div className="bg-amber-50 border border-amber-200 rounded-md p-4 text-[13px] text-amber-900">
              当前角色「{currentRole?.name}」不具备 <code>audit:read</code> 审计查询权限，服务端已隔离审计数据。请使用具备审计权限的账号（部门负责人、集成管理员或企业高管）重新登录查看。
            </div>
          ) : (
            <div className="space-y-3">
              {auditIntegrity && (
                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50/90 rounded-md px-3.5 py-2.5 text-[13px] text-slate-700">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 tabular-nums">
                    <span className={auditIntegrity.appendOnlyProtected ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                      只追加保护：{auditIntegrity.appendOnlyProtected ? '已启用数据库级防修改/防删除触发器' : '未启用'}
                    </span>
                    <span className={auditIntegrity.chainValid ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                      哈希链完整性：{auditIntegrity.chainValid ? `校验通过（${auditIntegrity.chainedCount}/${auditIntegrity.totalCount} 条已上链）` : `发现 ${auditIntegrity.brokenIds.length} 条异常`}
                    </span>
                    <span className="text-slate-600">
                      演示重置策略：{auditIntegrity.demoResetAllowed ? '允许（保留全部审计历史）' : '生产环境已禁止'}
                    </span>
                  </div>
                </div>
              )}
              <div className="overflow-x-auto max-h-[560px] overflow-y-auto">
                <table className="w-full text-[13px] text-left">
                  <thead className="text-slate-600 border-b border-slate-200 sticky top-0 bg-white">
                    <tr>
                      <th className="py-2.5">时间</th>
                      <th className="py-2.5">分类</th>
                      <th className="py-2.5">操作人</th>
                      <th className="py-2.5">对象</th>
                      <th className="py-2.5">动作与结果</th>
                      <th className="py-2.5">详情</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredEvents.map((ev) => (
                      <tr key={ev.id}>
                        <td className="py-2.5 tabular-nums text-slate-500 whitespace-nowrap pr-3">{ev.timestamp}</td>
                        <td className="py-2.5 font-medium text-slate-700 whitespace-nowrap pr-3">{ev.category || '任务编辑'}</td>
                        <td className="py-2.5 text-slate-800 whitespace-nowrap pr-3">{ev.actorName}</td>
                        <td className="py-2.5 font-mono text-slate-600 whitespace-nowrap pr-3">
                          {ev.entityType}:{ev.entityId}
                        </td>
                        <td className="py-2.5 whitespace-nowrap pr-3">
                          <span className="font-semibold text-slate-900">{ev.action}</span>{' '}
                          <span
                            className={
                              ev.result === '拒绝' || ev.result === '失败' ? 'text-red-600 font-semibold' : 'text-emerald-700'
                            }
                          >
                            [{ev.result || '成功'}]
                          </span>
                        </td>
                        <td className="py-2.5 text-slate-600">{ev.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Create / Edit Custom RBAC Role Modal */}
      {roleModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg w-full max-w-2xl shadow-xl overflow-hidden max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-900">
                {editingRole ? `编辑角色权限：${editingRole.name}` : '新建自定义 RBAC 角色'}
              </h2>
              <button
                type="button"
                aria-label="关闭角色配置弹窗"
                onClick={() => setRoleModalOpen(false)}
                className="text-slate-500 hover:text-slate-800 p-1 rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto text-[13px]">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-medium mb-1">角色名称 *</label>
                  <input
                    value={roleName}
                    onChange={(e) => setRoleName(e.target.value)}
                    placeholder="例如：专项 PMO / 质量审计官"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">角色编码（大写字母/下划线）*</label>
                  <input
                    value={roleCode}
                    disabled={Boolean(editingRole)}
                    onChange={(e) => setRoleCode(e.target.value.toUpperCase())}
                    placeholder="例如：PROJECT_PMO"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md disabled:bg-slate-100 focus:border-blue-700 focus:outline-none"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-slate-700 font-medium mb-1">数据隔离范围 *</label>
                  <select
                    value={roleScope}
                    disabled={editingRole?.code === 'EXECUTIVE'}
                    onChange={(e) => setRoleScope(e.target.value as RoleDataScope)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white disabled:bg-slate-100"
                  >
                    {DATA_SCOPE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="md:col-span-2">
                  <label className="block text-slate-700 font-medium mb-1">角色职责说明</label>
                  <input
                    value={roleDesc}
                    onChange={(e) => setRoleDesc(e.target.value)}
                    placeholder="说明该角色的业务适用场景..."
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
                  />
                </div>
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900 tabular-nums">
                    功能操作权限勾选（已选 {rolePerms.length} 项）
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {Object.entries(groupedPermissions).map(([group, items]) => (
                    <div key={group} className="bg-slate-50/90 rounded-md p-3 space-y-1.5">
                      <div className="font-semibold text-slate-800">
                        {PERMISSION_GROUP_LABELS[group] || group}
                      </div>
                      <div className="space-y-1">
                        {items.map((perm) => (
                          <label key={perm} className="flex items-center gap-2 text-slate-700 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={rolePerms.includes(perm)}
                              onChange={() => togglePermission(perm)}
                            />
                            <span className="font-mono">{perm}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 px-5 py-3.5 border-t border-slate-200 bg-slate-50/60">
              <button
                type="button"
                onClick={() => setRoleModalOpen(false)}
                className="px-3.5 py-2 text-[13px] text-slate-600 border border-slate-200 bg-white hover:bg-slate-50 rounded-md"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!roleName.trim() || (!editingRole && !roleCode.trim()) || rolePerms.length === 0}
                onClick={() => void handleSaveRole()}
                className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md transition-colors"
              >
                {editingRole ? '保存角色策略' : '创建自定义角色'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

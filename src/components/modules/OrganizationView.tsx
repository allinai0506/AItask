import { Building2, Download, FileText, Link2, PackagePlus, Pencil, Plus, RefreshCw, Save, ShieldCheck, Sun, Target, Trash2, UserPlus, Users, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { EligibleProjectMember, useAppStore } from '../../store/useAppStore';
import { Organization, ProjectMemberRole, Role, RoleDataScope, User } from '../../types/domain';
import { downloadCsvFile, downloadJsonFile } from '../../utils/exportData';
import { getUserWorkload } from '../../utils/metrics';
import { NativeDialog } from '../shared/NativeDialog';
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
    authStatus,
    permissions,
    rbacMatrix,
    allPermissionActions,
    busyAction,
    navigate,
    deployDemoPack,
    createCustomRole,
    updateCustomRole,
    deleteCustomRole,
    assignUserRole,
    updateStrategicGoals,
    updateUserProfile,
    createDepartment,
    updateDepartment,
    deleteDepartment,
    createUser,
    updateUserOrg,
    deleteUser,
    verifyAuditIntegrity,
    showToast,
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
  const myDeptId = users.find((u) => u.id === currentUserId)?.departmentId;

  // Strategic Goals inline editing state
  const [goalEditing, setGoalEditing] = useState(false);
  const [goalDrafts, setGoalDrafts] = useState<Organization['strategicGoals']>(organization.strategicGoals || []);

  useEffect(() => {
    if (!goalEditing) {
      setGoalDrafts(organization.strategicGoals || []);
    }
  }, [organization.strategicGoals, goalEditing]);

  // User Skills / Capacity Profile Modal state
  const [editingProfileUser, setEditingProfileUser] = useState<User | null>(null);
  const [profileTitle, setProfileTitle] = useState('');
  const [profileSkillsText, setProfileSkillsText] = useState('');
  const [profileRespText, setProfileRespText] = useState('');
  const [profileWeeklyPoints, setProfileWeeklyPoints] = useState(10);
  const [profileAvailableHours, setProfileAvailableHours] = useState(36);

  // Department CRUD form state
  const [deptFormOpen, setDeptFormOpen] = useState(false);
  const [editingDeptId, setEditingDeptId] = useState<string | null>(null);
  const [deptName, setDeptName] = useState('');
  const [deptCode, setDeptCode] = useState('');
  const [deptManagerId, setDeptManagerId] = useState('');
  const [deptDesc, setDeptDesc] = useState('');
  const [deptCapacity, setDeptCapacity] = useState(160);

  // New Member inline form state
  const [newUserOpen, setNewUserOpen] = useState(false);
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserTitle, setNewUserTitle] = useState('');
  const [newUserDeptId, setNewUserDeptId] = useState(departments[0]?.id || '');
  const [newUserRoleId, setNewUserRoleId] = useState(roles.find((r) => r.code === 'MEMBER')?.id || roles[0]?.id || 'role-member');
  const [newUserSkills, setNewUserSkills] = useState('');
  const [newUserHours, setNewUserHours] = useState(36);
  const [newUserPassword, setNewUserPassword] = useState('');

  const openCreateDeptForm = () => {
    setEditingDeptId(null);
    setDeptName('');
    setDeptCode('');
    setDeptManagerId(currentUserId || users[0]?.id || '');
    setDeptDesc('');
    setDeptCapacity(160);
    setDeptFormOpen(true);
  };

  const openEditDeptForm = (d: (typeof departments)[number]) => {
    setEditingDeptId(d.id);
    setDeptName(d.name);
    setDeptCode(d.code);
    setDeptManagerId(d.managerId || '');
    setDeptDesc(d.description || '');
    setDeptCapacity(d.capacityHoursPerWeek || 160);
    setDeptFormOpen(true);
  };

  const handleSubmitDept = async () => {
    if (!deptName.trim() || !deptCode.trim()) {
      showToast('请填写部门名称与部门编码（如 AI_OPS）', 'warning');
      return;
    }
    if (editingDeptId) {
      const updated = await updateDepartment(editingDeptId, {
        name: deptName.trim(),
        code: deptCode.trim().toUpperCase(),
        managerId: deptManagerId || undefined,
        description: deptDesc.trim(),
        capacityHoursPerWeek: deptCapacity,
      });
      if (updated) {
        setDeptFormOpen(false);
        setEditingDeptId(null);
      }
    } else {
      const created = await createDepartment({
        name: deptName.trim(),
        code: deptCode.trim().toUpperCase(),
        managerId: deptManagerId || undefined,
        description: deptDesc.trim(),
        capacityHoursPerWeek: deptCapacity,
      });
      if (created) {
        setDeptFormOpen(false);
      }
    }
  };

  const handleSubmitNewUser = async () => {
    if (!newUserName.trim() || !newUserEmail.trim() || !newUserTitle.trim()) {
      showToast('请完整填写成员姓名、企业邮箱与岗位头衔', 'warning');
      return;
    }
    const created = await createUser({
      name: newUserName.trim(),
      email: newUserEmail.trim(),
      title: newUserTitle.trim(),
      departmentId: newUserDeptId || departments[0]?.id || '',
      roleId: newUserRoleId || 'role-member',
      availableHoursPerWeek: newUserHours,
      weeklyCapacityPoints: Math.max(4, Math.round(newUserHours / 3)),
      skills: newUserSkills.split(/[,，、\s]+/).map((s) => s.trim()).filter(Boolean),
      initialPassword: newUserPassword.trim() || undefined,
    });
    if (created) {
      setNewUserOpen(false);
      setNewUserName('');
      setNewUserEmail('');
      setNewUserTitle('');
      setNewUserSkills('');
      setNewUserPassword('');
    }
  };

  const canEditUserProfile = (target: User) => {
    if (canManageOrg || currentRole?.dataScope === 'enterprise' || currentRole?.code === 'EXECUTIVE') return true;
    if (
      (currentRole?.code === 'DEPT_LEAD' || currentRole?.dataScope === 'department') &&
      myDeptId &&
      target.departmentId === myDeptId
    ) {
      return true;
    }
    return false;
  };

  const openEditProfileModal = (u: User) => {
    setEditingProfileUser(u);
    setProfileTitle(u.title || '');
    setProfileSkillsText((u.skills || []).join('、'));
    setProfileRespText((u.responsibilities || []).join('、'));
    setProfileWeeklyPoints(u.weeklyCapacityPoints || 10);
    setProfileAvailableHours(u.availableHoursPerWeek ?? 36);
  };

  const handleSaveUserProfile = async () => {
    if (!editingProfileUser) return;
    const skills = profileSkillsText
      .split(/[,，、;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const responsibilities = profileRespText
      .split(/[,，、;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const ok = await updateUserProfile(editingProfileUser.id, {
      title: profileTitle.trim(),
      skills,
      responsibilities,
      weeklyCapacityPoints: Number(profileWeeklyPoints),
      availableHoursPerWeek: Number(profileAvailableHours),
    });
    if (ok) setEditingProfileUser(null);
  };

  const handleAddGoalDraft = () => {
    setGoalEditing(true);
    setGoalDrafts((prev) => [
      ...prev,
      {
        id: `sg-${Date.now().toString().slice(-5)}`,
        title: '',
        quarter: '2026 Q4',
        targetMetric: '',
        ownerDeptId: departments[0]?.id || '',
      },
    ]);
  };

  const handleSaveGoals = async () => {
    const cleaned = goalDrafts.map((g) => ({
      ...g,
      id: g.id.trim(),
      title: g.title.trim(),
      quarter: (g.quarter || '2026 Q4').trim(),
      targetMetric: g.targetMetric.trim(),
      ownerDeptId: g.ownerDeptId.trim(),
    }));
    if (cleaned.length === 0 || cleaned.some((g) => !g.title || !g.quarter || !g.targetMetric || !g.ownerDeptId)) {
      return;
    }
    const ok = await updateStrategicGoals(cleaned);
    if (ok) setGoalEditing(false);
  };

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

  const groupedPermissions = useMemo(
    () => Object.groupBy(allPermissionActions, (perm) => perm.split(':')[0] || 'other'),
    [allPermissionActions]
  );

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
          {/* Enterprise Strategic Goals Maintenance */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
              <div>
                <h2 className="text-base font-semibold text-slate-900 flex items-center gap-1.5 tabular-nums">
                  <Target className="w-4 h-4 text-blue-700" />
                  <span>企业年度战略目标 ({organization.strategicGoals.length})</span>
                </h2>
                <p className="text-[13px] text-slate-500 mt-0.5">
                  新建项目与企业战略看板将实时对齐此处维护的战略目标；已被项目引用的战略目标受外键保护不可直接删除
                </p>
              </div>
              {canManageOrg && (
                <div className="flex flex-wrap items-center gap-2">
                  {authStatus?.allowTestAccounts && authStatus?.demoResetAllowed !== false && !goalEditing && (
                    <>
                      <button
                        type="button"
                        disabled={busyAction === 'admin:deploy-demo-pack'}
                        onClick={() => void deployDemoPack('solar_pv_ci')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-semibold text-white bg-amber-600 hover:bg-amber-700 disabled:opacity-50 rounded-md"
                      >
                        <Sun className="w-3.5 h-3.5" />
                        <span>
                          {busyAction === 'admin:deploy-demo-pack'
                            ? '正在切换演示包...'
                            : '一键切换光伏电站演示包'}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={busyAction === 'admin:deploy-demo-pack'}
                        onClick={() => void deployDemoPack('enterprise_general')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
                      >
                        <PackagePlus className="w-3.5 h-3.5" />
                        <span>部署通用演示包</span>
                      </button>
                    </>
                  )}
                  {!goalEditing ? (
                    <button
                      type="button"
                      onClick={() => {
                        setGoalDrafts(structuredClone(organization.strategicGoals || []));
                        setGoalEditing(true);
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-md"
                    >
                      <Pencil className="w-3.5 h-3.5" /> 维护战略目标
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={handleAddGoalDraft}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-md"
                      >
                        <Plus className="w-3.5 h-3.5" /> 新增目标
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setGoalDrafts(organization.strategicGoals || []);
                          setGoalEditing(false);
                        }}
                        className="px-3 py-1.5 text-[13px] text-slate-600 border border-slate-200 bg-white hover:bg-slate-50 rounded-md"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={
                          busyAction === 'org:strategic-goals' ||
                          goalDrafts.length === 0 ||
                          goalDrafts.some((g) => !g.title.trim() || !g.targetMetric.trim() || !g.ownerDeptId)
                        }
                        onClick={() => void handleSaveGoals()}
                        className="inline-flex items-center gap-1 px-3.5 py-1.5 text-[13px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 rounded-md"
                      >
                        <Save className="w-3.5 h-3.5" />
                        <span>{busyAction === 'org:strategic-goals' ? '保存中...' : '保存战略目标'}</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            {goalEditing ? (
              <div className="space-y-2.5">
                {goalDrafts.map((g, idx) => {
                  const linkedCount = projects.filter((p) => p.strategicGoalId === g.id).length;
                  return (
                    <div
                      key={g.id}
                      className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center bg-slate-50/90 border border-slate-200 rounded-md p-3 text-[13px]"
                    >
                      <div className="md:col-span-4">
                        <input
                          value={g.title}
                          onChange={(e) =>
                            setGoalDrafts((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, title: e.target.value } : item))
                            )
                          }
                          placeholder="战略目标标题 *"
                          className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                        />
                      </div>
                      <div className="md:col-span-2">
                        <input
                          value={g.quarter}
                          onChange={(e) =>
                            setGoalDrafts((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, quarter: e.target.value } : item))
                            )
                          }
                          placeholder="周期 如 2026 Q4 *"
                          className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white tabular-nums"
                        />
                      </div>
                      <div className="md:col-span-3">
                        <input
                          value={g.targetMetric}
                          onChange={(e) =>
                            setGoalDrafts((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, targetMetric: e.target.value } : item))
                            )
                          }
                          placeholder="量化指标（如 交付周期 -25%）*"
                          className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                        />
                      </div>
                      <div className="md:col-span-2">
                        <select
                          value={g.ownerDeptId}
                          onChange={(e) =>
                            setGoalDrafts((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, ownerDeptId: e.target.value } : item))
                            )
                          }
                          className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                        >
                          <option value="">-- 牵头部门 --</option>
                          {departments.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="md:col-span-1 flex items-center justify-end gap-1.5">
                        {linkedCount > 0 ? (
                          <span
                            className="text-[13px] text-slate-500 whitespace-nowrap tabular-nums"
                            title={`已有 ${linkedCount} 个项目关联此目标，不可删除`}
                          >
                            {linkedCount}项目
                          </span>
                        ) : (
                          goalDrafts.length > 1 && (
                            <button
                              type="button"
                              onClick={() => setGoalDrafts((prev) => prev.filter((_, i) => i !== idx))}
                              className="p-1 text-slate-400 hover:text-red-600 rounded"
                              title="删除该战略目标"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[13px]">
                {organization.strategicGoals.map((g) => {
                  const dept = departments.find((d) => d.id === g.ownerDeptId);
                  const linkedCount = projects.filter((p) => p.strategicGoalId === g.id).length;
                  return (
                    <div key={g.id} className="bg-slate-50/80 border border-slate-200/80 rounded-md p-3.5 space-y-1.5">
                      <div className="font-semibold text-slate-900">{g.title}</div>
                      <div className="text-blue-700 font-medium">目标指标：{g.targetMetric}</div>
                      <div className="flex items-center justify-between text-[13px] text-slate-500 pt-1 border-t border-slate-200/60 tabular-nums">
                        <span>牵头：{dept?.name || g.ownerDeptId}</span>
                        <span>关联 {linkedCount} 个项目</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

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
                  <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-slate-500 gap-2">
                    <span>负责人：{mgr?.name || d.managerId}</span>
                    <div className="flex items-center gap-2">
                      <span className="tabular-nums">{members.length} 人 · {d.capacityHoursPerWeek}h/周</span>
                      {canManageOrg && (
                        <>
                          <button
                            type="button"
                            onClick={() => openEditDeptForm(d)}
                            title="编辑部门"
                            className="p-1 text-slate-500 hover:text-blue-700"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void deleteDepartment(d.id)}
                            title="删除空部门"
                            className="p-1 text-slate-500 hover:text-red-600"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {canManageOrg && (
            <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-semibold text-slate-900">
                  组织部门维护（共 {departments.length} 个部门，变更实时写入 SQLite）
                </div>
                <button
                  type="button"
                  onClick={() => (deptFormOpen ? setDeptFormOpen(false) : openCreateDeptForm())}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{deptFormOpen ? '收起部门表单' : '新增部门'}</span>
                </button>
              </div>
              {deptFormOpen && (
                <div className="grid grid-cols-1 md:grid-cols-6 gap-2.5 pt-2 border-t border-slate-100 text-[13px]">
                  <input
                    value={deptName}
                    onChange={(e) => setDeptName(e.target.value)}
                    placeholder="部门名称 *"
                    className="md:col-span-2 px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  />
                  <input
                    value={deptCode}
                    onChange={(e) => setDeptCode(e.target.value.toUpperCase())}
                    placeholder="编码 (如 AI_LAB) *"
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white tabular-nums"
                  />
                  <select
                    value={deptManagerId}
                    onChange={(e) => setDeptManagerId(e.target.value)}
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">-- 部门负责人 --</option>
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>{u.name}</option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={10}
                    max={5000}
                    value={deptCapacity}
                    onChange={(e) => setDeptCapacity(Number(e.target.value) || 160)}
                    placeholder="周容量(h)"
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white tabular-nums"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSubmitDept()}
                    className="inline-flex items-center justify-center gap-1 px-3 py-1.5 font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{editingDeptId ? '保存修改' : '确认创建'}</span>
                  </button>
                  <input
                    value={deptDesc}
                    onChange={(e) => setDeptDesc(e.target.value)}
                    placeholder="部门职责描述（选填）"
                    className="md:col-span-6 px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  />
                </div>
              )}
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-1.5 tabular-nums">
                <Users className="w-4 h-4 text-blue-700" />
                <span>成员技能图谱与组织归属维护 ({users.length})</span>
              </h2>
              {canManageOrg && (
                <button
                  type="button"
                  onClick={() => {
                    if (!newUserDeptId && departments[0]?.id) setNewUserDeptId(departments[0].id);
                    setNewUserOpen((v) => !v);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>{newUserOpen ? '收起新增成员' : '新增组织成员'}</span>
                </button>
              )}
            </div>

            {newUserOpen && canManageOrg && (
              <div className="bg-blue-50/40 border border-blue-200 rounded-lg p-4 space-y-2.5 text-[13px]">
                <div className="font-semibold text-slate-900">新增企业成员并自动生成安全哈希凭据</div>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
                  <input
                    value={newUserName}
                    onChange={(e) => setNewUserName(e.target.value)}
                    placeholder="姓名 *"
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  />
                  <input
                    value={newUserEmail}
                    onChange={(e) => setNewUserEmail(e.target.value)}
                    placeholder="企业邮箱 (如 li.x@xinghai.cn) *"
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  />
                  <input
                    value={newUserTitle}
                    onChange={(e) => setNewUserTitle(e.target.value)}
                    placeholder="岗位头衔 *"
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  />
                  <select
                    value={newUserDeptId || departments[0]?.id || ''}
                    onChange={(e) => setNewUserDeptId(e.target.value)}
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  >
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                  <select
                    value={newUserRoleId}
                    onChange={(e) => setNewUserRoleId(e.target.value)}
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  >
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>{r.name} ({r.code})</option>
                    ))}
                  </select>
                  <input
                    value={newUserSkills}
                    onChange={(e) => setNewUserSkills(e.target.value)}
                    placeholder="技能标签（顿号/逗号分隔）"
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  />
                  <input
                    type="number"
                    min={1}
                    max={80}
                    value={newUserHours}
                    onChange={(e) => setNewUserHours(Number(e.target.value) || 36)}
                    placeholder="周可用工时(h)"
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white tabular-nums"
                  />
                  <input
                    type="password"
                    value={newUserPassword}
                    onChange={(e) => setNewUserPassword(e.target.value)}
                    placeholder="初始密码（留空采用默认≥8位）"
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={busyAction === 'user:create'}
                    onClick={() => void handleSubmitNewUser()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{busyAction === 'user:create' ? '创建中...' : '保存新成员'}</span>
                  </button>
                </div>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-[13px] text-left">
                <thead className="text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="py-2.5">成员 / 岗位</th>
                    <th className="py-2.5">所属部门 / 角色</th>
                    <th className="py-2.5">专业技能标签</th>
                    <th className="py-2.5 text-right">周容量 / 工时</th>
                    <th className="py-2.5 text-right">按期率</th>
                    <th className="py-2.5 text-right">当前负载</th>
                    <th className="py-2.5 text-right">组织与能力维护</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {users.map((u) => {
                    const dept = departments.find((d) => d.id === u.departmentId);
                    const role = roles.find((r) => r.id === u.roleId);
                    const wl = getUserWorkload(u, workItems);
                    const editable = canEditUserProfile(u);
                    return (
                      <tr
                        key={u.id}
                        onClick={() => navigate('workitems', { filterOwnerId: u.id })}
                        className={`hover:bg-slate-50 cursor-pointer ${!u.active ? 'opacity-60 bg-slate-50/70' : ''}`}
                      >
                        <td className="py-2.5">
                          <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                            <span>{u.name}</span>
                            {!u.active && (
                              <span className="text-[13px] font-medium text-red-700">
                                · 已停用
                              </span>
                            )}
                          </div>
                          <div className="text-[13px] text-slate-500">{u.title} · {u.email}</div>
                        </td>
                        <td className="py-2.5" onClick={(e) => e.stopPropagation()}>
                          {canManageOrg ? (
                            <div className="flex flex-col gap-1">
                              <select
                                aria-label={`调整 ${u.name} 所属部门`}
                                value={u.departmentId}
                                disabled={busyAction === `user:org:${u.id}`}
                                onChange={(e) => void updateUserOrg(u.id, { departmentId: e.target.value })}
                                className="text-[13px] text-slate-800 bg-white border border-slate-300 rounded px-2 py-1"
                              >
                                {departments.map((d) => (
                                  <option key={d.id} value={d.id}>{d.name}</option>
                                ))}
                              </select>
                              <select
                                aria-label={`修改 ${u.name} 的角色`}
                                value={u.roleId}
                                disabled={busyAction === `rbac:assign-user:${u.id}`}
                                onChange={(e) => void assignUserRole(u.id, e.target.value)}
                                className="text-[13px] text-blue-700 font-medium bg-white border border-slate-300 rounded px-2 py-1"
                              >
                                {roles.map((r) => (
                                  <option key={r.id} value={r.id}>
                                    {r.name} ({r.code})
                                  </option>
                                ))}
                              </select>
                            </div>
                          ) : (
                            <>
                              <div className="text-slate-800">{dept?.name}</div>
                              <div className="text-[13px] text-blue-700 font-medium">{role?.name}</div>
                            </>
                          )}
                        </td>
                        <td className="py-2.5 text-slate-600 max-w-sm">
                          {(u.skills || []).join(' · ') || '通用协同'}
                        </td>
                        <td className="py-2.5 text-right tabular-nums text-slate-700 whitespace-nowrap">
                          {u.weeklyCapacityPoints} 点 / {u.availableHoursPerWeek ?? 36}h
                        </td>
                        <td className="py-2.5 text-right tabular-nums text-emerald-700 font-medium">
                          {wl.onTimeRate}%
                        </td>
                        <td className="py-2.5 text-right tabular-nums">
                          <span className={wl.loadPercent >= 100 ? 'text-red-600 font-semibold' : 'text-slate-700'}>
                            {wl.loadPercent}%
                          </span>
                        </td>
                        <td className="py-2.5 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1.5">
                            {editable ? (
                              <button
                                type="button"
                                onClick={() => openEditProfileModal(u)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded transition-colors"
                              >
                                <Pencil className="w-3 h-3" /> 技能/工时
                              </button>
                            ) : (
                              <span className="text-[13px] text-slate-400">只读</span>
                            )}
                            {canManageOrg && u.id !== currentUserId && (
                              <>
                                <button
                                  type="button"
                                  disabled={busyAction === `user:org:${u.id}`}
                                  onClick={() => void updateUserOrg(u.id, { active: !u.active })}
                                  className={`px-2 py-1 text-[13px] font-medium rounded border transition-colors ${
                                    u.active
                                      ? 'text-amber-700 bg-amber-50 border-amber-200 hover:bg-amber-100'
                                      : 'text-emerald-700 bg-emerald-50 border-emerald-200 hover:bg-emerald-100'
                                  }`}
                                >
                                  {u.active ? '停用' : '启用'}
                                </button>
                                <button
                                  type="button"
                                  disabled={busyAction === `user:delete:${u.id}`}
                                  onClick={() => void deleteUser(u.id)}
                                  title="删除无关联业务的成员"
                                  className="p-1 text-slate-400 hover:text-red-600"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </div>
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
                        <span className="tabular-nums text-blue-700">{r.code}</span>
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
                          <div className="tabular-nums text-[13px] text-blue-700 font-normal">
                            {entry.roleCode} · {entry.dataScopeLabel}
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {Object.keys(rbacMatrix[0].resources).map((resourceKey) => (
                      <tr key={resourceKey} className="align-top hover:bg-slate-50/70">
                        <td className="py-2.5 px-3 tabular-nums font-semibold text-slate-800 whitespace-nowrap">
                          {resourceKey}
                        </td>
                        {rbacMatrix.map((entry) => {
                          const cell = entry.resources[resourceKey];
                          const hasActions = cell && cell.actions.length > 0;
                          return (
                            <td key={`${entry.roleCode}-${resourceKey}`} className="py-2.5 px-3">
                              {hasActions ? (
                                <div className="space-y-1">
                                  <div className="tabular-nums text-[13px] text-emerald-800 break-words">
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
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={busyAction === 'audit:verify-integrity'}
                      onClick={() => void verifyAuditIntegrity()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[13px] font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 disabled:opacity-50 rounded"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'audit:verify-integrity' ? 'animate-spin' : ''}`} />
                      <span>实时核验哈希链</span>
                    </button>
                    <button
                      type="button"
                      disabled={filteredEvents.length === 0}
                      onClick={() => {
                        const stamp = new Date().toISOString().slice(0, 10);
                        downloadCsvFile(
                          `haflow-audit-${stamp}.csv`,
                          ['ID', '时间', '分类', '操作人', '实体类型', '实体ID', '动作', '结果', '详情', '哈希摘要'],
                          filteredEvents.map((ev) => [
                            ev.id,
                            ev.timestamp,
                            ev.category || '任务编辑',
                            ev.actorName,
                            ev.entityType,
                            ev.entityId,
                            ev.action,
                            ev.result || '成功',
                            ev.detail,
                            ev.entryHash || '',
                          ]),
                          [
                            `HAFlow 不可变审计日志导出 · 分类：${auditCat} · 哈希链校验：${auditIntegrity.chainValid ? '通过' : '异常'} (${auditIntegrity.chainedCount}/${auditIntegrity.totalCount})`,
                          ]
                        );
                        showToast(`已导出 ${filteredEvents.length} 条合规审计日志 (CSV)`, 'success');
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>导出 CSV</span>
                    </button>
                    <button
                      type="button"
                      disabled={filteredEvents.length === 0}
                      onClick={() => {
                        const stamp = new Date().toISOString().slice(0, 10);
                        downloadJsonFile(`haflow-audit-${stamp}.json`, {
                          exportedAt: new Date().toISOString(),
                          categoryFilter: auditCat,
                          integrity: auditIntegrity,
                          total: filteredEvents.length,
                          events: filteredEvents,
                        });
                        showToast(`已导出 ${filteredEvents.length} 条合规审计日志 (JSON)`, 'success');
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>导出 JSON</span>
                    </button>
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
                        <td className="py-2.5 tabular-nums text-slate-600 whitespace-nowrap pr-3">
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
      <NativeDialog
        open={roleModalOpen}
        onClose={() => setRoleModalOpen(false)}
        variant="center"
        closedBy="closerequest"
        ariaLabel={editingRole ? `编辑角色权限：${editingRole.name}` : '新建自定义 RBAC 角色'}
        className="max-w-2xl"
      >
        <div className="bg-white border border-slate-200 rounded-lg w-full shadow-xl overflow-hidden max-h-[90dvh] flex flex-col">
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
                    className="w-full px-3 py-2 text-sm tabular-nums border border-slate-300 rounded-md disabled:bg-slate-100 focus:border-blue-700 focus:outline-none"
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
                        {(items ?? []).map((perm) => (
                          <label key={perm} className="flex items-center gap-2 text-slate-700 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={rolePerms.includes(perm)}
                              onChange={() => togglePermission(perm)}
                            />
                            <span className="tabular-nums">{perm}</span>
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
      </NativeDialog>
      {/* Edit User Skills & Capacity Modal */}
      <NativeDialog
        open={Boolean(editingProfileUser)}
        onClose={() => setEditingProfileUser(null)}
        variant="center"
        closedBy="closerequest"
        ariaLabel={editingProfileUser ? `维护成员能力画像：${editingProfileUser.name}` : '维护成员能力画像'}
        className="max-w-lg"
      >
        {editingProfileUser && (
          <div className="bg-white border border-slate-200 rounded-lg w-full shadow-xl overflow-hidden flex flex-col">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  维护成员能力画像：{editingProfileUser.name}
                </h2>
                <p className="text-[13px] text-slate-500 mt-0.5">
                  修改技能标签与周工时后将立即落盘 SQLite，并实时影响「智能选人」算法评分与负载计算
                </p>
              </div>
              <button
                type="button"
                aria-label="关闭成员能力弹窗"
                onClick={() => setEditingProfileUser(null)}
                className="text-slate-500 hover:text-slate-800 p-1 rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5 text-[13px]">
              <div>
                <label className="block font-medium text-slate-700 mb-1">岗位头衔 *</label>
                <input
                  value={profileTitle}
                  onChange={(e) => setProfileTitle(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  专业技能标签（用顿号「、」或逗号分隔）
                </label>
                <input
                  value={profileSkillsText}
                  onChange={(e) => setProfileSkillsText(e.target.value)}
                  placeholder="例如：ERP 集成、用友 API、SQL、网关限流"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">岗位职责关键词（顿号或逗号分隔）</label>
                <input
                  value={profileRespText}
                  onChange={(e) => setProfileRespText(e.target.value)}
                  placeholder="例如：系统集成架构、高并发故障排查"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">每周任务容量点数 (1~100)</label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={profileWeeklyPoints}
                    onChange={(e) => setProfileWeeklyPoints(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">每周可用工时 (1~80 小时)</label>
                  <input
                    type="number"
                    min={1}
                    max={80}
                    value={profileAvailableHours}
                    onChange={(e) => setProfileAvailableHours(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md tabular-nums"
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 px-5 py-3.5 border-t border-slate-200 bg-slate-50/60">
              <button
                type="button"
                onClick={() => setEditingProfileUser(null)}
                className="px-3.5 py-2 text-[13px] text-slate-600 border border-slate-200 bg-white hover:bg-slate-50 rounded-md"
              >
                取消
              </button>
              <button
                type="button"
                disabled={
                  !profileTitle.trim() ||
                  busyAction === `user:profile:${editingProfileUser.id}` ||
                  profileWeeklyPoints < 1 ||
                  profileWeeklyPoints > 100 ||
                  profileAvailableHours < 1 ||
                  profileAvailableHours > 80
                }
                onClick={() => void handleSaveUserProfile()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md transition-colors"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{busyAction === `user:profile:${editingProfileUser.id}` ? '保存中...' : '保存能力画像'}</span>
              </button>
            </div>
          </div>
        )}
      </NativeDialog>
    </div>
  );
}

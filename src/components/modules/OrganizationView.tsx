import {
  Building2,
  Download,
  Edit3,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { FormEvent, useMemo, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { Department, User } from '../../types/domain';
import { downloadCsvFile } from '../../utils/exportData';
import { NativeDialog } from '../shared/NativeDialog';
import {
  btnDanger,
  btnPrimary,
  btnSecondary,
  Card,
  EmptyBox,
  Field,
  inputCls,
  SectionHeader,
  selectCls,
  TabStrip,
} from '../shared/ui';
import { DirectorySyncAndSsoPanel } from './DirectorySyncAndSsoPanel';
import { getDataScopeLabel, OrgRolesMatrixPanel } from './OrgRolesMatrixPanel';

export type OrgTab = 'directory' | 'roles' | 'directory_sync' | 'audit';

export interface OrganizationViewProps {
  embedded?: boolean;
  controlledTab?: OrgTab;
  onTabChange?: (tab: OrgTab) => void;
}

export function OrganizationView({ embedded = false, controlledTab, onTabChange }: OrganizationViewProps = {}) {
  const {
    organization,
    departments,
    roles,
    users,
    events,
    currentUserId,
    auditIntegrity,
    permissions,
    busyAction,
    createDepartment,
    updateDepartment,
    deleteDepartment,
    createUser,
    updateUserOrg,
    updateUserProfile,
    deleteUser,
    verifyAuditIntegrity,
  } = useAppStore();

  const canManage = permissions.includes('org:manage');
  const [internalTab, setInternalTab] = useState<OrgTab>('directory');
  const tab = controlledTab ?? internalTab;
  const setTab = (next: OrgTab) => {
    setInternalTab(next);
    onTabChange?.(next);
  };

  // Unified Organization Tree + Member Directory state
  const [selectedDeptId, setSelectedDeptId] = useState<string>('all');
  const [memberSearch, setMemberSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

  // Department modal state (Create / Edit)
  const [deptModalOpen, setDeptModalOpen] = useState(false);
  const [editingDept, setEditingDept] = useState<Department | null>(null);
  const [deptForm, setDeptForm] = useState({
    name: '',
    code: '',
    managerId: '',
    capacityHoursPerWeek: 160,
    description: '',
  });

  // Member create modal state
  const [createMemberOpen, setCreateMemberOpen] = useState(false);
  const [newMemberForm, setNewMemberForm] = useState({
    name: '',
    email: '',
    title: '',
    departmentId: departments[0]?.id || '',
    roleId: roles.find((r) => r.code === 'MEMBER')?.id || roles[0]?.id || '',
  });

  // Member edit modal state
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [editUserForm, setEditUserForm] = useState({
    name: '',
    title: '',
    departmentId: '',
    roleId: '',
    active: true,
    skillsText: '',
    availableHoursPerWeek: 36,
  });

  // Audit filter state
  const [auditSearch, setAuditSearch] = useState('');
  const [auditResultFilter, setAuditResultFilter] = useState<'all' | '成功' | '失败' | '拒绝'>('all');

  const selectedDept = useMemo(
    () => (selectedDeptId === 'all' ? null : departments.find((d) => d.id === selectedDeptId) || null),
    [departments, selectedDeptId]
  );

  const filteredUsers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    return users.filter((u) => {
      if (selectedDept && u.departmentId !== selectedDept.id) return false;
      if (roleFilter !== 'all' && u.roleId !== roleFilter) return false;
      if (statusFilter === 'active' && !u.active) return false;
      if (statusFilter === 'inactive' && u.active) return false;
      if (q) {
        const deptName = departments.find((d) => d.id === u.departmentId)?.name || '';
        const match =
          u.name.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q) ||
          u.title.toLowerCase().includes(q) ||
          deptName.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [users, selectedDept, roleFilter, statusFilter, memberSearch, departments]);

  const activeUserCount = useMemo(() => users.filter((u) => u.active).length, [users]);

  const filteredEvents = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    return events.filter((ev) => {
      if (auditResultFilter !== 'all' && ev.result !== auditResultFilter) return false;
      if (q) {
        const hay = `${ev.actorName} ${ev.action} ${ev.category} ${ev.detail} ${ev.entityId}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [events, auditSearch, auditResultFilter]);

  const openCreateDept = () => {
    setEditingDept(null);
    setDeptForm({
      name: '',
      code: '',
      managerId: users[0]?.id || '',
      capacityHoursPerWeek: 160,
      description: '',
    });
    setDeptModalOpen(true);
  };

  const openEditDept = (dept: Department) => {
    setEditingDept(dept);
    setDeptForm({
      name: dept.name,
      code: dept.code,
      managerId: dept.managerId || '',
      capacityHoursPerWeek: dept.capacityHoursPerWeek || 160,
      description: dept.description || '',
    });
    setDeptModalOpen(true);
  };

  const handleSubmitDept = async (e: FormEvent) => {
    e.preventDefault();
    if (!deptForm.name.trim()) return;
    const code = deptForm.code.trim().toUpperCase() || `DEPT_${Date.now().toString().slice(-4)}`;
    if (editingDept) {
      const saved = await updateDepartment(editingDept.id, {
        name: deptForm.name.trim(),
        code,
        managerId: deptForm.managerId || undefined,
        capacityHoursPerWeek: Number(deptForm.capacityHoursPerWeek) || 160,
        description: deptForm.description.trim(),
      });
      if (saved) setDeptModalOpen(false);
    } else {
      const created = await createDepartment({
        name: deptForm.name.trim(),
        code,
        managerId: deptForm.managerId || undefined,
        capacityHoursPerWeek: Number(deptForm.capacityHoursPerWeek) || 160,
        description: deptForm.description.trim(),
      });
      if (created) {
        setSelectedDeptId(created.id);
        setDeptModalOpen(false);
      }
    }
  };

  const handleDeleteDept = async (dept: Department) => {
    const ok = await deleteDepartment(dept.id);
    if (ok && selectedDeptId === dept.id) {
      setSelectedDeptId('all');
    }
  };

  const openCreateMember = () => {
    setNewMemberForm({
      name: '',
      email: '',
      title: '',
      departmentId: selectedDept?.id || departments[0]?.id || '',
      roleId: roles.find((r) => r.code === 'MEMBER')?.id || roles[0]?.id || '',
    });
    setCreateMemberOpen(true);
  };

  const handleSubmitCreateMember = async (e: FormEvent) => {
    e.preventDefault();
    if (!newMemberForm.name.trim() || !newMemberForm.email.trim()) return;
    const created = await createUser({
      name: newMemberForm.name.trim(),
      email: newMemberForm.email.trim(),
      title: newMemberForm.title.trim() || '成员',
      departmentId: newMemberForm.departmentId || departments[0]?.id || '',
      roleId: newMemberForm.roleId || roles[0]?.id || '',
    });
    if (created) setCreateMemberOpen(false);
  };

  const openEditMember = (u: User) => {
    setEditingUser(u);
    setEditUserForm({
      name: u.name,
      title: u.title,
      departmentId: u.departmentId,
      roleId: u.roleId,
      active: u.active,
      skillsText: (u.skills || []).join(', '),
      availableHoursPerWeek: u.availableHoursPerWeek ?? 36,
    });
  };

  const handleSubmitEditMember = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    const updated = await updateUserOrg(editingUser.id, {
      name: editUserForm.name.trim(),
      title: editUserForm.title.trim(),
      departmentId: editUserForm.departmentId,
      roleId: editUserForm.roleId,
      active: editUserForm.active,
    });
    if (!updated) return;

    const nextSkills = editUserForm.skillsText
      .split(/[,，、\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const origSkills = (editingUser.skills || []).join(',');
    const nextHrs = Number(editUserForm.availableHoursPerWeek) || 36;
    if (
      nextSkills.join(',') !== origSkills ||
      nextHrs !== (editingUser.availableHoursPerWeek ?? 36)
    ) {
      await updateUserProfile(editingUser.id, {
        skills: nextSkills,
        availableHoursPerWeek: nextHrs,
      });
    }
    setEditingUser(null);
  };

  const selectedDeptMemberCount = selectedDept
    ? users.filter((u) => u.departmentId === selectedDept.id).length
    : users.length;
  const selectedDeptManager = selectedDept
    ? users.find((u) => u.id === selectedDept.managerId)
    : null;

  return (
    <div className="space-y-4">
      {!embedded && (
        <Card className="p-4 space-y-3">
          <SectionHeader
            title="组织架构与权限中心"
            subtitle={`${organization.name} · ${departments.length} 个部门 · ${users.length} 名成员 · ${roles.length} 套角色`}
            icon={<Building2 className="w-5 h-5 text-[#21569E] shrink-0" />}
          />
          <TabStrip
            active={tab}
            onChange={setTab}
            tabs={[
              { id: 'directory', label: '组织与成员', count: users.length },
              { id: 'roles', label: '角色与权限', count: roles.length },
              { id: 'directory_sync', label: '目录同步与 SSO' },
              { id: 'audit', label: '审计日志', count: events.length },
            ]}
          />
        </Card>
      )}

      {/* Tab 1: Unified Left Org Tree + Right Member Directory */}
      {tab === 'directory' && (
        <div className="grid grid-cols-1 lg:grid-cols-[276px_1fr] gap-4 items-start">
          {/* Left Pane: Organization & Department Tree */}
          <Card className="overflow-hidden">
            <div className="px-4 py-3 border-b border-[#DCE5F2] flex items-center justify-between gap-2">
              <div className="text-[13px] font-semibold text-[#0D306F] truncate">组织架构树</div>
              {canManage && (
                <button
                  type="button"
                  onClick={openCreateDept}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#21569E] hover:text-[#0D306F] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  新建部门
                </button>
              )}
            </div>

            <div className="p-2.5 space-y-1">
              {/* Root Company Node */}
              <button
                type="button"
                onClick={() => setSelectedDeptId('all')}
                className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                  selectedDeptId === 'all'
                    ? 'bg-[#EEF4FB] text-[#0D306F] font-semibold'
                    : 'text-[#0F2544] font-medium hover:bg-[#F4F7FB]'
                }`}
              >
                <span className="inline-flex items-center gap-2 min-w-0 truncate text-[13px]">
                  <Building2 className="w-4 h-4 text-[#21569E] shrink-0" />
                  <span className="truncate">{organization.name}</span>
                </span>
                <span className="text-xs text-[#697D9B] tabular-nums shrink-0">{users.length}</span>
              </button>

              {/* Child Department Nodes */}
              <div className="ml-3.5 pl-2.5 border-l border-[#DCE5F2] space-y-0.5 pt-0.5">
                {departments.map((dept) => {
                  const active = selectedDeptId === dept.id;
                  const deptUsers = users.filter((u) => u.departmentId === dept.id);
                  const mgr = users.find((u) => u.id === dept.managerId);
                  return (
                    <button
                      key={dept.id}
                      type="button"
                      onClick={() => setSelectedDeptId(dept.id)}
                      className={`w-full text-left px-2.5 py-2 rounded-lg transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#EEF4FB] text-[#0D306F]'
                          : 'text-[#0F2544] hover:bg-[#F4F7FB]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className={`text-[13px] truncate ${active ? 'font-semibold' : 'font-medium'}`}>
                          {dept.name}
                        </span>
                        <span className="text-xs text-[#697D9B] tabular-nums shrink-0">
                          {deptUsers.length}
                        </span>
                      </div>
                      <div className="text-xs text-[#697D9B] mt-0.5 truncate">
                        {mgr ? `负责人：${mgr.name}` : '未设负责人'} · {dept.code}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </Card>

          {/* Right Pane: Selected Department Header + Member Table */}
          <Card className="overflow-hidden">
            {/* Context Header */}
            <div className="px-5 py-4 border-b border-[#DCE5F2] flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Users className="w-4 h-4 text-[#21569E] shrink-0" />
                  <h3 className="text-[15px] font-semibold text-[#0D306F]">
                    {selectedDept ? selectedDept.name : `${organization.name} · 全部成员`}
                  </h3>
                  {selectedDept && (
                    <span className="text-xs font-mono text-[#697D9B]">{selectedDept.code}</span>
                  )}
                </div>
                <div className="text-xs text-[#697D9B] tabular-nums">
                  {selectedDept ? (
                    <>
                      <span>负责人：{selectedDeptManager?.name || '未指定'}</span>
                      <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                      <span>部门成员 {selectedDeptMemberCount} 人</span>
                      <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                      <span>周容量 {selectedDept.capacityHoursPerWeek}h</span>
                      {selectedDept.description && (
                        <>
                          <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                          <span>{selectedDept.description}</span>
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      <span>共 {departments.length} 个部门</span>
                      <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                      <span>在职 {activeUserCount} 人</span>
                      {users.length - activeUserCount > 0 && (
                        <>
                          <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                          <span>停用 {users.length - activeUserCount} 人</span>
                        </>
                      )}
                    </>
                  )}
                </div>
              </div>

              {canManage && (
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {selectedDept && (
                    <>
                      <button
                        type="button"
                        onClick={() => openEditDept(selectedDept)}
                        className={btnSecondary}
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        编辑部门
                      </button>
                      {selectedDeptMemberCount === 0 && (
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => void handleDeleteDept(selectedDept)}
                          className={btnDanger}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          删除空部门
                        </button>
                      )}
                    </>
                  )}
                  <button type="button" onClick={openCreateMember} className={btnPrimary}>
                    <UserPlus className="w-4 h-4" />
                    添加成员
                  </button>
                </div>
              )}
            </div>

            {/* Filter Toolbar */}
            <div className="px-5 py-3 bg-[#F7FAFE] border-b border-[#DCE5F2] flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[220px]">
                <div className="relative flex-1 min-w-[180px] max-w-xs">
                  <Search className="w-3.5 h-3.5 text-[#697D9B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={memberSearch}
                    onChange={(e) => setMemberSearch(e.target.value)}
                    placeholder="搜索姓名、邮箱或岗位..."
                    className={`${inputCls} pl-8 py-1.5`}
                  />
                </div>
                <select
                  aria-label="按角色筛选成员"
                  value={roleFilter}
                  onChange={(e) => setRoleFilter(e.target.value)}
                  className={`${selectCls} py-1.5`}
                >
                  <option value="all">全部角色</option>
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))}
                </select>
              </div>

              <div className="inline-flex items-center gap-0.5 bg-[#E8EFF8] border border-[#D4E1F2] p-0.5 rounded-lg text-xs">
                {(
                  [
                    { id: 'all' as const, label: '全部' },
                    { id: 'active' as const, label: '在职' },
                    { id: 'inactive' as const, label: '已停用' },
                  ] as const
                ).map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setStatusFilter(st.id)}
                    className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      statusFilter === st.id
                        ? 'bg-white text-[#0D306F] font-semibold shadow-2xs'
                        : 'text-[#465B78] hover:text-[#0F2544]'
                    }`}
                  >
                    {st.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Member Data Table */}
            {filteredUsers.length === 0 ? (
              <div className="p-6">
                <EmptyBox
                  title={selectedDept ? `「${selectedDept.name}」暂无符合条件的成员` : '未找到匹配的组织成员'}
                  desc="可调整筛选条件，或点击右上角「添加成员」录入新员工。"
                  action={
                    canManage ? (
                      <button type="button" onClick={openCreateMember} className={btnPrimary}>
                        <UserPlus className="w-4 h-4" />
                        添加成员
                      </button>
                    ) : undefined
                  }
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[13px]">
                  <thead className="bg-[#F7FAFE] border-b border-[#DCE5F2] text-xs text-[#697D9B]">
                    <tr>
                      <th className="px-5 py-2.5 font-medium">成员</th>
                      <th className="px-4 py-2.5 font-medium">部门与岗位</th>
                      <th className="px-4 py-2.5 font-medium">系统角色与数据域</th>
                      <th className="px-4 py-2.5 font-medium">状态</th>
                      {canManage && <th className="px-5 py-2.5 font-medium text-right">操作</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF4FB]">
                    {filteredUsers.map((u) => {
                      const dept = departments.find((d) => d.id === u.departmentId);
                      const role = roles.find((r) => r.id === u.roleId);
                      const isDeptManager = dept?.managerId === u.id;
                      const isSelf = u.id === currentUserId;

                      return (
                        <tr key={u.id} className="hover:bg-[#F7FAFE] transition-colors">
                          <td className="px-5 py-3">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold text-white shrink-0"
                                style={{ backgroundColor: u.avatarColor || '#21569E' }}
                              >
                                {u.initials || u.name.slice(0, 1)}
                              </span>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-semibold text-[#0F2544] truncate">{u.name}</span>
                                  {isDeptManager && (
                                    <span className="text-xs text-[#21569E] font-medium whitespace-nowrap">
                                      · 部门负责人
                                    </span>
                                  )}
                                  {isSelf && (
                                    <span className="text-xs text-[#697D9B] whitespace-nowrap">（当前账号）</span>
                                  )}
                                </div>
                                <div className="text-xs text-[#697D9B] font-mono truncate">{u.email}</div>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="text-[#0F2544] font-medium">{dept?.name || '未分配部门'}</div>
                            <div className="text-xs text-[#697D9B]">{u.title}</div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="text-[#0D306F] font-medium">{role?.name || '未分配角色'}</div>
                            <div className="text-xs text-[#697D9B]">{getDataScopeLabel(role?.dataScope)}</div>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span className={`text-xs font-medium ${u.active ? 'text-[#0D9478]' : 'text-[#697D9B]'}`}>
                              {u.active ? '在职' : '已停用'}
                            </span>
                          </td>
                          {canManage && (
                            <td className="px-5 py-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openEditMember(u)}
                                  className={btnSecondary}
                                >
                                  编辑
                                </button>
                                {!isSelf && (
                                  <button
                                    type="button"
                                    disabled={busyAction !== null}
                                    onClick={() => void deleteUser(u.id)}
                                    className={btnDanger}
                                    aria-label={`删除成员 ${u.name}`}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* Tab 2: Roles & Interactive Chinese Permission Matrix */}
      {tab === 'roles' && <OrgRolesMatrixPanel />}

      {/* Tab 3: Directory Sync & SSO */}
      {tab === 'directory_sync' && <DirectorySyncAndSsoPanel />}

      {/* Tab 4: Append-Only Audit Logs */}
      {tab === 'audit' && (
        <Card className="p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
              <div className="relative flex-1 min-w-[180px] max-w-xs">
                <Search className="w-3.5 h-3.5 text-[#697D9B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                  placeholder="搜索操作人、动作或详情..."
                  className={`${inputCls} pl-8 py-1.5`}
                />
              </div>
              <select
                aria-label="按执行结果筛选审计日志"
                value={auditResultFilter}
                onChange={(e) => setAuditResultFilter(e.target.value as 'all' | '成功' | '失败' | '拒绝')}
                className={`${selectCls} py-1.5`}
              >
                <option value="all">全部结果</option>
                <option value="成功">成功</option>
                <option value="失败">失败</option>
                <option value="拒绝">拒绝</option>
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-[#697D9B] tabular-nums">
                哈希链：{auditIntegrity ? (auditIntegrity.chainValid ? `完整 (${auditIntegrity.totalCount} 条)` : `异常 ${auditIntegrity.brokenIds.length} 条`) : '待校验'}
              </span>
              <button type="button" onClick={() => void verifyAuditIntegrity()} className={btnSecondary}>
                <ShieldCheck className="w-3.5 h-3.5 text-[#21569E]" />
                校验哈希链
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadCsvFile(
                    'haflow-audit-logs.csv',
                    ['时间', '操作者', '类别', '动作', '结果', '详情'],
                    filteredEvents.map((e) => [e.timestamp, e.actorName, e.category, e.action, e.result, e.detail])
                  )
                }
                className={btnSecondary}
              >
                <Download className="w-3.5 h-3.5" />
                导出 CSV
              </button>
            </div>
          </div>

          {filteredEvents.length === 0 ? (
            <EmptyBox title="暂无匹配的审计日志" />
          ) : (
            <div className="divide-y divide-[#EEF4FB] text-[13px] max-h-[60vh] overflow-y-auto">
              {filteredEvents.slice(0, 80).map((ev) => (
                <div key={ev.id} className="py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-semibold text-[#0F2544]">{ev.actorName}</span>
                      <span aria-hidden="true" className="text-[#B8D0EC]">·</span>
                      <span className="text-[#0D306F] font-medium">{ev.action}</span>
                      <span aria-hidden="true" className="text-[#B8D0EC]">·</span>
                      <span
                        className={`text-xs font-medium ${
                          ev.result === '成功'
                            ? 'text-[#0D9478]'
                            : ev.result === '拒绝'
                              ? 'text-amber-700'
                              : 'text-red-700'
                        }`}
                      >
                        {ev.result}
                      </span>
                      <span aria-hidden="true" className="text-[#B8D0EC]">·</span>
                      <span className="text-xs text-[#697D9B]">{ev.category}</span>
                    </div>
                    <span className="text-xs text-[#697D9B] tabular-nums">{ev.timestamp}</span>
                  </div>
                  <div className="text-xs text-[#465B78] mt-1 leading-relaxed">{ev.detail}</div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* Modal: Create / Edit Department */}
      <NativeDialog
        open={deptModalOpen}
        onClose={() => setDeptModalOpen(false)}
        title={editingDept ? `编辑部门 · ${editingDept.name}` : '新建组织部门'}
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={(e) => void handleSubmitDept(e)} className="space-y-3.5">
          <p className="text-xs text-[#697D9B]">配置部门名称、编码、负责人与团队周工时容量。</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="部门名称 *">
              <input
                required
                value={deptForm.name}
                onChange={(e) => setDeptForm({ ...deptForm, name: e.target.value })}
                placeholder="如：华东交付中心"
                className={inputCls}
              />
            </Field>
            <Field label="部门编码" hint="2~24 位大写字母、数字或连字符">
              <input
                value={deptForm.code}
                onChange={(e) => setDeptForm({ ...deptForm, code: e.target.value.toUpperCase() })}
                placeholder="如：DELIVERY-EAST"
                className={`${inputCls} font-mono`}
              />
            </Field>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="部门负责人">
              <select
                value={deptForm.managerId}
                onChange={(e) => setDeptForm({ ...deptForm, managerId: e.target.value })}
                className={`${selectCls} w-full`}
              >
                <option value="">暂不指定</option>
                {users.filter((u) => u.active).map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}（{u.title}）
                  </option>
                ))}
              </select>
            </Field>
            <Field label="部门周容量工时（小时）">
              <input
                type="number"
                min={10}
                max={5000}
                value={deptForm.capacityHoursPerWeek}
                onChange={(e) => setDeptForm({ ...deptForm, capacityHoursPerWeek: Number(e.target.value) || 160 })}
                className={inputCls}
              />
            </Field>
          </div>
          <Field label="部门职责说明">
            <input
              value={deptForm.description}
              onChange={(e) => setDeptForm({ ...deptForm, description: e.target.value })}
              placeholder="简述该部门的核心职责与协作范围"
              className={inputCls}
            />
          </Field>
          <div className="flex justify-end gap-2 pt-2 border-t border-[#DCE5F2]">
            <button type="button" onClick={() => setDeptModalOpen(false)} className={btnSecondary}>取消</button>
            <button type="submit" disabled={busyAction !== null} className={btnPrimary}>
              {editingDept ? '保存部门配置' : '创建部门'}
            </button>
          </div>
        </form>
      </NativeDialog>

      {/* Modal: Add Member */}
      <NativeDialog
        open={createMemberOpen}
        onClose={() => setCreateMemberOpen(false)}
        title="添加组织成员"
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={(e) => void handleSubmitCreateMember(e)} className="space-y-3.5">
          <p className="text-xs text-[#697D9B]">新成员创建后将自动纳入所选部门并继承所选角色的功能与数据权限。</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="姓名 *">
              <input
                required
                value={newMemberForm.name}
                onChange={(e) => setNewMemberForm({ ...newMemberForm, name: e.target.value })}
                placeholder="输入员工姓名"
                className={inputCls}
              />
            </Field>
            <Field label="企业邮箱 *">
              <input
                required
                type="email"
                value={newMemberForm.email}
                onChange={(e) => setNewMemberForm({ ...newMemberForm, email: e.target.value })}
                placeholder="name@company.com"
                className={`${inputCls} font-mono`}
              />
            </Field>
          </div>
          <Field label="岗位头衔 *">
            <input
              required
              value={newMemberForm.title}
              onChange={(e) => setNewMemberForm({ ...newMemberForm, title: e.target.value })}
              placeholder="如：高级产品经理 / 财务合规专员"
              className={inputCls}
            />
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="所属部门">
              <select
                value={newMemberForm.departmentId}
                onChange={(e) => setNewMemberForm({ ...newMemberForm, departmentId: e.target.value })}
                className={`${selectCls} w-full`}
              >
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </Field>
            <Field label="系统角色">
              <select
                value={newMemberForm.roleId}
                onChange={(e) => setNewMemberForm({ ...newMemberForm, roleId: e.target.value })}
                className={`${selectCls} w-full`}
              >
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </select>
            </Field>
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-[#DCE5F2]">
            <button type="button" onClick={() => setCreateMemberOpen(false)} className={btnSecondary}>取消</button>
            <button type="submit" disabled={busyAction !== null} className={btnPrimary}>确认添加</button>
          </div>
        </form>
      </NativeDialog>

      {/* Modal: Edit Member (Department transfer, Role, Active status, Skills & Capacity) */}
      <NativeDialog
        open={Boolean(editingUser)}
        onClose={() => setEditingUser(null)}
        title={editingUser ? `编辑成员 · ${editingUser.name}` : '编辑成员'}
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={(e) => void handleSubmitEditMember(e)} className="space-y-3.5">
          {editingUser && <p className="text-xs text-[#697D9B] font-mono">账号邮箱：{editingUser.email}</p>}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="姓名 *">
              <input
                required
                value={editUserForm.name}
                onChange={(e) => setEditUserForm({ ...editUserForm, name: e.target.value })}
                className={inputCls}
              />
            </Field>
            <Field label="岗位头衔 *">
              <input
                required
                value={editUserForm.title}
                onChange={(e) => setEditUserForm({ ...editUserForm, title: e.target.value })}
                className={inputCls}
              />
            </Field>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="所属部门（可调岗）">
              <select
                value={editUserForm.departmentId}
                onChange={(e) => setEditUserForm({ ...editUserForm, departmentId: e.target.value })}
                className={`${selectCls} w-full`}
              >
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </Field>
            <Field label="系统角色">
              <select
                value={editUserForm.roleId}
                onChange={(e) => setEditUserForm({ ...editUserForm, roleId: e.target.value })}
                className={`${selectCls} w-full`}
              >
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </select>
            </Field>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="专业技能标签" hint="逗号分隔，用于智能责任人推荐">
              <input
                value={editUserForm.skillsText}
                onChange={(e) => setEditUserForm({ ...editUserForm, skillsText: e.target.value })}
                placeholder="如：合同法务, ERP 财务, 供应链"
                className={inputCls}
              />
            </Field>
            <Field label="每周可用工时（小时）">
              <input
                type="number"
                min={1}
                max={80}
                value={editUserForm.availableHoursPerWeek}
                onChange={(e) =>
                  setEditUserForm({ ...editUserForm, availableHoursPerWeek: Number(e.target.value) || 36 })
                }
                className={inputCls}
              />
            </Field>
          </div>
          <label className="inline-flex items-center gap-2 text-[13px] text-[#0F2544] pt-1 cursor-pointer">
            <input
              type="checkbox"
              checked={editUserForm.active}
              disabled={editingUser?.id === currentUserId}
              onChange={(e) => setEditUserForm({ ...editUserForm, active: e.target.checked })}
              className="rounded border-[#B8D0EC]"
            />
            <span>账号处于启用状态（取消勾选将停用账号并立即撤销其登录会话）</span>
          </label>
          <div className="flex justify-end gap-2 pt-2 border-t border-[#DCE5F2]">
            <button type="button" onClick={() => setEditingUser(null)} className={btnSecondary}>取消</button>
            <button type="submit" disabled={busyAction !== null} className={btnPrimary}>保存修改</button>
          </div>
        </form>
      </NativeDialog>
    </div>
  );
}

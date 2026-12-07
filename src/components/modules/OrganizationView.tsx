import {
  AlertTriangle,
  Building2,
  ChevronDown,
  ChevronRight,
  Download,
  Edit3,
  FolderPlus,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { FormEvent, ReactNode, useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import { Department, DerivedAccessSummary, EmploymentType, User } from '../../types/domain';
import { buildExportWatermarkPreamble, downloadCsvFile } from '../../utils/exportData';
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
  SectionHeader,
  selectCls,
  TabStrip,
} from '../shared/ui';
import { DirectorySyncAndSsoPanel } from './DirectorySyncAndSsoPanel';
import { OrgAccessGovernancePanel } from './OrgAccessGovernancePanel';
import { getDataScopeLabel, getUserRoleIds, OrgRolesMatrixPanel } from './OrgRolesMatrixPanel';

export type OrgTab = 'directory' | 'roles' | 'governance' | 'directory_sync' | 'audit';

export interface OrganizationViewProps {
  embedded?: boolean;
  controlledTab?: OrgTab;
  onTabChange?: (tab: OrgTab) => void;
}

interface DeptTreeNode {
  dept: Department;
  children: DeptTreeNode[];
  depth: number;
}

function buildDeptTree(departments: Department[]): {
  roots: DeptTreeNode[];
  childrenMap: Map<string, Department[]>;
  descendantMap: Map<string, Set<string>>;
} {
  const idSet = new Set(departments.map((d) => d.id));
  const childrenMap = new Map<string, Department[]>();
  for (const d of departments) {
    const parentKey =
      d.parentDepartmentId && d.parentDepartmentId !== d.id && idSet.has(d.parentDepartmentId)
        ? d.parentDepartmentId
        : '__root__';
    const arr = childrenMap.get(parentKey) || [];
    arr.push(d);
    childrenMap.set(parentKey, arr);
  }

  const visited = new Set<string>();
  const makeNode = (dept: Department, depth: number): DeptTreeNode => {
    visited.add(dept.id);
    const kids = (childrenMap.get(dept.id) || [])
      .filter((c) => !visited.has(c.id))
      .map((c) => makeNode(c, depth + 1));
    return { dept, children: kids, depth };
  };

  const roots = (childrenMap.get('__root__') || []).map((d) => makeNode(d, 0));
  for (const d of departments) {
    if (!visited.has(d.id)) {
      roots.push(makeNode(d, 0));
    }
  }

  const descendantMap = new Map<string, Set<string>>();
  const collectSubtree = (node: DeptTreeNode): Set<string> => {
    const set = new Set<string>([node.dept.id]);
    for (const child of node.children) {
      for (const cid of collectSubtree(child)) {
        set.add(cid);
      }
    }
    descendantMap.set(node.dept.id, set);
    return set;
  };
  for (const r of roots) collectSubtree(r);

  return { roots, childrenMap, descendantMap };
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
    assignUserRoles,
    updateUserProfile,
    deleteUser,
    verifyAuditIntegrity,
  } = useAppStore(
    useShallow((s) => ({
      organization: s.organization,
      departments: s.departments,
      roles: s.roles,
      users: s.users,
      events: s.events,
      currentUserId: s.currentUserId,
      auditIntegrity: s.auditIntegrity,
      permissions: s.permissions,
      busyAction: s.busyAction,
      createDepartment: s.createDepartment,
      updateDepartment: s.updateDepartment,
      deleteDepartment: s.deleteDepartment,
      createUser: s.createUser,
      updateUserOrg: s.updateUserOrg,
      assignUserRoles: s.assignUserRoles,
      updateUserProfile: s.updateUserProfile,
      deleteUser: s.deleteUser,
      verifyAuditIntegrity: s.verifyAuditIntegrity,
    }))
  );

  const canManageOrg = permissions.includes('org:manage');
  const canManageRoles = permissions.includes('role:manage');
  const canExportData = permissions.includes('data:export');
  const [internalTab, setInternalTab] = useState<OrgTab>('directory');
  const tab = controlledTab ?? internalTab;
  const setTab = (next: OrgTab) => {
    setInternalTab(next);
    onTabChange?.(next);
  };

  // Unified Organization Tree + Member Directory state
  const [selectedDeptId, setSelectedDeptId] = useState<string>('all');
  const [includeSubDepts, setIncludeSubDepts] = useState<boolean>(true);
  const [collapsedDeptIds, setCollapsedDeptIds] = useState<Record<string, boolean>>({});
  const [memberSearch, setMemberSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [employmentFilter, setEmploymentFilter] = useState<'all' | EmploymentType>('all');

  // Department modal state (Create / Edit)
  const [deptModalOpen, setDeptModalOpen] = useState(false);
  const [editingDept, setEditingDept] = useState<Department | null>(null);
  const [deptForm, setDeptForm] = useState({
    name: '',
    code: '',
    parentDepartmentId: '',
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
    secondaryDepartmentIds: [] as string[],
    directManagerId: '',
    employmentType: 'internal' as EmploymentType,
    roleIds: [roles.find((r) => r.code === 'MEMBER')?.id || roles[0]?.id || ''].filter(Boolean),
  });

  // Member edit modal state
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [editUserForm, setEditUserForm] = useState({
    name: '',
    title: '',
    departmentId: '',
    secondaryDepartmentIds: [] as string[],
    directManagerId: '',
    employmentType: 'internal' as EmploymentType,
    roleIds: [] as string[],
    roleGrantMeta: {} as Record<string, { scopeDepartmentIds: string[]; expiresAt: string }>,
    active: true,
    cleanupDerivedAccess: false,
    skillsText: '',
    availableHoursPerWeek: 36,
  });
  const [jmlDerivedAccess, setJmlDerivedAccess] = useState<DerivedAccessSummary | null>(null);
  const [jmlLoading, setJmlLoading] = useState(false);

  // Audit filter state
  const [auditSearch, setAuditSearch] = useState('');
  const [auditResultFilter, setAuditResultFilter] = useState<'all' | '成功' | '失败' | '拒绝'>('all');

  const { roots: deptTreeRoots, childrenMap, descendantMap } = useMemo(
    () => buildDeptTree(departments),
    [departments]
  );

  const selectedDept = useMemo(
    () => (selectedDeptId === 'all' ? null : departments.find((d) => d.id === selectedDeptId) || null),
    [departments, selectedDeptId]
  );

  const selectedDeptChildCount = selectedDept ? (childrenMap.get(selectedDept.id) || []).length : 0;
  const selectedDeptSubtreeIds = useMemo(() => {
    if (!selectedDept) return null;
    if (!includeSubDepts) return new Set<string>([selectedDept.id]);
    return descendantMap.get(selectedDept.id) || new Set<string>([selectedDept.id]);
  }, [selectedDept, includeSubDepts, descendantMap]);

  const filteredUsers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    return users.filter((u) => {
      if (selectedDeptSubtreeIds) {
        const inPrimary = selectedDeptSubtreeIds.has(u.departmentId);
        const inSecondary = (u.secondaryDepartmentIds || []).some((did) => selectedDeptSubtreeIds.has(did));
        if (!inPrimary && !inSecondary) return false;
      }
      if (roleFilter !== 'all' && !getUserRoleIds(u).includes(roleFilter)) return false;
      if (statusFilter === 'active' && !u.active) return false;
      if (statusFilter === 'inactive' && u.active) return false;
      const empType: EmploymentType = u.employmentType === 'external' ? 'external' : 'internal';
      if (employmentFilter !== 'all' && empType !== employmentFilter) return false;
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
  }, [users, selectedDeptSubtreeIds, roleFilter, statusFilter, employmentFilter, memberSearch, departments]);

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

  const parentDeptOptions = useMemo(() => {
    const excluded = editingDept ? descendantMap.get(editingDept.id) || new Set([editingDept.id]) : new Set<string>();
    const flat: Array<{ dept: Department; depth: number }> = [];
    const walk = (nodes: DeptTreeNode[]) => {
      for (const n of nodes) {
        if (!excluded.has(n.dept.id)) {
          flat.push({ dept: n.dept, depth: n.depth });
          walk(n.children);
        }
      }
    };
    walk(deptTreeRoots);
    return flat;
  }, [editingDept, descendantMap, deptTreeRoots]);

  const openCreateDept = (presetParentId = '') => {
    setEditingDept(null);
    setDeptForm({
      name: '',
      code: '',
      parentDepartmentId: presetParentId,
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
      parentDepartmentId: dept.parentDepartmentId || '',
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
    const parentDepartmentId = deptForm.parentDepartmentId || null;
    if (editingDept) {
      const saved = await updateDepartment(editingDept.id, {
        name: deptForm.name.trim(),
        code,
        parentDepartmentId,
        managerId: deptForm.managerId || undefined,
        capacityHoursPerWeek: Number(deptForm.capacityHoursPerWeek) || 160,
        description: deptForm.description.trim(),
      });
      if (saved) setDeptModalOpen(false);
    } else {
      const created = await createDepartment({
        name: deptForm.name.trim(),
        code,
        parentDepartmentId,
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
    const defaultRoleId = roles.find((r) => r.code === 'MEMBER')?.id || roles[0]?.id || '';
    setNewMemberForm({
      name: '',
      email: '',
      title: '',
      departmentId: selectedDept?.id || departments[0]?.id || '',
      secondaryDepartmentIds: [],
      directManagerId: '',
      employmentType: 'internal',
      roleIds: defaultRoleId ? [defaultRoleId] : [],
    });
    setCreateMemberOpen(true);
  };

  const toggleNewMemberRole = (roleId: string) => {
    setNewMemberForm((prev) => {
      const exists = prev.roleIds.includes(roleId);
      if (exists && prev.roleIds.length <= 1) return prev;
      return {
        ...prev,
        roleIds: exists ? prev.roleIds.filter((id) => id !== roleId) : [...prev.roleIds, roleId],
      };
    });
  };

  const toggleNewMemberSecondaryDept = (deptId: string) => {
    setNewMemberForm((prev) => ({
      ...prev,
      secondaryDepartmentIds: prev.secondaryDepartmentIds.includes(deptId)
        ? prev.secondaryDepartmentIds.filter((id) => id !== deptId)
        : [...prev.secondaryDepartmentIds, deptId],
    }));
  };

  const handleSubmitCreateMember = async (e: FormEvent) => {
    e.preventDefault();
    if (!newMemberForm.name.trim() || !newMemberForm.email.trim() || newMemberForm.roleIds.length === 0) return;
    const primaryDeptId = newMemberForm.departmentId || departments[0]?.id || '';
    const created = await createUser({
      name: newMemberForm.name.trim(),
      email: newMemberForm.email.trim(),
      title: newMemberForm.title.trim() || '成员',
      departmentId: primaryDeptId,
      secondaryDepartmentIds: newMemberForm.secondaryDepartmentIds.filter((id) => id !== primaryDeptId),
      directManagerId: newMemberForm.directManagerId || null,
      employmentType: newMemberForm.employmentType,
      roleId: newMemberForm.roleIds[0],
      roleIds: newMemberForm.roleIds,
    });
    if (created) setCreateMemberOpen(false);
  };

  const openEditMember = (u: User) => {
    setEditingUser(u);
    setJmlDerivedAccess(null);
    const meta: Record<string, { scopeDepartmentIds: string[]; expiresAt: string }> = {};
    for (const g of u.roleGrants || []) {
      meta[g.roleId] = {
        scopeDepartmentIds: g.scopeDepartmentIds || [],
        expiresAt: g.expiresAt ? g.expiresAt.slice(0, 10) : '',
      };
    }
    setEditUserForm({
      name: u.name,
      title: u.title,
      departmentId: u.departmentId,
      secondaryDepartmentIds: u.secondaryDepartmentIds || [],
      directManagerId: u.directManagerId || '',
      employmentType: u.employmentType === 'external' ? 'external' : 'internal',
      roleIds: getUserRoleIds(u),
      roleGrantMeta: meta,
      active: u.active,
      cleanupDerivedAccess: false,
      skillsText: (u.skills || []).join(', '),
      availableHoursPerWeek: u.availableHoursPerWeek ?? 36,
    });
  };

  const jmlTriggered = Boolean(
    editingUser &&
      canManageOrg &&
      (editUserForm.departmentId !== editingUser.departmentId || !editUserForm.active)
  );

  useEffect(() => {
    if (!editingUser || !jmlTriggered) {
      setJmlDerivedAccess(null);
      return;
    }
    let cancelled = false;
    setJmlLoading(true);
    apiRequest<{ derivedAccess: DerivedAccessSummary }>(`/users/${encodeURIComponent(editingUser.id)}/derived-access`)
      .then((res) => {
        if (!cancelled) setJmlDerivedAccess(res.derivedAccess);
      })
      .catch(() => {
        if (!cancelled) setJmlDerivedAccess(null);
      })
      .finally(() => {
        if (!cancelled) setJmlLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [editingUser, jmlTriggered]);

  const toggleEditMemberRole = (roleId: string) => {
    if (!canManageRoles) return;
    setEditUserForm((prev) => {
      const exists = prev.roleIds.includes(roleId);
      if (exists && prev.roleIds.length <= 1) return prev;
      return {
        ...prev,
        roleIds: exists ? prev.roleIds.filter((id) => id !== roleId) : [...prev.roleIds, roleId],
      };
    });
  };

  const toggleEditRoleScopeDept = (roleId: string, deptId: string) => {
    setEditUserForm((prev) => {
      const cur = prev.roleGrantMeta[roleId] || { scopeDepartmentIds: [], expiresAt: '' };
      const nextDepts = cur.scopeDepartmentIds.includes(deptId)
        ? cur.scopeDepartmentIds.filter((d) => d !== deptId)
        : [...cur.scopeDepartmentIds, deptId];
      return {
        ...prev,
        roleGrantMeta: {
          ...prev.roleGrantMeta,
          [roleId]: { ...cur, scopeDepartmentIds: nextDepts },
        },
      };
    });
  };

  const setEditRoleExpiresAt = (roleId: string, dateVal: string) => {
    setEditUserForm((prev) => {
      const cur = prev.roleGrantMeta[roleId] || { scopeDepartmentIds: [], expiresAt: '' };
      return {
        ...prev,
        roleGrantMeta: {
          ...prev.roleGrantMeta,
          [roleId]: { ...cur, expiresAt: dateVal },
        },
      };
    });
  };

  const toggleEditSecondaryDept = (deptId: string) => {
    setEditUserForm((prev) => ({
      ...prev,
      secondaryDepartmentIds: prev.secondaryDepartmentIds.includes(deptId)
        ? prev.secondaryDepartmentIds.filter((id) => id !== deptId)
        : [...prev.secondaryDepartmentIds, deptId],
    }));
  };

  const handleSubmitEditMember = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingUser || editUserForm.roleIds.length === 0) return;

    const nextRoleGrants = editUserForm.roleIds.map((rid) => {
      const meta = editUserForm.roleGrantMeta[rid];
      return {
        roleId: rid,
        expiresAt: meta?.expiresAt ? new Date(`${meta.expiresAt}T23:59:59.000Z`).toISOString() : null,
        scopeDepartmentIds: meta?.scopeDepartmentIds && meta.scopeDepartmentIds.length > 0 ? meta.scopeDepartmentIds : undefined,
      };
    });

    const origGrantsKey = JSON.stringify(
      (editingUser.roleGrants && editingUser.roleGrants.length > 0
        ? editingUser.roleGrants
        : getUserRoleIds(editingUser).map((roleId) => ({ roleId, expiresAt: null, scopeDepartmentIds: undefined }))
      ).map((g) => ({
        roleId: g.roleId,
        expiresAt: g.expiresAt ? g.expiresAt.slice(0, 10) : null,
        scopeDepartmentIds: (g.scopeDepartmentIds || []).slice().sort(),
      }))
    );
    const nextGrantsKey = JSON.stringify(
      nextRoleGrants.map((g) => ({
        roleId: g.roleId,
        expiresAt: g.expiresAt ? g.expiresAt.slice(0, 10) : null,
        scopeDepartmentIds: (g.scopeDepartmentIds || []).slice().sort(),
      }))
    );
    const rolesChanged = origGrantsKey !== nextGrantsKey;

    // 三员分立: security officer with role:manage only updates roles via dedicated endpoint
    if (!canManageOrg && canManageRoles) {
      if (rolesChanged) {
        const ok = await assignUserRoles(editingUser.id, editUserForm.roleIds, nextRoleGrants);
        if (!ok) return;
      }
      setEditingUser(null);
      return;
    }

    const updated = await updateUserOrg(editingUser.id, {
      name: editUserForm.name.trim(),
      title: editUserForm.title.trim(),
      departmentId: editUserForm.departmentId,
      secondaryDepartmentIds: editUserForm.secondaryDepartmentIds.filter((id) => id !== editUserForm.departmentId),
      directManagerId: editUserForm.directManagerId || null,
      employmentType: editUserForm.employmentType,
      ...(canManageRoles && rolesChanged
        ? { roleId: editUserForm.roleIds[0], roleIds: editUserForm.roleIds, roleGrants: nextRoleGrants }
        : {}),
      active: editUserForm.active,
      cleanupDerivedAccess: !editUserForm.active ? true : editUserForm.cleanupDerivedAccess,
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

  const selectedDeptDirectCount = selectedDept
    ? users.filter((u) => u.departmentId === selectedDept.id).length
    : users.length;
  const selectedDeptSubtreeCount = selectedDept
    ? users.filter((u) => (descendantMap.get(selectedDept.id) || new Set([selectedDept.id])).has(u.departmentId)).length
    : users.length;
  const selectedDeptManager = selectedDept
    ? users.find((u) => u.id === selectedDept.managerId)
    : null;
  const selectedDeptParent = selectedDept?.parentDepartmentId
    ? departments.find((d) => d.id === selectedDept.parentDepartmentId) || null
    : null;

  const toggleCollapse = (deptId: string) => {
    setCollapsedDeptIds((prev) => ({ ...prev, [deptId]: !prev[deptId] }));
  };

  const renderDeptNodes = (nodes: DeptTreeNode[]): ReactNode =>
    nodes.map((node) => {
      const { dept, children, depth } = node;
      const active = selectedDeptId === dept.id;
      const directCnt = users.filter((u) => u.departmentId === dept.id).length;
      const subtreeCnt = users.filter((u) =>
        (descendantMap.get(dept.id) || new Set([dept.id])).has(u.departmentId)
      ).length;
      const mgr = users.find((u) => u.id === dept.managerId);
      const hasChildren = children.length > 0;
      const collapsed = Boolean(collapsedDeptIds[dept.id]);

      return (
        <div key={dept.id} className="space-y-0.5">
          <div
            className={`flex items-start gap-1 rounded-lg transition-colors ${
              active ? 'bg-[#EEF4FB] text-[#0D306F]' : 'text-[#0F2544] hover:bg-[#F4F7FB]'
            }`}
            style={{ paddingLeft: `${depth * 14}px` }}
          >
            {hasChildren ? (
              <button
                type="button"
                aria-label={collapsed ? `展开 ${dept.name}` : `折叠 ${dept.name}`}
                onClick={() => toggleCollapse(dept.id)}
                className="mt-2.5 ml-1 p-0.5 text-[#697D9B] hover:text-[#0D306F] shrink-0 cursor-pointer"
              >
                {collapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            ) : (
              <span aria-hidden="true" className="w-5 shrink-0" />
            )}
            <button
              type="button"
              onClick={() => setSelectedDeptId(dept.id)}
              className="flex-1 min-w-0 text-left pr-2.5 py-2 cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2">
                <span className={`text-[13px] truncate ${active ? 'font-semibold' : 'font-medium'}`}>
                  {dept.name}
                </span>
                <span className="text-xs text-[#697D9B] tabular-nums shrink-0" title={hasChildren ? `直属 ${directCnt} 人，含下级共 ${subtreeCnt} 人` : `共 ${directCnt} 人`}>
                  {hasChildren && subtreeCnt !== directCnt ? `${directCnt}/${subtreeCnt}` : directCnt}
                </span>
              </div>
              <div className="text-xs text-[#697D9B] mt-0.5 truncate">
                {mgr ? `负责人：${mgr.name}` : '未设负责人'} · {dept.code}
              </div>
            </button>
          </div>
          {hasChildren && !collapsed && (
            <div className="space-y-0.5">{renderDeptNodes(children)}</div>
          )}
        </div>
      );
    });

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
              {
                id: 'roles',
                label: '角色与权限',
                count: roles.length,
                tooltip: '基于角色的访问控制（RBAC）：自定义岗位动作权限、6 档数据可见范围与密级访问上限。',
              },
              {
                id: 'governance',
                label: '权限诊断与委托',
                tooltip: '实时权限诊断与模拟、SoD 角色互斥、代理委托、子公司子管理员、ACL/ABAC 与双人复核/季度清权。',
              },
              {
                id: 'directory_sync',
                label: '目录同步与 SSO',
                tooltip: '接入企微/钉钉/飞书通讯录增量同步与 OIDC / SAML 2.0 企业单点登录（SSO）。',
              },
              {
                id: 'audit',
                label: '审计日志',
                count: events.length,
                tooltip: '数据库只追加保护（Append-Only）+ SHA-256 哈希链审计台账，严禁篡改与删除。',
              },
            ]}
          />
        </Card>
      )}

      {/* Tab 1: Unified Left Multi-Level Org Tree + Right Member Directory */}
      {tab === 'directory' && (
        <div className="grid grid-cols-1 lg:grid-cols-[292px_1fr] gap-4 items-start">
          {/* Left Pane: Multi-Level Organization & Department Tree */}
          <Card className="overflow-hidden">
            <div className="px-4 py-3 border-b border-[#DCE5F2] flex items-center justify-between gap-2">
              <div className="text-[13px] font-semibold text-[#0D306F] truncate">多级组织架构树</div>
              {canManageOrg && (
                <button
                  type="button"
                  onClick={() => openCreateDept('')}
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

              {/* Recursive Child Department Nodes */}
              <div className="ml-2.5 pl-1.5 border-l border-[#DCE5F2] space-y-0.5 pt-0.5">
                {renderDeptNodes(deptTreeRoots)}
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
                  {selectedDeptParent && (
                    <span className="text-xs text-[#697D9B]">· 上级：{selectedDeptParent.name}</span>
                  )}
                </div>
                <div className="text-xs text-[#697D9B] tabular-nums">
                  {selectedDept ? (
                    <>
                      <span>负责人：{selectedDeptManager?.name || '未指定'}</span>
                      <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                      <span>
                        直属 {selectedDeptDirectCount} 人
                        {selectedDeptChildCount > 0 ? `（含下级共 ${selectedDeptSubtreeCount} 人）` : ''}
                      </span>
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

              {canManageOrg && (
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {selectedDept && (
                    <>
                      <button
                        type="button"
                        onClick={() => openCreateDept(selectedDept.id)}
                        className={btnSecondary}
                      >
                        <FolderPlus className="w-3.5 h-3.5" />
                        新建子部门
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditDept(selectedDept)}
                        className={btnSecondary}
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        编辑部门
                      </button>
                      {selectedDeptDirectCount === 0 && selectedDeptChildCount === 0 && (
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => void handleDeleteDept(selectedDept)}
                          className={btnDanger}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>删除空部门</span>
                          <HelpTip
                            tone="caution"
                            title="注意 · 删除空部门"
                            content="永久删除当前无直属成员且无下级子部门的节点，操作不可恢复并记入审计日志。"
                          />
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
                <select
                  aria-label="按用工身份筛选成员"
                  value={employmentFilter}
                  onChange={(e) => setEmploymentFilter(e.target.value as 'all' | EmploymentType)}
                  className={`${selectCls} py-1.5`}
                >
                  <option value="all">全部身份</option>
                  <option value="internal">内部员工</option>
                  <option value="external">外部/外包协作者</option>
                </select>
                {selectedDept && selectedDeptChildCount > 0 && (
                  <label className="inline-flex items-center gap-1.5 text-xs text-[#0D306F] font-medium cursor-pointer select-none px-1">
                    <input
                      type="checkbox"
                      checked={includeSubDepts}
                      onChange={(e) => setIncludeSubDepts(e.target.checked)}
                      className="rounded border-[#B8D0EC]"
                    />
                    含下级子部门成员
                  </label>
                )}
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
                    canManageOrg ? (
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
                      <th className="px-4 py-2.5 font-medium">已授角色与数据域</th>
                      <th className="px-4 py-2.5 font-medium">状态</th>
                      {(canManageOrg || canManageRoles) && (
                        <th className="px-5 py-2.5 font-medium text-right">操作</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF4FB]">
                    {filteredUsers.map((u) => {
                      const dept = departments.find((d) => d.id === u.departmentId);
                      const userRoleIds = getUserRoleIds(u);
                      const assignedRoles = userRoleIds
                        .map((rid) => roles.find((r) => r.id === rid))
                        .filter((r): r is NonNullable<typeof r> => Boolean(r));
                      const roleNamesText =
                        assignedRoles.length > 0
                          ? assignedRoles.map((r) => r.name).join(' · ')
                          : '未分配角色';
                      const scopeLabels = Array.from(
                        new Set(assignedRoles.map((r) => getDataScopeLabel(r.dataScope)))
                      );
                      const scopeSummary =
                        scopeLabels.length > 1
                          ? `多角色并集：${scopeLabels.join(' + ')}`
                          : scopeLabels[0] || getDataScopeLabel(undefined);
                      const isDeptManager = dept?.managerId === u.id;
                      const isSelf = u.id === currentUserId;
                      const isExternal = u.employmentType === 'external';
                      const secondaryDepts = (u.secondaryDepartmentIds || [])
                        .map((did) => departments.find((d) => d.id === did)?.name)
                        .filter((n): n is string => Boolean(n));
                      const directManager = u.directManagerId
                        ? users.find((m) => m.id === u.directManagerId)
                        : null;
                      const scopedGrantNotes = (u.roleGrants || [])
                        .filter((g) => (g.scopeDepartmentIds && g.scopeDepartmentIds.length > 0) || g.expiresAt)
                        .map((g) => {
                          const rName = roles.find((r) => r.id === g.roleId)?.name || g.roleId;
                          const parts: string[] = [];
                          if (g.scopeDepartmentIds && g.scopeDepartmentIds.length > 0) {
                            const dNames = g.scopeDepartmentIds
                              .map((did) => departments.find((d) => d.id === did)?.name || did)
                              .join('、');
                            parts.push(`管辖:${dNames}`);
                          }
                          if (g.expiresAt) parts.push(`至${g.expiresAt.slice(0, 10)}`);
                          return `${rName}（${parts.join(' · ')}）`;
                        });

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
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-semibold text-[#0F2544] truncate">{u.name}</span>
                                  {isExternal && (
                                    <span className="text-xs text-amber-700 font-medium whitespace-nowrap">
                                      · 外部外包
                                    </span>
                                  )}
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
                            <div className="text-xs text-[#697D9B]">
                              {u.title}
                              {directManager ? ` · 汇报：${directManager.name}` : ''}
                            </div>
                            {secondaryDepts.length > 0 && (
                              <div className="text-xs text-[#21569E] mt-0.5">
                                兼职/分管：{secondaryDepts.join('、')}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <div className="text-[#0D306F] font-medium">{roleNamesText}</div>
                            <div className="text-xs text-[#697D9B]">{scopeSummary}</div>
                            {scopedGrantNotes.length > 0 && (
                              <div className="text-xs text-[#21569E] mt-0.5">
                                定向作用域：{scopedGrantNotes.join('；')}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span className={`text-xs font-medium ${u.active ? 'text-[#0D9478]' : 'text-[#697D9B]'}`}>
                              {u.active ? '在职' : '已停用'}
                            </span>
                          </td>
                          {(canManageOrg || canManageRoles) && (
                            <td className="px-5 py-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openEditMember(u)}
                                  className={btnSecondary}
                                >
                                  {canManageOrg ? '编辑' : '调整角色'}
                                </button>
                                {canManageOrg && !isSelf && (
                                  <button
                                    type="button"
                                    disabled={busyAction !== null}
                                    onClick={() => void deleteUser(u.id)}
                                    className={btnDanger}
                                    aria-label={`删除成员 ${u.name}`}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    <HelpTip
                                      tone="caution"
                                      title="注意 · 删除组织成员"
                                      content="将移除该成员账号（若仍有关联任务或审计依赖会被安全拦截，建议优先停用并执行 JML 清权）。"
                                    />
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

      {/* Tab 3: Effective Access Inspector, Simulator & Acting Delegations */}
      {tab === 'governance' && <OrgAccessGovernancePanel />}

      {/* Tab 4: Directory Sync & SSO */}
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
                <span>校验哈希链</span>
                <HelpTip
                  title="审计日志防篡改哈希链校验"
                  content="逐条重算数据库只追加审计日志的 SHA-256 哈希链并核验触发器保护状态，确保记录未被篡改。"
                />
              </button>
              {canExportData && (
                <button
                  type="button"
                  onClick={() => {
                    const actor = users.find((u) => u.id === currentUserId);
                    downloadCsvFile(
                      'haflow-audit-logs.csv',
                      ['时间', '操作者', '类别', '动作', '结果', '详情'],
                      filteredEvents.map((e) => [e.timestamp, e.actorName, e.category, e.action, e.result, e.detail]),
                      buildExportWatermarkPreamble({
                        actorName: actor?.name,
                        actorEmail: actor?.email,
                        classification: '审计机密 · 不可篡改流水',
                        scopeLabel: `共 ${filteredEvents.length} 条记录`,
                      })
                    );
                  }}
                  className={btnSecondary}
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>导出 CSV</span>
                  <HelpTip term="CSV" />
                </button>
              )}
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
          <p className="text-xs text-[#697D9B]">配置部门层级归属、编码、负责人与团队周工时容量，支持多级组织树递归隔离。</p>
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
          <Field label="上级部门（可选）" hint="选择后将作为该部门的下级子部门纳入多级组织树">
            <select
              value={deptForm.parentDepartmentId}
              onChange={(e) => setDeptForm({ ...deptForm, parentDepartmentId: e.target.value })}
              className={`${selectCls} w-full`}
            >
              <option value="">无（作为公司一级部门）</option>
              {parentDeptOptions.map(({ dept, depth }) => (
                <option key={dept.id} value={dept.id}>
                  {'— '.repeat(depth)}
                  {dept.name}（{dept.code}）
                </option>
              ))}
            </select>
          </Field>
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
          <p className="text-xs text-[#697D9B]">新成员创建后将自动纳入所选部门，支持同时授予多个系统角色（按并集计算权限与数据域）。</p>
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
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="岗位头衔 *">
              <input
                required
                value={newMemberForm.title}
                onChange={(e) => setNewMemberForm({ ...newMemberForm, title: e.target.value })}
                placeholder="如：高级产品经理 / 财务合规专员"
                className={inputCls}
              />
            </Field>
            <Field label="所属主部门">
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
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="用工身份" hint="外部/外包成员自动启用通讯录与全员知识隔离">
              <select
                value={newMemberForm.employmentType}
                onChange={(e) =>
                  setNewMemberForm({ ...newMemberForm, employmentType: e.target.value as EmploymentType })
                }
                className={`${selectCls} w-full`}
              >
                <option value="internal">内部正式员工 (internal)</option>
                <option value="external">外部/外包协作者 (external · 隔离可见)</option>
              </select>
            </Field>
            <Field label="直属汇报上级">
              <select
                value={newMemberForm.directManagerId}
                onChange={(e) => setNewMemberForm({ ...newMemberForm, directManagerId: e.target.value })}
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
          </div>
          <Field label="兼职 / 分管部门（可选，多选）" hint="高管分管多个中心或员工跨部门兼职时勾选，数据范围自动聚合">
            <div className="grid grid-cols-2 gap-1.5 p-2 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2] max-h-28 overflow-y-auto">
              {departments
                .filter((d) => d.id !== newMemberForm.departmentId)
                .map((d) => (
                  <label key={d.id} className="inline-flex items-center gap-1.5 text-xs text-[#0F2544] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newMemberForm.secondaryDepartmentIds.includes(d.id)}
                      onChange={() => toggleNewMemberSecondaryDept(d.id)}
                      className="rounded border-[#B8D0EC]"
                    />
                    <span className="truncate">{d.name}</span>
                  </label>
                ))}
            </div>
          </Field>
          <Field
            label={`授予系统角色（支持多选，已选 ${newMemberForm.roleIds.length} 项）`}
            hint="首个勾选的角色将作为主角色，触发 SoD 互斥规则的角色组合将被服务端强制拦截"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 p-2.5 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2] max-h-40 overflow-y-auto">
              {roles.map((r) => {
                const checked = newMemberForm.roleIds.includes(r.id);
                const isPrimary = newMemberForm.roleIds[0] === r.id;
                return (
                  <label
                    key={r.id}
                    className={`inline-flex items-center gap-2 text-xs px-2 py-1.5 rounded border transition-colors ${
                      checked
                        ? 'bg-[#EEF4FB] border-[#21569E] text-[#0D306F] font-medium'
                        : 'bg-white border-[#DCE5F2] text-[#465B78]'
                    } ${!canManageRoles ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer'}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!canManageRoles}
                      onChange={() => toggleNewMemberRole(r.id)}
                      className="rounded border-[#B8D0EC]"
                    />
                    <span className="truncate">
                      {r.name}
                      {isPrimary && newMemberForm.roleIds.length > 1 ? '（主）' : ''}
                    </span>
                  </label>
                );
              })}
            </div>
          </Field>
          <div className="flex justify-end gap-2 pt-2 border-t border-[#DCE5F2]">
            <button type="button" onClick={() => setCreateMemberOpen(false)} className={btnSecondary}>取消</button>
            <button type="submit" disabled={busyAction !== null || newMemberForm.roleIds.length === 0} className={btnPrimary}>确认添加</button>
          </div>
        </form>
      </NativeDialog>

      {/* Modal: Edit Member (Multi-Dept, Reporting Line, Scoped Role Binding, JML Cleanup) */}
      <NativeDialog
        open={Boolean(editingUser)}
        onClose={() => setEditingUser(null)}
        title={editingUser ? `${canManageOrg ? '编辑成员与权限绑定' : '调整成员角色与作用域'} · ${editingUser.name}` : '编辑成员'}
        maxWidthClass="max-w-2xl"
      >
        <form onSubmit={(e) => void handleSubmitEditMember(e)} className="space-y-3.5 max-h-[76vh] overflow-y-auto pr-1">
          {editingUser && <p className="text-xs text-[#697D9B] font-mono">账号邮箱：{editingUser.email}</p>}
          {canManageOrg && (
            <>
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
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <Field label="所属主部门（可调岗）">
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
                <Field label="用工身份">
                  <select
                    value={editUserForm.employmentType}
                    onChange={(e) =>
                      setEditUserForm({ ...editUserForm, employmentType: e.target.value as EmploymentType })
                    }
                    className={`${selectCls} w-full`}
                  >
                    <option value="internal">内部员工 (internal)</option>
                    <option value="external">外部外包 (external)</option>
                  </select>
                </Field>
                <Field label="直属汇报上级">
                  <select
                    value={editUserForm.directManagerId}
                    onChange={(e) => setEditUserForm({ ...editUserForm, directManagerId: e.target.value })}
                    className={`${selectCls} w-full`}
                  >
                    <option value="">无 / 未指定</option>
                    {users
                      .filter((u) => u.active && u.id !== editingUser?.id)
                      .map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name}（{u.title}）
                        </option>
                      ))}
                  </select>
                </Field>
              </div>
              <Field label="兼职 / 分管部门（多部门任职）">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 p-2 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2] max-h-24 overflow-y-auto">
                  {departments
                    .filter((d) => d.id !== editUserForm.departmentId)
                    .map((d) => (
                      <label key={d.id} className="inline-flex items-center gap-1.5 text-xs text-[#0F2544] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={editUserForm.secondaryDepartmentIds.includes(d.id)}
                          onChange={() => toggleEditSecondaryDept(d.id)}
                          className="rounded border-[#B8D0EC]"
                        />
                        <span className="truncate">{d.name}</span>
                      </label>
                    ))}
                </div>
              </Field>
            </>
          )}

          {/* Scoped Role Binding Editor */}
          <Field
            label={`按人绑定系统角色与管辖作用域（已选 ${editUserForm.roleIds.length} 项）`}
            hint={
              canManageRoles
                ? '同一角色授给不同人时可直接指定独立管辖部门与到期日，避免角色爆炸；违反 SoD 互斥规则的组合将被硬拦截'
                : '按三员分立原则，变更角色需由具备「角色与授权管理」权限的安全保密员操作'
            }
          >
            <div className="space-y-2 p-2.5 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2] max-h-60 overflow-y-auto">
              {roles.map((r) => {
                const checked = editUserForm.roleIds.includes(r.id);
                const isPrimary = editUserForm.roleIds[0] === r.id;
                const grantMeta = editUserForm.roleGrantMeta[r.id] || { scopeDepartmentIds: [], expiresAt: '' };
                const supportsScopedDept =
                  r.dataScope === 'department' ||
                  r.dataScope === 'dept_and_sub' ||
                  r.dataScope === 'custom_departments';
                return (
                  <div
                    key={r.id}
                    className={`rounded border p-2 transition-colors ${
                      checked ? 'bg-white border-[#21569E]' : 'bg-white/60 border-[#DCE5F2]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label
                        className={`inline-flex items-center gap-2 text-xs ${
                          checked ? 'text-[#0D306F] font-semibold' : 'text-[#465B78]'
                        } ${!canManageRoles ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer'}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!canManageRoles}
                          onChange={() => toggleEditMemberRole(r.id)}
                          className="rounded border-[#B8D0EC]"
                        />
                        <span>
                          {r.name}
                          {isPrimary && editUserForm.roleIds.length > 1 ? '（主）' : ''}
                        </span>
                        <span className="font-normal text-[#697D9B]">
                          · {getDataScopeLabel(r.dataScope)}
                        </span>
                      </label>
                      {checked && canManageRoles && (
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-[#697D9B]">
                          <span>限时至</span>
                          <input
                            type="date"
                            value={grantMeta.expiresAt}
                            onChange={(e) => setEditRoleExpiresAt(r.id, e.target.value)}
                            className="px-1.5 py-0.5 rounded border border-[#DCE5F2] text-xs text-[#0F2544] bg-[#F7FAFE]"
                          />
                        </label>
                      )}
                    </div>
                    {checked && canManageRoles && supportsScopedDept && (
                      <div className="mt-2 pt-2 border-t border-[#EEF4FB]">
                        <div className="text-[11px] text-[#697D9B] mb-1">
                          按人指定管辖部门（留空则默认按所属/兼职部门生效；勾选后仅对所选部门生效）：
                        </div>
                        <div className="flex flex-wrap gap-x-3 gap-y-1">
                          {departments.map((d) => (
                            <label key={d.id} className="inline-flex items-center gap-1 text-[11px] text-[#0F2544] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={grantMeta.scopeDepartmentIds.includes(d.id)}
                                onChange={() => toggleEditRoleScopeDept(r.id, d.id)}
                                className="rounded border-[#B8D0EC]"
                              />
                              <span>{d.name}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </Field>

          {canManageOrg && (
            <>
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
                  onChange={(e) =>
                    setEditUserForm({
                      ...editUserForm,
                      active: e.target.checked,
                      cleanupDerivedAccess: !e.target.checked ? true : editUserForm.cleanupDerivedAccess,
                    })
                  }
                  className="rounded border-[#B8D0EC]"
                />
                <span>账号处于启用状态（取消勾选将停用账号并立即撤销其登录会话与全部派生特权）</span>
              </label>

              {/* JML Transfer / Offboarding Derived-Access Cleanup Banner */}
              {jmlTriggered && (
                <div className="relative p-3 rounded-lg bg-[#FFFBEB] border border-[#FCD34D] space-y-2 text-xs text-[#92400E]">
                  <div className="flex items-center justify-between gap-2 font-semibold">
                    <span className="inline-flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                      <span>
                        JML 生命周期联动检测：
                        {!editUserForm.active ? '账号离职停用（自动强制清权）' : '跨部门调岗（建议同步清理原部门特权）'}
                      </span>
                    </span>
                    <HelpTip term="JML" />
                  </div>
                  {jmlLoading ? (
                    <div className="text-[#92400E]/80">正在扫描该成员名下的子管理员、代理委托、资源白名单与定向作用域...</div>
                  ) : jmlDerivedAccess ? (
                    <div className="space-y-1.5">
                      <div className="tabular-nums">
                        当前派生权限存量：子公司子管理员 <strong>{jmlDerivedAccess.activeSubAdminCount}</strong> 项 ·
                        代理委托 <strong>{jmlDerivedAccess.activeDelegationCount}</strong> 项 ·
                        资源白名单 <strong>{jmlDerivedAccess.activeResourceAllowlistCount}</strong> 项 ·
                        定向部门角色 <strong>{jmlDerivedAccess.scopedRoleGrantCount}</strong> 项
                      </div>
                      {editUserForm.active ? (
                        <label className="inline-flex items-center gap-2 font-medium text-[#78350F] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={editUserForm.cleanupDerivedAccess}
                            onChange={(e) =>
                              setEditUserForm({ ...editUserForm, cleanupDerivedAccess: e.target.checked })
                            }
                          />
                          <span>调岗保存时一键清权（自动撤销原部门子管理员、代理委托、定向角色作用域与资源白名单）</span>
                        </label>
                      ) : (
                        <div className="font-medium text-[#78350F]">
                          停用账号时将原子吊销全部登录会话及上述{' '}
                          {jmlDerivedAccess.activeSubAdminCount +
                            jmlDerivedAccess.activeDelegationCount +
                            jmlDerivedAccess.activeResourceAllowlistCount +
                            jmlDerivedAccess.scopedRoleGrantCount}{' '}
                          项派生特权，并写入不可篡改审计日志。
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              )}
            </>
          )}
          <div className="flex justify-end gap-2 pt-2 border-t border-[#DCE5F2]">
            <button type="button" onClick={() => setEditingUser(null)} className={btnSecondary}>取消</button>
            <button type="submit" disabled={busyAction !== null || editUserForm.roleIds.length === 0} className={btnPrimary}>保存修改</button>
          </div>
        </form>
      </NativeDialog>
    </div>
  );
}

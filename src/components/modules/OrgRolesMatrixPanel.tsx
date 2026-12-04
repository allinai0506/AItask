import { Check, Plus, RotateCcw, Save, Shield, Trash2, UserPlus } from 'lucide-react';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { Role, RoleDataScope } from '../../types/domain';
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
    groupName: '经营看板与系统治理',
    description: '多层级经营报表、只追加审计与平台系统管理',
    items: [
      { code: 'analytics:self', label: '个人效能看板' },
      { code: 'analytics:department', label: '部门效能看板' },
      { code: 'analytics:enterprise', label: '全企业经营看板' },
      { code: 'audit:read', label: '查看审计日志' },
      { code: 'org:manage', label: '组织、角色与平台管理' },
    ],
  },
];

const ALL_PERM_COUNT = PERMISSION_GROUPS.reduce((sum, g) => sum + g.items.length, 0);

const DATA_SCOPE_OPTIONS: ReadonlyArray<{ value: RoleDataScope; label: string; desc: string }> = [
  { value: 'enterprise', label: '全企业数据范围', desc: '可跨部门查看与管理全公司数据' },
  { value: 'department', label: '仅所属部门范围', desc: '仅限本部门及授权协作项目数据' },
  { value: 'project', label: '仅参与项目 + 本人', desc: '仅限已加入的项目与本人负责任务' },
  { value: 'integration', label: '仅系统集成 + 本人', desc: '聚焦连接器、流程运维及个人待办' },
  { value: 'self_department', label: '本部门只读 + 本人执行', desc: '仅查看本部门进展并处理个人任务' },
];

export function getDataScopeLabel(scope?: RoleDataScope): string {
  return DATA_SCOPE_OPTIONS.find((o) => o.value === scope)?.label || '所属部门范围';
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
    assignUserRole,
  } = useAppStore();

  const canManage = permissions.includes('org:manage');
  const [selectedRoleId, setSelectedRoleId] = useState<string>(roles[0]?.id || '');
  const [detailTab, setDetailTab] = useState<'permissions' | 'members'>('permissions');
  const [draftName, setDraftName] = useState('');
  const [draftDesc, setDraftDesc] = useState('');
  const [draftScope, setDraftScope] = useState<RoleDataScope>('department');
  const [draftPerms, setDraftPerms] = useState<string[]>([]);
  const [addMemberUserId, setAddMemberUserId] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [newRoleForm, setNewRoleForm] = useState({
    name: '',
    code: '',
    description: '',
    dataScope: 'department' as RoleDataScope,
    permissions: ['workitem:read', 'workitem:write', 'project:read', 'signal:read', 'analytics:self'] as string[],
  });

  const selectedRole: Role | undefined = useMemo(
    () => roles.find((r) => r.id === selectedRoleId) || roles[0],
    [roles, selectedRoleId]
  );

  useEffect(() => {
    if (selectedRole) {
      setDraftName(selectedRole.name);
      setDraftDesc(selectedRole.description || '');
      setDraftScope(selectedRole.dataScope || 'department');
      setDraftPerms([...selectedRole.permissions]);
    }
  }, [selectedRole]);

  const roleMembers = useMemo(
    () => (selectedRole ? users.filter((u) => u.roleId === selectedRole.id) : []),
    [users, selectedRole]
  );

  const nonRoleMembers = useMemo(
    () => (selectedRole ? users.filter((u) => u.roleId !== selectedRole.id && u.active) : []),
    [users, selectedRole]
  );

  const isDirty = useMemo(() => {
    if (!selectedRole) return false;
    if (draftName.trim() !== selectedRole.name) return true;
    if (draftDesc.trim() !== (selectedRole.description || '')) return true;
    if (draftScope !== (selectedRole.dataScope || 'department')) return true;
    if (draftPerms.length !== selectedRole.permissions.length) return true;
    const orig = new Set(selectedRole.permissions);
    return draftPerms.some((p) => !orig.has(p));
  }, [selectedRole, draftName, draftDesc, draftScope, draftPerms]);

  const isExecutiveRole = selectedRole?.code === 'EXECUTIVE';

  const togglePerm = (code: string) => {
    if (!canManage) return;
    if (isExecutiveRole && code === 'org:manage') return;
    setDraftPerms((prev) =>
      prev.includes(code) ? prev.filter((p) => p !== code) : [...prev, code]
    );
  };

  const toggleGroup = (group: PermissionGroup) => {
    if (!canManage) return;
    const codes = group.items.map((i) => i.code);
    const allSelected = codes.every((c) => draftPerms.includes(c));
    if (allSelected) {
      setDraftPerms((prev) =>
        prev.filter((p) => !codes.includes(p) || (isExecutiveRole && p === 'org:manage'))
      );
    } else {
      setDraftPerms((prev) => Array.from(new Set([...prev, ...codes])));
    }
  };

  const handleSaveRole = async () => {
    if (!selectedRole || !canManage) return;
    await updateCustomRole(selectedRole.id, {
      name: draftName.trim() || selectedRole.name,
      description: draftDesc.trim(),
      dataScope: isExecutiveRole ? 'enterprise' : draftScope,
      permissions: draftPerms,
    });
  };

  const handleResetDraft = () => {
    if (!selectedRole) return;
    setDraftName(selectedRole.name);
    setDraftDesc(selectedRole.description || '');
    setDraftScope(selectedRole.dataScope || 'department');
    setDraftPerms([...selectedRole.permissions]);
  };

  const handleCreateRole = async (e: FormEvent) => {
    e.preventDefault();
    if (!newRoleForm.name.trim() || !newRoleForm.code.trim()) return;
    const created = await createCustomRole({
      name: newRoleForm.name.trim(),
      code: newRoleForm.code.trim().toUpperCase(),
      description: newRoleForm.description.trim(),
      dataScope: newRoleForm.dataScope,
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
        permissions: ['workitem:read', 'workitem:write', 'project:read', 'signal:read', 'analytics:self'],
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

  const handleAddMemberToRole = async () => {
    if (!selectedRole || !addMemberUserId) return;
    const ok = await assignUserRole(addMemberUserId, selectedRole.id);
    if (ok) setAddMemberUserId('');
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[260px_1fr] gap-4 items-start">
      {/* Left Pane: Role List */}
      <Card className="overflow-hidden">
        <div className="px-4 py-3 border-b border-[#DCE5F2] flex items-center justify-between gap-2">
          <div className="text-[13px] font-semibold text-[#0D306F]">角色列表（{roles.length}）</div>
          {canManage && (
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
            const memberCnt = users.filter((u) => u.roleId === r.id).length;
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
                  {r.isSystem !== false ? '系统预置' : '自定义'} · {r.permissions.length} 项权限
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
                    {selectedRole.isSystem !== false ? '系统内置角色' : '企业自定义角色'}
                  </span>
                </div>
                <p className="text-[13px] text-[#465B78]">{selectedRole.description || '配置该角色的功能权限与数据隔离边界'}</p>
              </div>
              {canManage && selectedRole.isSystem === false && (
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

            <div className="flex items-center gap-5 border-b border-[#DCE5F2] -mx-5 px-5">
              <button
                type="button"
                onClick={() => setDetailTab('permissions')}
                className={`relative pb-2 text-[13px] transition-colors whitespace-nowrap cursor-pointer ${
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
              {/* Data Scope */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[13px] font-semibold text-[#0D306F]">数据可见范围（行级隔离策略）</div>
                    <div className="text-xs text-[#697D9B]">决定拥有该角色的成员可访问哪些部门和项目的数据</div>
                  </div>
                  {isExecutiveRole && (
                    <span className="text-xs text-[#697D9B]">企业高管固定为全企业数据范围</span>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
                  {DATA_SCOPE_OPTIONS.map((opt) => {
                    const checked = draftScope === opt.value;
                    const disabled = !canManage || isExecutiveRole;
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
              </div>

              {/* Permission Matrix */}
              <div className="space-y-2">
                <div className="text-[13px] font-semibold text-[#0D306F]">功能权限矩阵</div>
                <div className="border border-[#DCE5F2] rounded-lg overflow-hidden divide-y divide-[#DCE5F2]">
                  {PERMISSION_GROUPS.map((group) => {
                    const selectedInGroup = group.items.filter((i) => draftPerms.includes(i.code)).length;
                    const allSelected = selectedInGroup === group.items.length;
                    return (
                      <div
                        key={group.groupName}
                        className="grid grid-cols-1 md:grid-cols-[200px_1fr] bg-white"
                      >
                        <div className="px-4 py-3 bg-[#F7FAFE] border-b md:border-b-0 md:border-r border-[#DCE5F2] flex flex-col justify-between gap-1">
                          <div>
                            <div className="text-[13px] font-semibold text-[#0D306F]">{group.groupName}</div>
                            <div className="text-xs text-[#697D9B] mt-0.5">{group.description}</div>
                          </div>
                          {canManage && (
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
                            const locked = isExecutiveRole && item.code === 'org:manage';
                            return (
                              <label
                                key={item.code}
                                className={`inline-flex items-center gap-2 text-[13px] select-none ${
                                  !canManage || locked ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={!canManage || locked}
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

              {canManage && (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#DCE5F2]">
                  <div className="text-xs text-[#697D9B] tabular-nums">
                    {isDirty
                      ? `有未保存的权限更改 · 当前已勾选 ${draftPerms.length}/${ALL_PERM_COUNT} 项`
                      : `当前已生效 ${draftPerms.length}/${ALL_PERM_COUNT} 项权限`}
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
                      disabled={!isDirty || draftPerms.length === 0 || busyAction !== null}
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
              {canManage && nonRoleMembers.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 p-3 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2]">
                  <span className="text-[13px] font-medium text-[#0D306F]">将成员分配到此角色：</span>
                  <select
                    value={addMemberUserId}
                    onChange={(e) => setAddMemberUserId(e.target.value)}
                    className={`${selectCls} min-w-[200px]`}
                  >
                    <option value="">选择成员...</option>
                    {nonRoleMembers.map((u) => {
                      const dept = departments.find((d) => d.id === u.departmentId)?.name || '未分配部门';
                      return (
                        <option key={u.id} value={u.id}>
                          {u.name}（{dept} · {u.title}）
                        </option>
                      );
                    })}
                  </select>
                  <button
                    type="button"
                    disabled={!addMemberUserId || busyAction !== null}
                    onClick={() => void handleAddMemberToRole()}
                    className={btnPrimary}
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    授权加入
                  </button>
                </div>
              )}

              {roleMembers.length === 0 ? (
                <EmptyBox title="该角色暂无成员" desc="可通过上方选择器快速为成员授予当前角色。" />
              ) : (
                <div className="border border-[#DCE5F2] rounded-lg overflow-x-auto">
                  <table className="w-full text-left text-[13px]">
                    <thead className="bg-[#F7FAFE] border-b border-[#DCE5F2] text-xs text-[#697D9B]">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">成员</th>
                        <th className="px-4 py-2.5 font-medium">部门与职务</th>
                        <th className="px-4 py-2.5 font-medium">账号状态</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EEF4FB]">
                      {roleMembers.map((u) => {
                        const deptName = departments.find((d) => d.id === u.departmentId)?.name || '未分配部门';
                        return (
                          <tr key={u.id} className="hover:bg-[#F7FAFE]">
                            <td className="px-4 py-2.5">
                              <div className="font-medium text-[#0F2544]">{u.name}</div>
                              <div className="text-xs text-[#697D9B] font-mono">{u.email}</div>
                            </td>
                            <td className="px-4 py-2.5 text-[#465B78]">
                              {deptName} · {u.title}
                            </td>
                            <td className="px-4 py-2.5">
                              <span className={u.active ? 'text-[#0D9478] font-medium' : 'text-[#697D9B]'}>
                                {u.active ? '在职' : '已停用'}
                              </span>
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
        </Card>
      ) : (
        <EmptyBox title="暂无角色配置" />
      )}

      {/* Create Custom Role Modal */}
      <NativeDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建自定义角色"
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={(e) => void handleCreateRole(e)} className="space-y-4">
          <p className="text-xs text-[#697D9B]">定义专属岗位角色的数据可见范围与功能权限，创建后可随时微调。</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="角色名称 *">
              <input
                required
                value={newRoleForm.name}
                onChange={(e) => setNewRoleForm({ ...newRoleForm, name: e.target.value })}
                placeholder="如：项目 PMO / 财务合规审单员"
                className={inputCls}
              />
            </Field>
            <Field label="角色编码 *" hint="大写字母、数字或下划线，如 PROJECT_PMO">
              <input
                required
                value={newRoleForm.code}
                onChange={(e) => setNewRoleForm({ ...newRoleForm, code: e.target.value.toUpperCase() })}
                placeholder="PROJECT_PMO"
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
          <Field label="数据可见范围">
            <select
              value={newRoleForm.dataScope}
              onChange={(e) => setNewRoleForm({ ...newRoleForm, dataScope: e.target.value as RoleDataScope })}
              className={`${selectCls} w-full`}
            >
              {DATA_SCOPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label} — {opt.desc}
                </option>
              ))}
            </select>
          </Field>
          <div className="space-y-2">
            <div className="text-xs font-medium text-[#0D306F]">初始勾选权限（已选 {newRoleForm.permissions.length} 项）</div>
            <div className="max-h-52 overflow-y-auto border border-[#DCE5F2] rounded-lg divide-y divide-[#EEF4FB]">
              {PERMISSION_GROUPS.map((g) => (
                <div key={g.groupName} className="p-3 space-y-1.5">
                  <div className="text-xs font-semibold text-[#0D306F]">{g.groupName}</div>
                  <div className="grid grid-cols-2 gap-1.5">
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
              disabled={busyAction !== null || newRoleForm.permissions.length === 0}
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

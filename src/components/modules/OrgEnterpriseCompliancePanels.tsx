import {
  Building2,
  CheckCircle2,
  ClipboardCheck,
  FileCheck2,
  Lock,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  AbacPolicy,
  AccessReviewCampaign,
  AccessReviewItem,
  AccessReviewScopeType,
  ConfidentialityLevel,
  DelegatedSubAdmin,
  PermissionChangeRequest,
  PermissionChangeRequestType,
  RbacGovernanceSettings,
  ResourceAccessRule,
  ResourceAclAccessLevel,
  ResourceAclEffect,
  ResourceAclResourceType,
  ResourceAclSubjectType,
  SodConflictRule,
  SodRuleType,
} from '../../types/domain';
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
  selectCls,
} from '../shared/ui';
import { getConfidentialityLabel } from './OrgRolesMatrixPanel';

interface HydratedSubAdmin extends DelegatedSubAdmin {
  userName: string;
  userTitle: string;
  userDepartmentName: string;
  scopeRootDepartmentNames: string[];
  expandedDepartmentCount: number;
  allowedRoleNames: string[];
}

interface HydratedResourceAcl extends ResourceAccessRule {
  expired: boolean;
  resourceLabel: string;
  subjectName: string;
}

interface HydratedChangeRequest extends PermissionChangeRequest {
  targetUserName?: string | null;
  targetRoleName?: string | null;
}

interface KnowledgeDocLite {
  id: string;
  title: string;
  departmentId?: string | null;
}

type NoticeSetter = (notice: { type: 'success' | 'error'; text: string } | null) => void;

// ============================================================================
// 1. Subsidiary / Scoped Delegated Sub-Admins Panel
// ============================================================================
export function SubAdminManagementPanel({ onNotice }: { onNotice: NoticeSetter }) {
  const { users, departments, roles, permissions, refreshBootstrap } = useAppStore();
  const canManageRoles = permissions.includes('role:manage');

  const [list, setList] = useState<HydratedSubAdmin[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const [form, setForm] = useState({
    userId: '',
    scopeRootDepartmentIds: [] as string[],
    canManageDepartments: true,
    canManageUsers: true,
    canAssignRoles: true,
    allowedRoleIds: [] as string[],
    maxAssignableClearance: 'confidential' as 'public' | 'confidential',
    notes: '',
  });

  const activeUsers = useMemo(() => users.filter((u) => u.active), [users]);
  const delegableRoles = useMemo(
    () =>
      roles.filter(
        (r) =>
          r.code !== 'EXECUTIVE' &&
          r.dataScope !== 'enterprise' &&
          !r.permissions.includes('org:manage') &&
          !r.permissions.includes('role:manage') &&
          !r.permissions.includes('audit:read')
      ),
    [roles]
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ subAdmins: HydratedSubAdmin[] }>('/rbac/sub-admins');
      setList(res.subAdmins || []);
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '加载子公司分级子管理员失败' });
    } finally {
      setLoading(false);
    }
  }, [onNotice]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleId = (arr: string[], id: string) =>
    arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id];

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setBusyId('create');
    onNotice(null);
    try {
      await apiRequest('/rbac/sub-admins', { method: 'POST', body: form });
      setCreateOpen(false);
      setForm({
        userId: '',
        scopeRootDepartmentIds: [],
        canManageDepartments: true,
        canManageUsers: true,
        canAssignRoles: true,
        allowedRoleIds: [],
        maxAssignableClearance: 'confidential',
        notes: '',
      });
      onNotice({ type: 'success', text: '已委派子公司分级子管理员，子树边界与防越权护栏立即生效' });
      await Promise.all([load(), refreshBootstrap()]);
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '委派子管理员失败' });
    } finally {
      setBusyId(null);
    }
  };

  const handleRevoke = async (id: string) => {
    setBusyId(id);
    onNotice(null);
    try {
      await apiRequest(`/rbac/sub-admins/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: {} });
      onNotice({ type: 'success', text: '已撤销该子公司分级子管理员权限' });
      await Promise.all([load(), refreshBootstrap()]);
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '撤销子管理员失败' });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <Card className="overflow-hidden">
        <div className="px-4 py-3 border-b border-[#DCE5F2] flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[13px] font-semibold text-[#0D306F] flex items-center gap-1.5">
              <Building2 className="w-4 h-4 text-[#21569E]" />
              子公司分级子管理员（子树边界隔离）
            </div>
            <div className="text-xs text-[#697D9B]">
              按子公司/部门子树委派二级管理员：仅可维护管辖子树内组织与成员，严禁跨子公司操作、禁止授予全局三员/全企业/绝密角色或修改自身角色
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" disabled={loading} onClick={() => void load()} className={btnSecondary}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
            {canManageRoles && (
              <button type="button" onClick={() => setCreateOpen(true)} className={btnPrimary}>
                <Plus className="w-3.5 h-3.5" />
                委派子管理员
              </button>
            )}
          </div>
        </div>

        {list.length === 0 ? (
          <div className="p-6">
            <EmptyBox
              title="暂无子公司分级子管理员"
              desc="面向多子公司/多事业部集团架构，可在此指定二级管理员，限定其仅管理指定根部门及其全部下级子部门。"
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="bg-[#F7FAFE] border-b border-[#DCE5F2] text-xs text-[#697D9B]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">子管理员</th>
                  <th className="px-4 py-2.5 font-medium">管辖子公司/部门子树</th>
                  <th className="px-4 py-2.5 font-medium">授权能力与密级上限</th>
                  <th className="px-4 py-2.5 font-medium">可授角色白名单</th>
                  <th className="px-4 py-2.5 font-medium">状态</th>
                  <th className="px-4 py-2.5 font-medium text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF4FB]">
                {list.map((s) => (
                  <tr key={s.id} className="hover:bg-[#F7FAFE]">
                    <td className="px-4 py-3">
                      <div className="font-medium text-[#0F2544]">{s.userName}</div>
                      <div className="text-xs text-[#697D9B]">
                        {s.userDepartmentName} · {s.userTitle}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="text-[#0D306F] font-medium">
                        {s.scopeRootDepartmentNames.join('、')}
                      </div>
                      <div className="text-xs text-[#697D9B] tabular-nums">
                        自动覆盖子树共 {s.expandedDepartmentCount} 个部门节点
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-[#465B78]">
                      <div>
                        {[
                          s.canManageDepartments ? '部门维护' : null,
                          s.canManageUsers ? '成员维护' : null,
                          s.canAssignRoles ? '角色分配' : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                      <div className="text-[#697D9B] mt-0.5">
                        可授密级上限：{getConfidentialityLabel(s.maxAssignableClearance)}级
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-[#465B78]">
                      {s.allowedRoleNames.length > 0
                        ? s.allowedRoleNames.join('、')
                        : '全部非高危业务角色（自动排除三员/全企业/绝密）'}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span
                        className={`text-xs font-medium ${
                          s.status === 'active' ? 'text-[#0D9478]' : 'text-[#697D9B]'
                        }`}
                      >
                        {s.status === 'active' ? '生效中' : '已撤销'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {canManageRoles && s.status === 'active' ? (
                        <button
                          type="button"
                          disabled={busyId !== null}
                          onClick={() => void handleRevoke(s.id)}
                          className={btnDanger}
                        >
                          <span>撤销委派</span>
                          <HelpTip
                            tone="caution"
                            title="注意 · 撤销子公司子管理员"
                            content="撤销后该成员将立即失去管辖子树内的部门/成员管理及角色分配权限，操作写入审计日志。"
                          />
                        </button>
                      ) : (
                        <span className="text-xs text-[#697D9B]">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <NativeDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="委派子公司分级子管理员"
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={(e) => void handleCreate(e)} className="space-y-4">
          <div className="p-3 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2] flex items-start gap-2 text-xs text-[#465B78]">
            <ShieldAlert className="w-4 h-4 text-[#21569E] shrink-0 mt-0.5" />
            <div>
              防越权护栏：子管理员操作严格限定在所选根部门及其下级子部门内；禁止修改本人角色、禁止操作全局高管/三员账号，且无法授予「全企业」或「绝密」角色。
            </div>
          </div>

          <Field label="选择子管理员成员 *">
            <select
              required
              value={form.userId}
              onChange={(e) => setForm({ ...form, userId: e.target.value })}
              className={`${selectCls} w-full`}
            >
              <option value="">选择在职成员...</option>
              {activeUsers.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}（{departments.find((d) => d.id === u.departmentId)?.name || '未分配'} · {u.title}）
                </option>
              ))}
            </select>
          </Field>

          <Field label="管辖子公司 / 根部门节点（可多选，自动包含下级子树）*">
            <div className="max-h-36 overflow-y-auto p-2.5 rounded-lg border border-[#DCE5F2] bg-[#F7FAFE] grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {departments.map((d) => (
                <label key={d.id} className="flex items-center gap-2 text-xs text-[#0F2544] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.scopeRootDepartmentIds.includes(d.id)}
                    onChange={() =>
                      setForm({
                        ...form,
                        scopeRootDepartmentIds: toggleId(form.scopeRootDepartmentIds, d.id),
                      })
                    }
                  />
                  <span>
                    {d.name}（{d.code}）
                  </span>
                </label>
              ))}
            </div>
          </Field>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="授权管理能力">
              <div className="space-y-1.5 pt-1 text-xs text-[#0F2544]">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.canManageDepartments}
                    onChange={(e) => setForm({ ...form, canManageDepartments: e.target.checked })}
                  />
                  <span>子树内新增/编辑/删除子部门</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.canManageUsers}
                    onChange={(e) => setForm({ ...form, canManageUsers: e.target.checked })}
                  />
                  <span>子树内新增/编辑/停用成员</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.canAssignRoles}
                    onChange={(e) => setForm({ ...form, canAssignRoles: e.target.checked })}
                  />
                  <span>子树内为成员分配业务角色</span>
                </label>
              </div>
            </Field>

            <Field label="可授予角色密级上限">
              <select
                value={form.maxAssignableClearance}
                onChange={(e) =>
                  setForm({
                    ...form,
                    maxAssignableClearance: e.target.value as 'public' | 'confidential',
                  })
                }
                className={`${selectCls} w-full`}
              >
                <option value="confidential">最高可授至「机密」级角色</option>
                <option value="public">仅可授予「普通」级角色</option>
              </select>
            </Field>
          </div>

          <Field label="限定可授角色白名单（可选，不勾选则允许全部非高危业务角色）">
            <div className="max-h-32 overflow-y-auto p-2.5 rounded-lg border border-[#DCE5F2] bg-[#F7FAFE] grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {delegableRoles.map((r) => (
                <label key={r.id} className="flex items-center gap-2 text-xs text-[#0F2544] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.allowedRoleIds.includes(r.id)}
                    onChange={() =>
                      setForm({ ...form, allowedRoleIds: toggleId(form.allowedRoleIds, r.id) })
                    }
                  />
                  <span>{r.name}</span>
                </label>
              ))}
            </div>
          </Field>

          <Field label="委派说明">
            <input
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              placeholder="例如：华东研发子公司日常组织与人员运维负责人"
              className={inputCls}
            />
          </Field>

          <div className="flex justify-end gap-2 pt-2 border-t border-[#DCE5F2]">
            <button type="button" onClick={() => setCreateOpen(false)} className={btnSecondary}>
              取消
            </button>
            <button type="submit" disabled={busyId !== null} className={btnPrimary}>
              确认委派
            </button>
          </div>
        </form>
      </NativeDialog>
    </div>
  );
}

// ============================================================================
// 2. Resource ACL Allowlist/Denylist & ABAC Policy Engine Panel
// ============================================================================
export function ResourceAclAndAbacPanel({ onNotice }: { onNotice: NoticeSetter }) {
  const { users, departments, roles, workItems, projects, permissions } = useAppStore();
  const canManageRoles = permissions.includes('role:manage');

  const [rules, setRules] = useState<HydratedResourceAcl[]>([]);
  const [policies, setPolicies] = useState<AbacPolicy[]>([]);
  const [knowledgeDocs, setKnowledgeDocs] = useState<KnowledgeDocLite[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [aclModalOpen, setAclModalOpen] = useState(false);
  const [aclForm, setAclForm] = useState({
    resourceType: 'workitem' as ResourceAclResourceType,
    resourceId: workItems[0]?.id || '',
    subjectType: 'user' as ResourceAclSubjectType,
    subjectId: users[0]?.id || '',
    effect: 'allow' as ResourceAclEffect,
    accessLevel: 'read' as ResourceAclAccessLevel,
    reason: '',
  });

  const [abacModalOpen, setAbacModalOpen] = useState(false);
  const [abacForm, setAbacForm] = useState({
    name: '',
    description: '',
    resourceType: 'workitem' as ResourceAclResourceType | 'all',
    effect: 'deny' as ResourceAclEffect,
    priority: 50,
    userRoleCodes: [] as string[],
    userDepartmentIds: [] as string[],
    resourceConfidentialityIn: [] as ConfidentialityLevel[],
    resourcePrioritiesIn: [] as string[],
    resourceTagsText: '',
    accessModes: ['read', 'write'] as Array<'read' | 'write'>,
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [aclRes, abacRes, docsRes] = await Promise.all([
        apiRequest<{ rules: HydratedResourceAcl[] }>('/rbac/resource-acls'),
        apiRequest<{ policies: AbacPolicy[] }>('/rbac/abac-policies'),
        apiRequest<{ documents: KnowledgeDocLite[] }>('/knowledge/documents').catch(() => ({ documents: [] })),
      ]);
      setRules(aclRes.rules || []);
      setPolicies(abacRes.policies || []);
      setKnowledgeDocs(docsRes.documents || []);
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '加载资源 ACL 与 ABAC 策略失败' });
    } finally {
      setLoading(false);
    }
  }, [onNotice]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreateAcl = async (e: FormEvent) => {
    e.preventDefault();
    setBusyId('create-acl');
    onNotice(null);
    try {
      await apiRequest('/rbac/resource-acls', { method: 'POST', body: aclForm });
      setAclModalOpen(false);
      setAclForm((prev) => ({ ...prev, reason: '' }));
      onNotice({ type: 'success', text: '资源白名单/黑名单策略已保存并实时生效' });
      await loadAll();
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '新增资源 ACL 失败' });
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteAcl = async (id: string) => {
    setBusyId(id);
    onNotice(null);
    try {
      await apiRequest(`/rbac/resource-acls/${encodeURIComponent(id)}`, { method: 'DELETE' });
      onNotice({ type: 'success', text: '已移除该资源 ACL 规则' });
      await loadAll();
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '移除资源 ACL 失败' });
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateAbac = async (e: FormEvent) => {
    e.preventDefault();
    setBusyId('create-abac');
    onNotice(null);
    const tags = abacForm.resourceTagsText
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await apiRequest('/rbac/abac-policies', {
        method: 'POST',
        body: {
          name: abacForm.name,
          description: abacForm.description,
          resourceType: abacForm.resourceType,
          effect: abacForm.effect,
          priority: Number(abacForm.priority) || 100,
          enabled: true,
          conditions: {
            userRoleCodes: abacForm.userRoleCodes,
            userDepartmentIds: abacForm.userDepartmentIds,
            resourceConfidentialityIn: abacForm.resourceConfidentialityIn,
            resourcePrioritiesIn: abacForm.resourcePrioritiesIn,
            resourceTagsAny: tags,
            accessModes: abacForm.accessModes,
          },
        },
      });
      setAbacModalOpen(false);
      setAbacForm({
        name: '',
        description: '',
        resourceType: 'workitem',
        effect: 'deny',
        priority: 50,
        userRoleCodes: [],
        userDepartmentIds: [],
        resourceConfidentialityIn: [],
        resourcePrioritiesIn: [],
        resourceTagsText: '',
        accessModes: ['read', 'write'],
      });
      onNotice({ type: 'success', text: 'ABAC 属性策略已生效并纳入实时访问判定引擎' });
      await loadAll();
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '创建 ABAC 策略失败' });
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleAbac = async (p: AbacPolicy) => {
    setBusyId(p.id);
    try {
      await apiRequest(`/rbac/abac-policies/${encodeURIComponent(p.id)}`, {
        method: 'PATCH',
        body: { enabled: !p.enabled },
      });
      await loadAll();
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '更新 ABAC 策略状态失败' });
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteAbac = async (id: string) => {
    setBusyId(id);
    try {
      await apiRequest(`/rbac/abac-policies/${encodeURIComponent(id)}`, { method: 'DELETE' });
      onNotice({ type: 'success', text: '已删除 ABAC 策略' });
      await loadAll();
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '删除 ABAC 策略失败' });
    } finally {
      setBusyId(null);
    }
  };

  const toggleVal = <T extends string>(arr: T[], val: T): T[] =>
    arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val];

  const resourceTypeLabel = (t: string) =>
    t === 'workitem' ? '工作事项' : t === 'project' ? '项目' : t === 'knowledge_doc' ? '知识库文档' : '全部资源';

  return (
    <div className="space-y-4">
      {/* Section A: Resource-level Allowlist / Denylist */}
      <Card className="overflow-hidden">
        <div className="px-4 py-3 border-b border-[#DCE5F2] flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[13px] font-semibold text-[#0D306F] flex items-center gap-1.5">
              <Lock className="w-4 h-4 text-[#21569E]" />
              <span>资源级白名单 / 黑名单（任务 · 项目 · 知识库）</span>
              <HelpTip
                terms={['ACL', 'Deny-Overrides', 'ABAC', 'RBAC']}
                title="资源级白名单 / 黑名单与仲裁优先级"
                content="针对单条任务、项目或知识文档配置定向放行或黑名单封禁，冲突时严格遵循拒绝优先原则。"
              />
            </div>
            <div className="text-xs text-[#697D9B]">
              优先级严格遵循 Deny-Overrides：显式黑名单 &gt; ABAC 拒绝 &gt; 显式白名单特例放行 &gt; ABAC 放行 &gt; 常规 RBAC 与密级
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" disabled={loading} onClick={() => void loadAll()} className={btnSecondary}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
            <button
              type="button"
              onClick={() => {
                setAclForm((prev) => ({
                  ...prev,
                  resourceId:
                    prev.resourceType === 'workitem'
                      ? workItems[0]?.id || ''
                      : prev.resourceType === 'project'
                        ? projects[0]?.id || ''
                        : knowledgeDocs[0]?.id || '',
                }));
                setAclModalOpen(true);
              }}
              className={btnPrimary}
            >
              <Plus className="w-3.5 h-3.5" />
              新增资源白/黑名单
            </button>
          </div>
        </div>

        {rules.length === 0 ? (
          <div className="p-5">
            <EmptyBox
              title="暂无资源级白名单/黑名单特例"
              desc="需要临时向跨部门专员放行单个机密任务/项目/知识文档，或将特定人员/部门显式拉入敏感资源黑名单时可在此配置。"
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="bg-[#F7FAFE] border-b border-[#DCE5F2] text-xs text-[#697D9B]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">目标资源</th>
                  <th className="px-4 py-2.5 font-medium">授权主体</th>
                  <th className="px-4 py-2.5 font-medium">策略效果</th>
                  <th className="px-4 py-2.5 font-medium">说明</th>
                  <th className="px-4 py-2.5 font-medium text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF4FB]">
                {rules.map((r) => (
                  <tr key={r.id} className="hover:bg-[#F7FAFE]">
                    <td className="px-4 py-3">
                      <div className="font-medium text-[#0F2544]">{r.resourceLabel}</div>
                      <div className="text-xs text-[#697D9B]">
                        {resourceTypeLabel(r.resourceType)} · {r.resourceId}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-[#0F2544]">
                      {r.subjectType === 'user' ? '人员' : '部门'}：{r.subjectName}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span
                        className={`text-xs font-semibold ${
                          r.effect === 'deny' ? 'text-rose-700' : 'text-[#0D9478]'
                        }`}
                      >
                        {r.effect === 'deny' ? '黑名单拒绝' : '白名单放行'}（
                        {r.accessLevel === 'write' ? '读写' : '只读'}）
                      </span>
                      {r.expired && <span className="ml-2 text-xs text-[#697D9B]">已过期</span>}
                    </td>
                    <td className="px-4 py-3 text-xs text-[#465B78] max-w-xs">{r.reason || '—'}</td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        disabled={busyId !== null}
                        onClick={() => void handleDeleteAcl(r.id)}
                        className={btnDanger}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>移除</span>
                        <HelpTip
                          tone="caution"
                          title="注意 · 移除资源 ACL 规则"
                          content="移除后该条白名单放行或黑名单封禁立即失效，目标主体将恢复常规 RBAC 与密级判定。"
                        />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Section B: Structured ABAC Policies */}
      <Card className="overflow-hidden">
        <div className="px-4 py-3 border-b border-[#DCE5F2] flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[13px] font-semibold text-[#0D306F] flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#21569E]" />
              <span>扩展 ABAC 属性访问控制规则引擎</span>
              <HelpTip terms={['ABAC', 'Deny-Overrides']} title="ABAC 属性访问控制说明" />
            </div>
            <div className="text-xs text-[#697D9B]">
              基于「主体角色/部门/密级」×「资源密级/优先级/标签」结构化条件动态判定（安全白名单断言，零脚本注入风险）
            </div>
          </div>
          {canManageRoles && (
            <button type="button" onClick={() => setAbacModalOpen(true)} className={btnPrimary}>
              <Plus className="w-3.5 h-3.5" />
              新建 ABAC 策略
            </button>
          )}
        </div>

        {policies.length === 0 ? (
          <div className="p-5">
            <EmptyBox
              title="暂无自定义 ABAC 规则"
              desc="例如：禁止指定部门/角色读写 P0 级或带「并购/核心算法」标签的敏感工作事项，或跨部门按属性自动放行只读审计。"
            />
          </div>
        ) : (
          <div className="divide-y divide-[#EEF4FB]">
            {policies.map((p) => (
              <div key={p.id} className="px-4 py-3 flex flex-wrap items-start justify-between gap-3 hover:bg-[#F7FAFE]">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 text-[13px] font-medium text-[#0F2544]">
                    <span className={p.effect === 'deny' ? 'text-rose-700 font-semibold' : 'text-[#0D9478] font-semibold'}>
                      [{p.effect === 'deny' ? 'DENY 拒绝' : 'ALLOW 放行'}]
                    </span>
                    <span>{p.name}</span>
                    <span className="text-xs text-[#697D9B] tabular-nums">
                      · {resourceTypeLabel(p.resourceType)} · 优先级 {p.priority}
                    </span>
                  </div>
                  {p.description && <div className="text-xs text-[#697D9B]">{p.description}</div>}
                  <div className="text-xs font-mono text-[#465B78] break-all">
                    条件：{JSON.stringify(p.conditions)}
                  </div>
                </div>
                {canManageRoles && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={busyId !== null}
                      onClick={() => void handleToggleAbac(p)}
                      className={btnSecondary}
                    >
                      {p.enabled ? '已启用（点击停用）' : '已停用（点击启用）'}
                    </button>
                    <button
                      type="button"
                      disabled={busyId !== null}
                      onClick={() => void handleDeleteAbac(p.id)}
                      className={btnDanger}
                    >
                      <span>删除</span>
                      <HelpTip
                        tone="caution"
                        title="注意 · 永久删除 ABAC 策略"
                        content="删除后该条动态属性访问控制策略立即失效且不可恢复，操作将记入不可篡改审计日志。"
                      />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Resource ACL Modal */}
      <NativeDialog open={aclModalOpen} onClose={() => setAclModalOpen(false)} title="新增资源级白名单 / 黑名单" maxWidthClass="max-w-lg">
        <form onSubmit={(e) => void handleCreateAcl(e)} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <Field label="资源类型 *">
              <select
                value={aclForm.resourceType}
                onChange={(e) => {
                  const nextType = e.target.value as ResourceAclResourceType;
                  const nextId =
                    nextType === 'workitem'
                      ? workItems[0]?.id || ''
                      : nextType === 'project'
                        ? projects[0]?.id || ''
                        : knowledgeDocs[0]?.id || '';
                  setAclForm({ ...aclForm, resourceType: nextType, resourceId: nextId });
                }}
                className={`${selectCls} w-full`}
              >
                <option value="workitem">工作事项</option>
                <option value="project">项目</option>
                <option value="knowledge_doc">知识库文档</option>
              </select>
            </Field>
            <Field label="规则效果 *">
              <select
                value={aclForm.effect}
                onChange={(e) => setAclForm({ ...aclForm, effect: e.target.value as ResourceAclEffect })}
                className={`${selectCls} w-full`}
              >
                <option value="allow">白名单特例放行 (ALLOW)</option>
                <option value="deny">黑名单强制拒绝 (DENY)</option>
              </select>
            </Field>
          </div>

          <Field label="选择目标资源 *">
            <select
              required
              value={aclForm.resourceId}
              onChange={(e) => setAclForm({ ...aclForm, resourceId: e.target.value })}
              className={`${selectCls} w-full`}
            >
              <option value="">请选择...</option>
              {aclForm.resourceType === 'workitem' &&
                workItems.map((w) => (
                  <option key={w.id} value={w.id}>
                    [{w.id}] {w.title}（{getConfidentialityLabel(w.confidentialityLevel)}级）
                  </option>
                ))}
              {aclForm.resourceType === 'project' &&
                projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    [{p.code}] {p.name}（{getConfidentialityLabel(p.confidentialityLevel)}级）
                  </option>
                ))}
              {aclForm.resourceType === 'knowledge_doc' &&
                knowledgeDocs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
            </select>
          </Field>

          <div className="grid grid-cols-3 gap-3">
            <Field label="主体维度">
              <select
                value={aclForm.subjectType}
                onChange={(e) => {
                  const st = e.target.value as ResourceAclSubjectType;
                  setAclForm({
                    ...aclForm,
                    subjectType: st,
                    subjectId: st === 'user' ? users[0]?.id || '' : departments[0]?.id || '',
                  });
                }}
                className={`${selectCls} w-full`}
              >
                <option value="user">指定人员</option>
                <option value="department">指定部门</option>
              </select>
            </Field>
            <Field label="选择主体 *">
              <select
                required
                value={aclForm.subjectId}
                onChange={(e) => setAclForm({ ...aclForm, subjectId: e.target.value })}
                className={`${selectCls} w-full`}
              >
                {aclForm.subjectType === 'user'
                  ? users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))
                  : departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
              </select>
            </Field>
            <Field label="访问级别">
              <select
                value={aclForm.accessLevel}
                onChange={(e) => setAclForm({ ...aclForm, accessLevel: e.target.value as ResourceAclAccessLevel })}
                className={`${selectCls} w-full`}
              >
                <option value="read">只读 (read)</option>
                <option value="write">读写 (write)</option>
              </select>
            </Field>
          </div>

          <Field label="特例事由">
            <input
              value={aclForm.reason}
              onChange={(e) => setAclForm({ ...aclForm, reason: e.target.value })}
              placeholder="例如：专项审计临时白名单 / 利益冲突隔离黑名单"
              className={inputCls}
            />
          </Field>

          <div className="flex justify-end gap-2 pt-2 border-t border-[#DCE5F2]">
            <button type="button" onClick={() => setAclModalOpen(false)} className={btnSecondary}>
              取消
            </button>
            <button type="submit" disabled={busyId !== null} className={btnPrimary}>
              保存并生效
            </button>
          </div>
        </form>
      </NativeDialog>

      {/* ABAC Policy Modal */}
      <NativeDialog open={abacModalOpen} onClose={() => setAbacModalOpen(false)} title="新建 ABAC 属性访问策略" maxWidthClass="max-w-xl">
        <form onSubmit={(e) => void handleCreateAbac(e)} className="space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="策略名称 *">
              <input
                required
                value={abacForm.name}
                onChange={(e) => setAbacForm({ ...abacForm, name: e.target.value })}
                placeholder="例如：禁止外协角色读写 P0 机密任务"
                className={inputCls}
              />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="目标资源">
                <select
                  value={abacForm.resourceType}
                  onChange={(e) => setAbacForm({ ...abacForm, resourceType: e.target.value as ResourceAclResourceType | 'all' })}
                  className={`${selectCls} w-full`}
                >
                  <option value="workitem">工作事项</option>
                  <option value="project">项目</option>
                  <option value="knowledge_doc">知识库文档</option>
                  <option value="all">全部资源</option>
                </select>
              </Field>
              <Field label="策略效果">
                <select
                  value={abacForm.effect}
                  onChange={(e) => setAbacForm({ ...abacForm, effect: e.target.value as ResourceAclEffect })}
                  className={`${selectCls} w-full`}
                >
                  <option value="deny">强制拒绝 (DENY)</option>
                  <option value="allow">属性放行 (ALLOW)</option>
                </select>
              </Field>
            </div>
          </div>

          <Field label="匹配主体角色编码（可选，多选）">
            <div className="flex flex-wrap gap-2 p-2 rounded-lg border border-[#DCE5F2] bg-[#F7FAFE]">
              {roles.map((r) => (
                <label key={r.id} className="flex items-center gap-1.5 text-xs text-[#0F2544] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={abacForm.userRoleCodes.includes(r.code)}
                    onChange={() =>
                      setAbacForm({ ...abacForm, userRoleCodes: toggleVal(abacForm.userRoleCodes, r.code) })
                    }
                  />
                  <span>{r.name}</span>
                </label>
              ))}
            </div>
          </Field>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="匹配资源密级（可选）">
              <div className="flex flex-wrap gap-3 pt-1 text-xs text-[#0F2544]">
                {(['public', 'confidential', 'top_secret'] as ConfidentialityLevel[]).map((lvl) => (
                  <label key={lvl} className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={abacForm.resourceConfidentialityIn.includes(lvl)}
                      onChange={() =>
                        setAbacForm({
                          ...abacForm,
                          resourceConfidentialityIn: toggleVal(abacForm.resourceConfidentialityIn, lvl),
                        })
                      }
                    />
                    <span>{getConfidentialityLabel(lvl)}</span>
                  </label>
                ))}
              </div>
            </Field>
            <Field label="匹配任务/项目优先级（可选）">
              <div className="flex flex-wrap gap-3 pt-1 text-xs text-[#0F2544]">
                {['P0', 'P1', 'P2', 'P3'].map((pri) => (
                  <label key={pri} className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={abacForm.resourcePrioritiesIn.includes(pri)}
                      onChange={() =>
                        setAbacForm({
                          ...abacForm,
                          resourcePrioritiesIn: toggleVal(abacForm.resourcePrioritiesIn, pri),
                        })
                      }
                    />
                    <span>{pri}</span>
                  </label>
                ))}
              </div>
            </Field>
          </div>

          <Field label="匹配资源标签（可选，逗号分隔）">
            <input
              value={abacForm.resourceTagsText}
              onChange={(e) => setAbacForm({ ...abacForm, resourceTagsText: e.target.value })}
              placeholder="例如：并购, 财务审计, 核心算法"
              className={inputCls}
            />
          </Field>

          <Field label="策略说明">
            <input
              value={abacForm.description}
              onChange={(e) => setAbacForm({ ...abacForm, description: e.target.value })}
              placeholder="简述合规背景与触发场景"
              className={inputCls}
            />
          </Field>

          <div className="flex justify-end gap-2 pt-2 border-t border-[#DCE5F2]">
            <button type="button" onClick={() => setAbacModalOpen(false)} className={btnSecondary}>
              取消
            </button>
            <button type="submit" disabled={busyId !== null} className={btnPrimary}>
              创建并启用
            </button>
          </div>
        </form>
      </NativeDialog>
    </div>
  );
}

// ============================================================================
// 3. Dual-Control Permission Change Approvals & Quarterly Access Recertification
// ============================================================================
export function ApprovalsAndRecertificationPanel({ onNotice }: { onNotice: NoticeSetter }) {
  const { users, departments, roles, currentUserId, permissions, refreshBootstrap } = useAppStore();
  const canManageRoles = permissions.includes('role:manage');

  const [settings, setSettings] = useState<RbacGovernanceSettings>({
    requireDualApprovalForHighRisk: false,
    quarterlyReviewReminderDays: 90,
  });
  const [requests, setRequests] = useState<HydratedChangeRequest[]>([]);
  const [campaigns, setCampaigns] = useState<AccessReviewCampaign[]>([]);
  const [activeCampaignId, setActiveCampaignId] = useState<string>('');
  const [activeItems, setActiveItems] = useState<AccessReviewItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Create Change Request Modal
  const [reqModalOpen, setReqModalOpen] = useState(false);
  const [reqForm, setReqForm] = useState({
    requestType: 'assign_user_roles' as PermissionChangeRequestType,
    targetUserId: users[0]?.id || '',
    roleIds: ['role-ic'] as string[],
    reason: '',
  });

  // Create Recertification Campaign Modal
  const [campModalOpen, setCampModalOpen] = useState(false);
  const [campForm, setCampForm] = useState(() => {
    const now = new Date();
    const q = `${now.getFullYear()}-Q${Math.floor(now.getMonth() / 3) + 1}`;
    return {
      title: `${q} 权限存量合规复核`,
      quarter: q,
      scopeType: 'all_privileged' as AccessReviewScopeType,
      departmentId: departments[0]?.id || '',
      dueDate: new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    };
  });

  const loadCampaignDetail = useCallback(async (cid: string) => {
    if (!cid) {
      setActiveItems([]);
      return;
    }
    try {
      const res = await apiRequest<{ campaign: AccessReviewCampaign; items: AccessReviewItem[] }>(
        `/rbac/access-reviews/${encodeURIComponent(cid)}`
      );
      setActiveItems(res.items || []);
    } catch {
      setActiveItems([]);
    }
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [setRes, reqRes, campRes] = await Promise.all([
        apiRequest<{ settings: RbacGovernanceSettings }>('/rbac/governance-settings').catch(() => ({
          settings: { requireDualApprovalForHighRisk: false, quarterlyReviewReminderDays: 90 },
        })),
        apiRequest<{ requests: HydratedChangeRequest[] }>('/rbac/change-requests'),
        apiRequest<{ campaigns: AccessReviewCampaign[] }>('/rbac/access-reviews').catch(() => ({ campaigns: [] })),
      ]);
      setSettings(setRes.settings);
      setRequests(reqRes.requests || []);
      const list = campRes.campaigns || [];
      setCampaigns(list);
      const nextCid = activeCampaignId && list.some((c) => c.id === activeCampaignId)
        ? activeCampaignId
        : list[0]?.id || '';
      setActiveCampaignId(nextCid);
      if (nextCid) await loadCampaignDetail(nextCid);
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '加载审批与权限复核数据失败' });
    } finally {
      setLoading(false);
    }
  }, [activeCampaignId, loadCampaignDetail, onNotice]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleToggleDualApproval = async () => {
    setBusyId('toggle-dual');
    try {
      const res = await apiRequest<{ settings: RbacGovernanceSettings }>('/rbac/governance-settings', {
        method: 'PATCH',
        body: { requireDualApprovalForHighRisk: !settings.requireDualApprovalForHighRisk },
      });
      setSettings(res.settings);
      onNotice({
        type: 'success',
        text: res.settings.requireDualApprovalForHighRisk
          ? '已开启「高危权限变更强制双人复核」：涉及高管/三员/绝密的角色变更须经另一名管理员审批后方可生效'
          : '已切换为灵活审批模式（仍可随时通过审批单发起双人复核）',
      });
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '更新双人复核开关失败' });
    } finally {
      setBusyId(null);
    }
  };

  const handleSubmitChangeRequest = async (e: FormEvent) => {
    e.preventDefault();
    setBusyId('submit-req');
    onNotice(null);
    try {
      await apiRequest('/rbac/change-requests', {
        method: 'POST',
        body: {
          requestType: 'assign_user_roles',
          targetUserId: reqForm.targetUserId,
          reason: reqForm.reason.trim(),
          payload: {
            userId: reqForm.targetUserId,
            roleIds: reqForm.roleIds,
          },
        },
      });
      setReqModalOpen(false);
      setReqForm((prev) => ({ ...prev, reason: '' }));
      onNotice({ type: 'success', text: '权限变更审批单已提交，等待另一名具备 role:manage 的管理员复核' });
      await loadAll();
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '提交权限变更申请失败' });
    } finally {
      setBusyId(null);
    }
  };

  const handleReviewRequest = async (id: string, decision: 'approved' | 'rejected') => {
    setBusyId(id);
    onNotice(null);
    try {
      await apiRequest(`/rbac/change-requests/${encodeURIComponent(id)}/review`, {
        method: 'POST',
        body: { decision, comment: decision === 'approved' ? '双人复核通过并执行生效' : '复核驳回' },
      });
      onNotice({
        type: 'success',
        text: decision === 'approved' ? '双人复核通过，目标权限变更已自动原子生效' : '已驳回该权限变更申请',
      });
      await Promise.all([loadAll(), refreshBootstrap()]);
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '审批操作失败' });
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateCampaign = async (e: FormEvent) => {
    e.preventDefault();
    setBusyId('create-camp');
    onNotice(null);
    try {
      const res = await apiRequest<{ campaign: AccessReviewCampaign; items: AccessReviewItem[] }>(
        '/rbac/access-reviews',
        {
          method: 'POST',
          body: {
            title: campForm.title.trim(),
            quarter: campForm.quarter.trim(),
            scopeType: campForm.scopeType,
            departmentId: campForm.scopeType === 'department' ? campForm.departmentId : null,
            dueDate: campForm.dueDate,
          },
        }
      );
      setCampModalOpen(false);
      setActiveCampaignId(res.campaign.id);
      setActiveItems(res.items || []);
      onNotice({
        type: 'success',
        text: `已发起复核计划「${res.campaign.title}」，共盘点待复核权限项 ${res.items.length} 条`,
      });
      await loadAll();
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '发起季度复核失败' });
    } finally {
      setBusyId(null);
    }
  };

  const handleDecideItem = async (itemId: string, decision: 'retained' | 'revoked') => {
    if (!activeCampaignId) return;
    setBusyId(itemId);
    onNotice(null);
    try {
      await apiRequest(
        `/rbac/access-reviews/${encodeURIComponent(activeCampaignId)}/items/${encodeURIComponent(itemId)}/decide`,
        {
          method: 'POST',
          body: { decision, comment: decision === 'revoked' ? '季度复核一键回收' : '确认业务仍需保留' },
        }
      );
      onNotice({
        type: 'success',
        text: decision === 'revoked' ? '已一键回收该权限并同步写入不可篡改审计日志' : '已确认保留该项权限',
      });
      await Promise.all([loadAll(), loadCampaignDetail(activeCampaignId), refreshBootstrap()]);
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '复核决策失败' });
    } finally {
      setBusyId(null);
    }
  };

  const activeCampaign = campaigns.find((c) => c.id === activeCampaignId) || null;

  return (
    <div className="space-y-4">
      {/* Section A: Dual-Control Governance Policy & Change Request Inbox */}
      <Card className="overflow-hidden">
        <div className="px-4 py-3 border-b border-[#DCE5F2] flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[13px] font-semibold text-[#0D306F] flex items-center gap-1.5">
              <FileCheck2 className="w-4 h-4 text-[#21569E]" />
              <span>权限变更双人复核审批流（Four-Eyes Principle）</span>
              <HelpTip terms={['Four-Eyes Principle', 'JIT']} title="双人复核审批流说明" />
            </div>
            <div className="text-xs text-[#697D9B]">
              严格禁止自申自批：提交人与复核人必须为不同账号，复核通过后系统自动原子执行权限变更并留痕
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canManageRoles && (
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => void handleToggleDualApproval()}
                className={settings.requireDualApprovalForHighRisk ? btnPrimary : btnSecondary}
              >
                <span>高危变更强制双人复核：{settings.requireDualApprovalForHighRisk ? '已开启' : '未开启'}</span>
                <HelpTip
                  invert={settings.requireDualApprovalForHighRisk}
                  tone={settings.requireDualApprovalForHighRisk ? 'info' : 'caution'}
                  title="高危权限变更双人复核开关"
                  content={
                    settings.requireDualApprovalForHighRisk
                      ? '当前已开启：高危角色与权限变更必须提交变更单并由另一名管理员复核通过后才生效；点击可关闭此强制开关。'
                      : '注意：当前未开启强制双人复核，管理员可直接变更高危权限；建议开启四眼原则强管控。'
                  }
                />
              </button>
            )}
            <button type="button" onClick={() => setReqModalOpen(true)} className={btnPrimary}>
              <Plus className="w-3.5 h-3.5" />
              <span>发起权限变更申请</span>
              <HelpTip
                invert
                title="发起双人复核权限变更单"
                content="提交成员角色或高危权限变更单，须由另一名管理员按四眼原则复核通过后自动原子生效。"
              />
            </button>
          </div>
        </div>

        {requests.length === 0 ? (
          <div className="p-5">
            <EmptyBox
              title="暂无权限变更审批单"
              desc="需要为成员申请角色变更或高危权限提权时，点击「发起权限变更申请」进入双人复核队列。"
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="bg-[#F7FAFE] border-b border-[#DCE5F2] text-xs text-[#697D9B]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">变更内容与风险等级</th>
                  <th className="px-4 py-2.5 font-medium">申请人 / 理由</th>
                  <th className="px-4 py-2.5 font-medium">状态 / 复核人</th>
                  <th className="px-4 py-2.5 font-medium text-right">双人复核操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF4FB]">
                {requests.map((r) => {
                  const isSelf = r.requesterId === currentUserId;
                  const riskLabel = r.riskLevel === 'critical' ? '极高危' : r.riskLevel === 'high' ? '高风险' : '中风险';
                  const riskColor =
                    r.riskLevel === 'critical'
                      ? 'text-rose-700 font-semibold'
                      : r.riskLevel === 'high'
                        ? 'text-amber-700 font-semibold'
                        : 'text-[#21569E]';
                  return (
                    <tr key={r.id} className="hover:bg-[#F7FAFE]">
                      <td className="px-4 py-3">
                        <div className="font-medium text-[#0F2544]">{r.title}</div>
                        <div className="text-xs mt-0.5">
                          <span className={riskColor}>[{riskLabel}]</span>{' '}
                          <span className="text-[#697D9B] font-mono">{r.id}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-[#465B78] max-w-xs">
                        <div className="font-medium text-[#0F2544]">{r.requesterName}</div>
                        <div className="mt-0.5">{r.reason}</div>
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap">
                        <div
                          className={
                            r.status === 'approved'
                              ? 'text-[#0D9478] font-medium'
                              : r.status === 'rejected'
                                ? 'text-rose-700 font-medium'
                                : r.status === 'pending'
                                  ? 'text-[#21569E] font-medium'
                                  : 'text-[#697D9B]'
                          }
                        >
                          {r.status === 'pending'
                            ? '待第二人复核'
                            : r.status === 'approved'
                              ? '已通过并生效'
                              : r.status === 'rejected'
                                ? '已驳回'
                                : '已撤回'}
                        </div>
                        {r.reviewerName && <div className="text-[#697D9B]">复核人：{r.reviewerName}</div>}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        {r.status === 'pending' && canManageRoles ? (
                          isSelf ? (
                            <span className="text-xs text-amber-700">禁止自批 · 需他人复核</span>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busyId !== null}
                                onClick={() => void handleReviewRequest(r.id, 'approved')}
                                className={btnPrimary}
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>通过生效</span>
                                <HelpTip
                                  invert
                                  title="复核通过并立即生效"
                                  content="确认权限变更或 JIT 临时提权合规无误后批准，系统将自动原子执行授权并写入审计日志。"
                                />
                              </button>
                              <button
                                type="button"
                                disabled={busyId !== null}
                                onClick={() => void handleReviewRequest(r.id, 'rejected')}
                                className={btnDanger}
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                <span>驳回</span>
                                <HelpTip
                                  tone="caution"
                                  title="注意 · 驳回权限变更申请"
                                  content="驳回后本次变更不会生效，驳回记录将永久保留在只追加审计日志中。"
                                />
                              </button>
                            </div>
                          )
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

      {/* Section B: Quarterly Access Recertification Campaigns */}
      <Card className="overflow-hidden">
        <div className="px-4 py-3 border-b border-[#DCE5F2] flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[13px] font-semibold text-[#0D306F] flex items-center gap-1.5">
              <ClipboardCheck className="w-4 h-4 text-[#21569E]" />
              <span>季度权限存量复核（Access Recertification）</span>
              <HelpTip terms={['Access Recertification']} title="季度权限存量复核说明" />
            </div>
            <div className="text-xs text-[#697D9B]">
              定期盘点高危角色、子公司子管理员、临时代理委托与特例白名单，自动标红风险项并支持一键实时回收
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" disabled={loading} onClick={() => void loadAll()} className={btnSecondary}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
            {canManageRoles && (
              <button type="button" onClick={() => setCampModalOpen(true)} className={btnPrimary}>
                <Plus className="w-3.5 h-3.5" />
                发起季度复核
              </button>
            )}
          </div>
        </div>

        {campaigns.length === 0 ? (
          <div className="p-5">
            <EmptyBox
              title="尚未发起季度权限复核计划"
              desc="点击「发起季度复核」自动扫描当前在职/停用账号的高危管理权、绝密角色、代理委托与白名单特例。"
            />
          </div>
        ) : (
          <div className="p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <select
                value={activeCampaignId}
                onChange={(e) => {
                  setActiveCampaignId(e.target.value);
                  void loadCampaignDetail(e.target.value);
                }}
                className={`${selectCls} min-w-[280px]`}
              >
                {campaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    [{c.quarter}] {c.title}（{c.status === 'completed' ? '已完成' : `待复核 ${c.stats?.pending ?? 0}`}）
                  </option>
                ))}
              </select>

              {activeCampaign?.stats && (
                <div className="flex flex-wrap items-center gap-4 text-xs text-[#465B78] tabular-nums">
                  <span>总计 {activeCampaign.stats.total} 项</span>
                  <span className="text-[#21569E] font-medium">待处理 {activeCampaign.stats.pending}</span>
                  <span className="text-[#0D9478] font-medium">已保留 {activeCampaign.stats.retained}</span>
                  <span className="text-rose-700 font-medium">已回收 {activeCampaign.stats.revoked}</span>
                  <span>截止 {activeCampaign.dueDate}</span>
                </div>
              )}
            </div>

            {activeItems.length === 0 ? (
              <EmptyBox title="该复核计划下无待盘点条目" />
            ) : (
              <div className="overflow-x-auto border border-[#DCE5F2] rounded-lg">
                <table className="w-full text-left text-[13px]">
                  <thead className="bg-[#F7FAFE] border-b border-[#DCE5F2] text-xs text-[#697D9B]">
                    <tr>
                      <th className="px-3.5 py-2 font-medium">成员与部门</th>
                      <th className="px-3.5 py-2 font-medium">待复核权限项</th>
                      <th className="px-3.5 py-2 font-medium">自动风险标签</th>
                      <th className="px-3.5 py-2 font-medium">复核结论</th>
                      <th className="px-3.5 py-2 font-medium text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF4FB]">
                    {activeItems.map((it) => (
                      <tr key={it.id} className="hover:bg-[#F7FAFE]">
                        <td className="px-3.5 py-2.5 whitespace-nowrap">
                          <div className="font-medium text-[#0F2544]">{it.userName}</div>
                          <div className="text-xs text-[#697D9B]">{it.departmentName}</div>
                        </td>
                        <td className="px-3.5 py-2.5 text-xs text-[#0F2544] max-w-md">{it.targetLabel}</td>
                        <td className="px-3.5 py-2.5 text-xs text-rose-700">
                          {it.riskFlags.length > 0 ? it.riskFlags.join(' · ') : '常规项'}
                        </td>
                        <td className="px-3.5 py-2.5 text-xs whitespace-nowrap">
                          {it.decision === 'pending' ? (
                            <span className="text-[#21569E] font-medium">待复核</span>
                          ) : it.decision === 'retained' ? (
                            <span className="text-[#0D9478] font-medium">确认保留</span>
                          ) : (
                            <span className="text-rose-700 font-medium">
                              已回收{it.revokedExecuted ? '（已执行）' : ''}
                            </span>
                          )}
                        </td>
                        <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                          {it.decision === 'pending' && canManageRoles ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busyId !== null}
                                onClick={() => void handleDecideItem(it.id, 'retained')}
                                className={btnSecondary}
                              >
                                确认保留
                              </button>
                              <button
                                type="button"
                                disabled={busyId !== null}
                                onClick={() => void handleDecideItem(it.id, 'revoked')}
                                className={btnDanger}
                              >
                                <span>一键回收</span>
                                <HelpTip
                                  tone="caution"
                                  title="注意 · 一键立即回收权限"
                                  content="将立刻从目标成员名下收回此项高危角色、代理委托、子管理员或资源白名单并记入审计日志。"
                                />
                              </button>
                            </div>
                          ) : (
                            <span className="text-xs text-[#697D9B]">{it.reviewerName || '—'}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Change Request Modal */}
      <NativeDialog open={reqModalOpen} onClose={() => setReqModalOpen(false)} title="发起权限变更双人审批单" maxWidthClass="max-w-lg">
        <form onSubmit={(e) => void handleSubmitChangeRequest(e)} className="space-y-3.5">
          <Field label="目标成员 *">
            <select
              required
              value={reqForm.targetUserId}
              onChange={(e) => setReqForm({ ...reqForm, targetUserId: e.target.value })}
              className={`${selectCls} w-full`}
            >
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}（{u.title}）
                </option>
              ))}
            </select>
          </Field>
          <Field label="拟变更目标角色集合（多选）*">
            <div className="max-h-40 overflow-y-auto p-2.5 rounded-lg border border-[#DCE5F2] bg-[#F7FAFE] grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {roles.map((r) => (
                <label key={r.id} className="flex items-center gap-2 text-xs text-[#0F2544] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={reqForm.roleIds.includes(r.id)}
                    onChange={() =>
                      setReqForm({
                        ...reqForm,
                        roleIds: reqForm.roleIds.includes(r.id)
                          ? reqForm.roleIds.filter((x) => x !== r.id)
                          : [...reqForm.roleIds, r.id],
                      })
                    }
                  />
                  <span>{r.name}</span>
                </label>
              ))}
            </div>
          </Field>
          <Field label="变更事由与合规依据 *">
            <input
              required
              minLength={2}
              value={reqForm.reason}
              onChange={(e) => setReqForm({ ...reqForm, reason: e.target.value })}
              placeholder="例如：因年终财务审计专项，申请临时叠加独立安全审计员角色"
              className={inputCls}
            />
          </Field>
          <div className="flex justify-end gap-2 pt-2 border-t border-[#DCE5F2]">
            <button type="button" onClick={() => setReqModalOpen(false)} className={btnSecondary}>
              取消
            </button>
            <button type="submit" disabled={busyId !== null || reqForm.roleIds.length === 0} className={btnPrimary}>
              提交双人复核
            </button>
          </div>
        </form>
      </NativeDialog>

      {/* Create Access Review Campaign Modal */}
      <NativeDialog open={campModalOpen} onClose={() => setCampModalOpen(false)} title="发起季度权限存量复核计划" maxWidthClass="max-w-lg">
        <form onSubmit={(e) => void handleCreateCampaign(e)} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <Field label="复核计划名称 *">
              <input
                required
                value={campForm.title}
                onChange={(e) => setCampForm({ ...campForm, title: e.target.value })}
                className={inputCls}
              />
            </Field>
            <Field label="季度编号 *">
              <input
                required
                value={campForm.quarter}
                onChange={(e) => setCampForm({ ...campForm, quarter: e.target.value })}
                placeholder="2026-Q4"
                className={inputCls}
              />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="盘点范围">
              <select
                value={campForm.scopeType}
                onChange={(e) => setCampForm({ ...campForm, scopeType: e.target.value as AccessReviewScopeType })}
                className={`${selectCls} w-full`}
              >
                <option value="all_privileged">高危与特权项（高管/三员/绝密/全企业/子管理员/代理/白名单）</option>
                <option value="all_users">全企业全部成员存量权限</option>
                <option value="department">指定部门及下级子树</option>
              </select>
            </Field>
            <Field label="复核截止日期">
              <input
                type="date"
                required
                value={campForm.dueDate}
                onChange={(e) => setCampForm({ ...campForm, dueDate: e.target.value })}
                className={inputCls}
              />
            </Field>
          </div>
          {campForm.scopeType === 'department' && (
            <Field label="目标部门">
              <select
                value={campForm.departmentId}
                onChange={(e) => setCampForm({ ...campForm, departmentId: e.target.value })}
                className={`${selectCls} w-full`}
              >
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <div className="flex justify-end gap-2 pt-2 border-t border-[#DCE5F2]">
            <button type="button" onClick={() => setCampModalOpen(false)} className={btnSecondary}>
              取消
            </button>
            <button type="submit" disabled={busyId !== null} className={btnPrimary}>
              生成存量复核清单
            </button>
          </div>
        </form>
      </NativeDialog>
    </div>
  );
}

// ============================================================================
// 4. Separation of Duties (SoD) Mutual-Exclusion Rules Panel
// ============================================================================
const SOD_PERMISSION_OPTIONS: ReadonlyArray<{ code: string; label: string }> = [
  { code: 'org:manage', label: '组织架构管理 (org:manage)' },
  { code: 'role:manage', label: '角色与授权管理 (role:manage)' },
  { code: 'audit:read', label: '审计日志查看 (audit:read)' },
  { code: 'workitem:write', label: '任务创建与编辑 (workitem:write)' },
  { code: 'workitem:accept', label: '任务验收终审 (workitem:accept)' },
  { code: 'workflow:approve', label: '流程审批 (workflow:approve)' },
  { code: 'connector:manage', label: '外部连接器配置 (connector:manage)' },
  { code: 'data:export', label: '数据导出 (data:export)' },
  { code: 'agent:execute_high_risk', label: '高风险智能体审批 (agent:execute_high_risk)' },
];

export function SodRulesManagementPanel({ onNotice }: { onNotice: NoticeSetter }) {
  const { roles, permissions } = useAppStore();
  const canManageRoles = permissions.includes('role:manage');

  const [rules, setRules] = useState<SodConflictRule[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const [form, setForm] = useState({
    name: '',
    description: '',
    ruleType: 'role_pair' as SodRuleType,
    leftValue: roles[0]?.code || '',
    rightValue: roles[1]?.code || roles[0]?.code || '',
  });

  const loadRules = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ rules: SodConflictRule[] }>('/rbac/sod-rules');
      setRules(res.rules || []);
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '加载角色互斥规则失败' });
    } finally {
      setLoading(false);
    }
  }, [onNotice]);

  useEffect(() => {
    void loadRules();
  }, [loadRules]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || !form.leftValue || !form.rightValue) return;
    setBusyId('create');
    onNotice(null);
    try {
      await apiRequest('/rbac/sod-rules', {
        method: 'POST',
        body: {
          name: form.name.trim(),
          description: form.description.trim(),
          ruleType: form.ruleType,
          leftValue: form.leftValue,
          rightValue: form.rightValue,
          enabled: true,
        },
      });
      setCreateOpen(false);
      setForm({
        name: '',
        description: '',
        ruleType: 'role_pair',
        leftValue: roles[0]?.code || '',
        rightValue: roles[1]?.code || roles[0]?.code || '',
      });
      onNotice({ type: 'success', text: 'SoD 职责分离互斥规则已创建并立即生效，覆盖直授、变更单与代理委托' });
      await loadRules();
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '创建 SoD 互斥规则失败' });
    } finally {
      setBusyId(null);
    }
  };

  const handleToggle = async (r: SodConflictRule) => {
    setBusyId(r.id);
    onNotice(null);
    try {
      await apiRequest(`/rbac/sod-rules/${encodeURIComponent(r.id)}`, {
        method: 'PATCH',
        body: { enabled: !r.enabled },
      });
      onNotice({ type: 'success', text: `已${r.enabled ? '停用' : '启用'}互斥规则「${r.name}」` });
      await loadRules();
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '切换互斥规则状态失败' });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (r: SodConflictRule) => {
    setBusyId(r.id);
    onNotice(null);
    try {
      await apiRequest(`/rbac/sod-rules/${encodeURIComponent(r.id)}`, { method: 'DELETE' });
      onNotice({ type: 'success', text: `已删除自定义互斥规则「${r.name}」` });
      await loadRules();
    } catch (err) {
      onNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '删除互斥规则失败' });
    } finally {
      setBusyId(null);
    }
  };

  const formatTarget = (ruleType: SodRuleType, target: string) => {
    if (ruleType === 'role_pair') {
      const matched = roles.find((r) => r.code === target || r.id === target);
      return matched ? `${matched.name} (${matched.code})` : target;
    }
    const matched = SOD_PERMISSION_OPTIONS.find((p) => p.code === target);
    return matched ? matched.label : target;
  };

  return (
    <div className="space-y-4">
      <Card className="overflow-hidden">
        <div className="px-4 py-3 border-b border-[#DCE5F2] flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[13px] font-semibold text-[#0D306F] flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4 text-[#21569E]" />
              <span>职责分离与角色互斥规则（SoD 硬拦截）</span>
              <HelpTip terms={['SoD']} title="职责分离（SoD）互斥规则说明" />
            </div>
            <div className="text-xs text-[#697D9B]">
              内置等保三员分立互斥（系统管理 ⊥ 安全保密 ⊥ 安全审计），支持自定义角色对/权限对互斥；在直授角色、变更单提审、代理委托 4 条入口实时硬拦截（HTTP 409）
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" disabled={loading} onClick={() => void loadRules()} className={btnSecondary}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
            {canManageRoles && (
              <button
                type="button"
                onClick={() => {
                  setForm({
                    name: '',
                    description: '',
                    ruleType: 'role_pair',
                    leftValue: roles[0]?.code || '',
                    rightValue: roles[1]?.code || roles[0]?.code || '',
                  });
                  setCreateOpen(true);
                }}
                className={btnPrimary}
              >
                <Plus className="w-3.5 h-3.5" />
                新建自定义互斥规则
              </button>
            )}
          </div>
        </div>

        {rules.length === 0 ? (
          <div className="p-6">
            <EmptyBox title="暂无互斥规则" desc="点击右上角「新建自定义互斥规则」配置角色或权限冲突约束。" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="bg-[#F7FAFE] border-b border-[#DCE5F2] text-xs text-[#697D9B]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">规则名称与说明</th>
                  <th className="px-4 py-2.5 font-medium">互斥维度</th>
                  <th className="px-4 py-2.5 font-medium">冲突双方（严禁同时持有）</th>
                  <th className="px-4 py-2.5 font-medium">来源与状态</th>
                  <th className="px-4 py-2.5 font-medium text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF4FB]">
                {rules.map((r) => (
                  <tr key={r.id} className="hover:bg-[#F7FAFE]">
                    <td className="px-4 py-3">
                      <div className="font-medium text-[#0F2544]">{r.name}</div>
                      {r.description && <div className="text-xs text-[#697D9B] mt-0.5">{r.description}</div>}
                    </td>
                    <td className="px-4 py-3 text-xs text-[#465B78] whitespace-nowrap">
                      {r.ruleType === 'role_pair' ? '角色对互斥' : '权限对互斥'}
                    </td>
                    <td className="px-4 py-3 text-xs font-mono text-[#0D306F]">
                      {formatTarget(r.ruleType, r.leftValue)} <span className="text-rose-700 font-bold">⊥</span>{' '}
                      {formatTarget(r.ruleType, r.rightValue)}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-xs">
                      <span className={r.enabled ? 'text-[#0D9478] font-medium' : 'text-[#697D9B]'}>
                        {r.enabled ? '强制拦截中' : '已停用'}
                      </span>
                      <span className="text-[#697D9B] ml-1.5">· {r.isSystem ? '内置基线' : '自定义'}</span>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {canManageRoles ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busyId !== null}
                            onClick={() => void handleToggle(r)}
                            className={btnSecondary}
                          >
                            <span>{r.enabled ? '停用' : '启用'}</span>
                            <HelpTip
                              tone={r.enabled ? 'caution' : 'info'}
                              title={r.enabled ? '注意 · 停用互斥拦截规则' : '启用互斥拦截规则'}
                              content={
                                r.enabled
                                  ? '停用后系统将不再拦截该角色/权限组合的兼任冲突，请确认满足内控合规要求。'
                                  : '启用后将在直授角色、变更单、代理委托与 JIT 提权全入口强制拦截冲突。'
                              }
                            />
                          </button>
                          {!r.isSystem && (
                            <button
                              type="button"
                              disabled={busyId !== null}
                              onClick={() => void handleDelete(r)}
                              className={btnDanger}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>删除</span>
                              <HelpTip
                                tone="caution"
                                title="注意 · 删除自定义互斥规则"
                                content="永久删除此条自定义 SoD 冲突规则，操作不可恢复并记入审计日志。"
                              />
                            </button>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-[#697D9B]">{r.isSystem ? '系统保护' : '—'}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <NativeDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建自定义 SoD 互斥规则"
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={(e) => void handleCreate(e)} className="space-y-3.5">
          <Field label="规则名称 *">
            <input
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="例如：采购经办与财务复核互斥"
              className={inputCls}
            />
          </Field>
          <Field label="互斥维度">
            <select
              value={form.ruleType}
              onChange={(e) => {
                const nextType = e.target.value as SodRuleType;
                setForm({
                  ...form,
                  ruleType: nextType,
                  leftValue: nextType === 'role_pair' ? roles[0]?.code || '' : 'workitem:write',
                  rightValue: nextType === 'role_pair' ? roles[1]?.code || '' : 'workitem:accept',
                });
              }}
              className={`${selectCls} w-full`}
            >
              <option value="role_pair">角色对互斥（禁止同一人同时拥有两个指定角色）</option>
              <option value="permission_pair">权限对互斥（禁止同一人通过任意多角色叠加同时获得两项权限）</option>
            </select>
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="互斥项 A *">
              <select
                required
                value={form.leftValue}
                onChange={(e) => setForm({ ...form, leftValue: e.target.value })}
                className={`${selectCls} w-full`}
              >
                {form.ruleType === 'role_pair'
                  ? roles.map((r) => (
                      <option key={r.id} value={r.code}>
                        {r.name} ({r.code})
                      </option>
                    ))
                  : SOD_PERMISSION_OPTIONS.map((p) => (
                      <option key={p.code} value={p.code}>
                        {p.label}
                      </option>
                    ))}
              </select>
            </Field>
            <Field label="互斥项 B *">
              <select
                required
                value={form.rightValue}
                onChange={(e) => setForm({ ...form, rightValue: e.target.value })}
                className={`${selectCls} w-full`}
              >
                {form.ruleType === 'role_pair'
                  ? roles.map((r) => (
                      <option key={r.id} value={r.code}>
                        {r.name} ({r.code})
                      </option>
                    ))
                  : SOD_PERMISSION_OPTIONS.map((p) => (
                      <option key={p.code} value={p.code}>
                        {p.label}
                      </option>
                    ))}
              </select>
            </Field>
          </div>
          <Field label="合规说明">
            <input
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="例如：满足内控审计要求，制单人与验收复核人必须分离"
              className={inputCls}
            />
          </Field>
          <div className="flex justify-end gap-2 pt-2 border-t border-[#DCE5F2]">
            <button type="button" onClick={() => setCreateOpen(false)} className={btnSecondary}>
              取消
            </button>
            <button type="submit" disabled={busyId !== null} className={btnPrimary}>
              保存并启用硬拦截
            </button>
          </div>
        </form>
      </NativeDialog>
    </div>
  );
}


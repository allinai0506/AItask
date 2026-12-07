import { Clock, RefreshCw, Send, ShieldAlert } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  PermissionChangeRequest,
  ResourceAclAccessLevel,
  ResourceAclResourceType,
} from '../../types/domain';
import { NativeDialog } from './NativeDialog';
import { btnPrimary, btnSecondary, Field, HelpTip, inputCls, NoticeBar, selectCls } from './ui';

interface JitAccessModalProps {
  open: boolean;
  onClose: () => void;
  defaultMode?: 'resource' | 'role';
  defaultResourceType?: ResourceAclResourceType;
  defaultResourceId?: string;
}

const DURATION_OPTIONS: ReadonlyArray<{ hours: number; label: string; hint: string }> = [
  { hours: 24, label: '24 小时', hint: '次日自动回收' },
  { hours: 72, label: '3 天', hint: '72h 自动回收' },
  { hours: 168, label: '7 天', hint: '到期自动回收' },
];

export function JitAccessModal({
  open,
  onClose,
  defaultMode = 'resource',
  defaultResourceType = 'workitem',
  defaultResourceId = '',
}: JitAccessModalProps) {
  const workItems = useAppStore((s) => s.workItems);
  const projects = useAppStore((s) => s.projects);
  const roles = useAppStore((s) => s.roles);
  const departments = useAppStore((s) => s.departments);
  const currentUserId = useAppStore((s) => s.currentUserId);
  const users = useAppStore((s) => s.users);

  const [mode, setMode] = useState<'resource' | 'role'>(defaultMode);
  const [resourceType, setResourceType] = useState<ResourceAclResourceType>(defaultResourceType);
  const [resourceId, setResourceId] = useState<string>(defaultResourceId);
  const [accessLevel, setAccessLevel] = useState<ResourceAclAccessLevel>('read');
  const [roleId, setRoleId] = useState<string>('');
  const [scopeDepartmentIds, setScopeDepartmentIds] = useState<string[]>([]);
  const [durationHours, setDurationHours] = useState<number>(24);
  const [reason, setReason] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [myRequests, setMyRequests] = useState<PermissionChangeRequest[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const currentUser = useMemo(
    () => users.find((u) => u.id === currentUserId) || null,
    [users, currentUserId]
  );

  // Exclude EXECUTIVE and 3-officer governance roles (backend also hard-blocks them)
  const requestableRoles = useMemo(
    () =>
      roles.filter((r) => {
        if (r.code === 'EXECUTIVE') return false;
        const perms = r.permissions || [];
        if (perms.includes('org:manage') || perms.includes('role:manage') || perms.includes('audit:read')) {
          return false;
        }
        return true;
      }),
    [roles]
  );

  const loadMyRequests = useCallback(async () => {
    if (!open) return;
    setLoadingHistory(true);
    try {
      const res = await apiRequest<{ requests: PermissionChangeRequest[] }>('/rbac/change-requests');
      const mine = (res.requests || []).filter(
        (r) => r.requesterId === currentUserId || r.id.startsWith('jit-')
      );
      setMyRequests(mine.slice(0, 8));
    } catch {
      // Ignore history load errors for users without visibility
    } finally {
      setLoadingHistory(false);
    }
  }, [open, currentUserId]);

  useEffect(() => {
    if (!open) return;
    setMode(defaultMode);
    setResourceType(defaultResourceType);
    if (defaultResourceId) {
      setResourceId(defaultResourceId);
    } else if (defaultResourceType === 'workitem') {
      setResourceId(workItems[0]?.id || '');
    } else if (defaultResourceType === 'project') {
      setResourceId(projects[0]?.id || '');
    } else {
      setResourceId('');
    }
    if (!roleId && requestableRoles[0]) {
      setRoleId(requestableRoles[0].id);
    }
    setNotice(null);
    void loadMyRequests();
  }, [open, defaultMode, defaultResourceType, defaultResourceId, workItems, projects, requestableRoles, roleId, loadMyRequests]);

  const handleResourceTypeChange = (next: ResourceAclResourceType) => {
    setResourceType(next);
    if (next === 'workitem') setResourceId(workItems[0]?.id || '');
    else if (next === 'project') setResourceId(projects[0]?.id || '');
    else setResourceId('');
  };

  const toggleScopeDept = (deptId: string) => {
    setScopeDepartmentIds((prev) =>
      prev.includes(deptId) ? prev.filter((id) => id !== deptId) : [...prev, deptId]
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setSubmitting(true);
    try {
      const payload =
        mode === 'resource'
          ? {
              mode: 'resource',
              resourceType,
              resourceId: resourceId.trim(),
              accessLevel,
              durationHours,
              reason: reason.trim(),
            }
          : {
              mode: 'role',
              roleId,
              scopeDepartmentIds,
              durationHours,
              reason: reason.trim(),
            };
      const res = await apiRequest<{ request: PermissionChangeRequest; expiresAt: string }>(
        '/rbac/jit-requests',
        {
          method: 'POST',
          body: payload,
        }
      );
      setReason('');
      setNotice({
        type: 'success',
        text: `JIT 临时提权申请已提交（编号 ${res.request.id}），审批通过后自动生效并于 ${res.expiresAt.slice(0, 16).replace('T', ' ')} 自动回收`,
      });
      await loadMyRequests();
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof ApiRequestError ? err.message : '提交 JIT 临时提权申请失败',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const statusText = (status: PermissionChangeRequest['status']) => {
    if (status === 'pending') return { label: '待管理员审批', cls: 'text-amber-700 font-medium' };
    if (status === 'approved') return { label: '已通过生效', cls: 'text-[#0D9478] font-medium' };
    if (status === 'rejected') return { label: '已驳回', cls: 'text-red-700 font-medium' };
    return { label: '已撤回', cls: 'text-[#697D9B]' };
  };

  return (
    <NativeDialog
      open={open}
      onClose={onClose}
      title="JIT 临时提权自助申请"
      maxWidthClass="max-w-2xl"
    >
      <div className="space-y-4">
        <div className="relative p-3 pr-9 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] flex items-start gap-2.5 text-xs text-[#465B78]">
          <ShieldAlert className="w-4 h-4 text-[#21569E] shrink-0 mt-0.5" />
          <div className="leading-relaxed">
            业务侧按需申请临时权限（JIT：24h / 3天 / 7天），自动接入双人复核审批流，审批通过后限时生效、到期自动回收；严禁通过自助通道申请高管或三员治理角色，且受角色互斥规则（SoD）实时校验。
          </div>
          <HelpTip
            terms={['JIT', 'SoD']}
            title="JIT 临时提权与 SoD 校验说明"
            className="absolute top-2.5 right-2.5"
          />
        </div>

        <NoticeBar notice={notice} onClose={() => setNotice(null)} />

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#E8EFF8] border border-[#D4E1F2]">
              <button
                type="button"
                onClick={() => setMode('resource')}
                className={`px-3 py-1.5 rounded-md text-xs transition-colors cursor-pointer ${
                  mode === 'resource'
                    ? 'bg-white text-[#0D306F] font-semibold shadow-2xs'
                    : 'text-[#465B78] hover:text-[#0F2544] font-medium'
                }`}
              >
                按单条资源提权（任务 / 项目 / 文档）
              </button>
              <button
                type="button"
                onClick={() => setMode('role')}
                className={`px-3 py-1.5 rounded-md text-xs transition-colors cursor-pointer ${
                  mode === 'role'
                    ? 'bg-white text-[#0D306F] font-semibold shadow-2xs'
                    : 'text-[#465B78] hover:text-[#0F2544] font-medium'
                }`}
              >
                申请临时业务角色
              </button>
            </div>
            {currentUser && (
              <span className="text-xs text-[#697D9B]">
                申请人：{currentUser.name}
              </span>
            )}
          </div>

          {mode === 'resource' ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Field label="资源类型 *">
                <select
                  value={resourceType}
                  onChange={(e) => handleResourceTypeChange(e.target.value as ResourceAclResourceType)}
                  className={`${selectCls} w-full`}
                >
                  <option value="workitem">工作事项 (workitem)</option>
                  <option value="project">项目 (project)</option>
                  <option value="knowledge_doc">知识文档 (knowledge_doc)</option>
                </select>
              </Field>
              <Field label="申请级别 *">
                <select
                  value={accessLevel}
                  onChange={(e) => setAccessLevel(e.target.value as ResourceAclAccessLevel)}
                  className={`${selectCls} w-full`}
                >
                  <option value="read">临时只读 (read)</option>
                  <option value="write">临时读写 (write)</option>
                </select>
              </Field>
              <Field label="目标资源 ID *">
                {resourceType === 'workitem' && workItems.length > 0 ? (
                  <select
                    required
                    value={resourceId}
                    onChange={(e) => setResourceId(e.target.value)}
                    className={`${selectCls} w-full`}
                  >
                    <option value="">选择或手填工作事项...</option>
                    {workItems.slice(0, 60).map((w) => (
                      <option key={w.id} value={w.id}>
                        [{w.id}] {w.title}
                      </option>
                    ))}
                  </select>
                ) : resourceType === 'project' && projects.length > 0 ? (
                  <select
                    required
                    value={resourceId}
                    onChange={(e) => setResourceId(e.target.value)}
                    className={`${selectCls} w-full`}
                  >
                    <option value="">选择目标项目...</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        [{p.code}] {p.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    required
                    value={resourceId}
                    onChange={(e) => setResourceId(e.target.value)}
                    placeholder="输入文档 ID，如 doc-xxx"
                    className={inputCls}
                  />
                )}
              </Field>
            </div>
          ) : (
            <div className="space-y-3">
              <Field label="申请临时业务角色 *">
                <select
                  required
                  value={roleId}
                  onChange={(e) => setRoleId(e.target.value)}
                  className={`${selectCls} w-full`}
                >
                  <option value="">选择目标业务角色...</option>
                  {requestableRoles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}（{r.code}）
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="限定管辖部门作用域（可选，不选则沿用角色默认范围）">
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto p-2 rounded-lg border border-[#DCE5F2] bg-[#F7FAFE]">
                  {departments.map((d) => {
                    const checked = scopeDepartmentIds.includes(d.id);
                    return (
                      <label
                        key={d.id}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs border cursor-pointer transition-colors ${
                          checked
                            ? 'bg-[#EEF4FB] border-[#21569E] text-[#0D306F] font-medium'
                            : 'bg-white border-[#DCE5F2] text-[#465B78] hover:border-[#87B0DF]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleScopeDept(d.id)}
                          className="accent-[#21569E]"
                        />
                        {d.name}
                      </label>
                    );
                  })}
                </div>
              </Field>
            </div>
          )}

          <div className="space-y-1.5">
            <span className="text-xs font-medium text-[#0D306F] block">有效时长（到期自动回收）*</span>
            <div className="grid grid-cols-3 gap-2">
              {DURATION_OPTIONS.map((opt) => {
                const active = durationHours === opt.hours;
                return (
                  <button
                    key={opt.hours}
                    type="button"
                    onClick={() => setDurationHours(opt.hours)}
                    className={`px-3 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#EEF4FB] border-[#21569E] text-[#0D306F]'
                        : 'bg-white border-[#DCE5F2] text-[#465B78] hover:bg-[#F7FAFE]'
                    }`}
                  >
                    <div className="text-[13px] font-semibold tabular-nums flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-[#21569E]" />
                      {opt.label}
                    </div>
                    <div className="text-xs text-[#697D9B] mt-0.5">{opt.hint}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <Field label="业务申请理由 *">
            <input
              required
              minLength={2}
              maxLength={300}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="例如：参与华东大客户季度复盘专项，需临时查阅目标项目台账 24 小时"
              className={inputCls}
            />
          </Field>

          <div className="flex justify-end gap-2 pt-2 border-t border-[#DCE5F2]">
            <button type="button" onClick={onClose} className={btnSecondary}>
              关闭
            </button>
            <button type="submit" disabled={submitting} className={btnPrimary}>
              <Send className="w-3.5 h-3.5" />
              <span>{submitting ? '提交中...' : '发起 JIT 审批申请'}</span>
              <HelpTip
                invert
                title="提交 JIT 临时提权单"
                content="申请将进入双人复核审批队列，管理员通过后即时生效并在到期时自动回收，全流程留痕审计。"
              />
            </button>
          </div>
        </form>

        {/* My recent JIT requests */}
        <div className="pt-3 border-t border-[#DCE5F2] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#0D306F]">我最近的临时提权申请</span>
            <button
              type="button"
              disabled={loadingHistory}
              onClick={() => void loadMyRequests()}
              className="inline-flex items-center gap-1 text-xs text-[#21569E] hover:underline cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${loadingHistory ? 'animate-spin' : ''}`} />
              刷新进度
            </button>
          </div>
          {myRequests.length === 0 ? (
            <div className="text-xs text-[#697D9B] py-2">暂无临时提权申请记录。</div>
          ) : (
            <div className="divide-y divide-[#EEF4FB] border border-[#DCE5F2] rounded-lg max-h-44 overflow-y-auto text-xs">
              {myRequests.map((req) => {
                const st = statusText(req.status);
                return (
                  <div key={req.id} className="px-3 py-2 flex items-start justify-between gap-3 bg-white">
                    <div className="min-w-0">
                      <div className="font-medium text-[#0F2544] truncate">{req.title}</div>
                      <div className="text-[#697D9B] mt-0.5 tabular-nums">
                        {req.createdAt.slice(0, 16).replace('T', ' ')}
                        {req.reviewComment ? ` · 审批意见：${req.reviewComment}` : ''}
                      </div>
                    </div>
                    <span className={`shrink-0 ${st.cls}`}>{st.label}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </NativeDialog>
  );
}

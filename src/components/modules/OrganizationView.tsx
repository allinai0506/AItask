import { Building2, Download, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { FormEvent, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { downloadCsvFile } from '../../utils/exportData';
import { btnDanger, btnPrimary, btnSecondary, Card, Field, inputCls, SectionHeader, selectCls, TabStrip } from '../shared/ui';
import { DirectorySyncAndSsoPanel } from './DirectorySyncAndSsoPanel';

export type OrgTab = 'members' | 'departments' | 'roles' | 'audit' | 'directory_sync';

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
    auditIntegrity,
    permissions,
    busyAction,
    assignUserRole,
    createDepartment,
    deleteDepartment,
    createUser,
    deleteUser,
    verifyAuditIntegrity,
  } = useAppStore();

  const canManage = permissions.includes('org:manage');
  const [internalTab, setInternalTab] = useState<OrgTab>('members');
  const tab = controlledTab ?? internalTab;
  const setTab = (next: OrgTab) => {
    setInternalTab(next);
    onTabChange?.(next);
  };
  const [deptName, setDeptName] = useState('');
  const [deptCode, setDeptCode] = useState('');
  const [userForm, setUserForm] = useState({ name: '', email: '', title: '', departmentId: departments[0]?.id || '', roleId: roles[0]?.id || '' });

  const handleCreateDept = async (e: FormEvent) => {
    e.preventDefault();
    if (!deptName.trim()) return;
    await createDepartment({ name: deptName.trim(), code: deptCode.trim() || `DEPT-${Date.now().toString().slice(-4)}`, description: '' });
    setDeptName('');
    setDeptCode('');
  };

  const handleCreateUser = async (e: FormEvent) => {
    e.preventDefault();
    if (!userForm.name.trim() || !userForm.email.trim()) return;
    await createUser({
      name: userForm.name.trim(),
      email: userForm.email.trim(),
      title: userForm.title.trim() || '成员',
      departmentId: userForm.departmentId || departments[0]?.id || '',
      roleId: userForm.roleId || roles[0]?.id || '',
    });
    setUserForm({ ...userForm, name: '', email: '', title: '' });
  };

  return (
    <div className="space-y-4">
      {!embedded && (
        <Card className="p-4 space-y-3">
          <SectionHeader
            title="组织权限与审计中心"
            subtitle={`${organization.name} · 成员 ${users.length} 人 · 部门 ${departments.length} 个 · 审计记录 ${events.length} 条`}
            icon={<Building2 className="w-5 h-5 text-blue-700 shrink-0" />}
          />
          <TabStrip
            active={tab}
            onChange={setTab}
            tabs={[
              { id: 'members', label: '成员与角色', count: users.length },
              { id: 'departments', label: '部门架构', count: departments.length },
              { id: 'roles', label: 'RBAC 角色矩阵', count: roles.length },
              { id: 'audit', label: '只追加审计日志', count: events.length },
              { id: 'directory_sync', label: '目录同步与 SSO' },
            ]}
          />
        </Card>
      )}

      {tab === 'members' && (
        <div className="space-y-4">
          {canManage && (
            <Card className="p-4">
              <form onSubmit={(e) => void handleCreateUser(e)} className="grid grid-cols-1 md:grid-cols-6 gap-2.5 items-end">
                <Field label="姓名"><input required value={userForm.name} onChange={(e) => setUserForm({ ...userForm, name: e.target.value })} className={inputCls} /></Field>
                <Field label="邮箱"><input required type="email" value={userForm.email} onChange={(e) => setUserForm({ ...userForm, email: e.target.value })} className={inputCls} /></Field>
                <Field label="职务"><input value={userForm.title} onChange={(e) => setUserForm({ ...userForm, title: e.target.value })} className={inputCls} /></Field>
                <Field label="部门">
                  <select value={userForm.departmentId} onChange={(e) => setUserForm({ ...userForm, departmentId: e.target.value })} className={`${selectCls} w-full`}>
                    {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </Field>
                <Field label="角色">
                  <select value={userForm.roleId} onChange={(e) => setUserForm({ ...userForm, roleId: e.target.value })} className={`${selectCls} w-full`}>
                    {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </Field>
                <button type="submit" disabled={busyAction !== null} className={btnPrimary}><Plus className="w-4 h-4" />新增成员</button>
              </form>
            </Card>
          )}
          <Card className="divide-y divide-slate-200 text-[13px]">
            {users.map((u) => (
              <div key={u.id} className="p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-slate-900">{u.name} <span className="text-xs font-normal text-slate-500">· {u.title}</span></div>
                  <div className="text-xs text-slate-500">{u.email} · {departments.find((d) => d.id === u.departmentId)?.name || '未分配部门'}</div>
                </div>
                <div className="flex items-center gap-2">
                  {canManage ? (
                    <>
                      <select value={u.roleId} onChange={(e) => void assignUserRole(u.id, e.target.value)} className={selectCls}>
                        {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                      </select>
                      <button type="button" onClick={() => void deleteUser(u.id)} className={btnDanger}><Trash2 className="w-3.5 h-3.5" /></button>
                    </>
                  ) : (
                    <span className="text-xs text-slate-600">{roles.find((r) => r.id === u.roleId)?.name}</span>
                  )}
                </div>
              </div>
            ))}
          </Card>
        </div>
      )}

      {tab === 'departments' && (
        <div className="space-y-4">
          {canManage && (
            <Card className="p-4">
              <form onSubmit={(e) => void handleCreateDept(e)} className="flex flex-wrap gap-2 items-end">
                <Field label="部门名称"><input required value={deptName} onChange={(e) => setDeptName(e.target.value)} className={inputCls} /></Field>
                <Field label="编码"><input value={deptCode} onChange={(e) => setDeptCode(e.target.value)} className={inputCls} /></Field>
                <button type="submit" className={btnPrimary}><Plus className="w-4 h-4" />新建部门</button>
              </form>
            </Card>
          )}
          <Card className="divide-y divide-slate-200 text-[13px]">
            {departments.map((d) => (
              <div key={d.id} className="p-3.5 flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-slate-900">{d.name} <span className="text-xs font-normal text-slate-500">({d.code})</span></div>
                  <div className="text-xs text-slate-500">{d.description || '无描述'}</div>
                </div>
                {canManage && <button type="button" onClick={() => void deleteDepartment(d.id)} className={btnDanger}><Trash2 className="w-3.5 h-3.5" /></button>}
              </div>
            ))}
          </Card>
        </div>
      )}

      {tab === 'roles' && (
        <Card className="divide-y divide-slate-200 text-[13px]">
          {roles.map((r) => (
            <div key={r.id} className="p-4 space-y-1">
              <div className="font-semibold text-slate-900">{r.name} <span className="text-xs font-normal text-slate-500">({r.code} · 数据域：{r.dataScope})</span></div>
              <div className="text-xs text-slate-500">权限项：{r.permissions.join(' · ')}</div>
            </div>
          ))}
        </Card>
      )}

      {tab === 'audit' && (
        <Card className="p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-slate-600">
              哈希链校验：{auditIntegrity ? (auditIntegrity.chainValid ? `完整有效（共 ${auditIntegrity.totalCount} 条）` : `发现异常：${auditIntegrity.brokenIds.join(', ')}`) : '待验算'}
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={() => void verifyAuditIntegrity()} className={btnSecondary}>
                <ShieldCheck className="w-3.5 h-3.5" />
                校验哈希链
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadCsvFile(
                    'haflow-audit-logs.csv',
                    ['时间', '操作者', '类别', '动作', '结果', '详情'],
                    events.map((e) => [e.timestamp, e.actorName, e.category, e.action, e.result, e.detail])
                  )
                }
                className={btnSecondary}
              >
                <Download className="w-3.5 h-3.5" />
                导出 CSV
              </button>
            </div>
          </div>
          <div className="divide-y divide-slate-100 text-[13px] max-h-[60vh] overflow-y-auto">
            {events.slice(0, 60).map((ev) => (
              <div key={ev.id} className="py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-900">{ev.actorName} · {ev.action} ({ev.result})</span>
                  <span className="text-xs text-slate-400 tabular-nums">{ev.timestamp}</span>
                </div>
                <div className="text-xs text-slate-600 mt-0.5">{ev.detail}</div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {tab === 'directory_sync' && <DirectorySyncAndSsoPanel />}
    </div>
  );
}

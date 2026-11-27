import { Building2, FileText, ShieldCheck, Users } from 'lucide-react';
import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { getUserWorkload } from '../../utils/metrics';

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

export function OrganizationView() {
  const {
    organization,
    departments,
    roles,
    users,
    workItems,
    events,
    currentRole,
    permissions,
    rbacMatrix,
    auditIntegrity,
    navigate,
  } = useAppStore();

  const [tab, setTab] = useState<'org' | 'rbac' | 'audit'>('org');
  const [auditCat, setAuditCat] = useState('全部');

  const filteredEvents = events.filter((e) => auditCat === '全部' || e.category === auditCat);

  return (
    <div className="space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-900">组织架构、服务端 RBAC 与全链路审计</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {organization.name} ({organization.code}) · 当前服务端认证角色：{currentRole?.name || '成员'}（已授权限 {permissions.length} 项）
          </p>
        </div>

        <div className="inline-flex bg-white border border-slate-200 rounded-md p-1 gap-1 self-start">
          {[
            { id: 'org', label: '组织与成员能力画像', icon: Building2 },
            { id: 'rbac', label: '服务端 RBAC 权限矩阵', icon: ShieldCheck },
            { id: 'audit', label: '全链路服务端审计日志', icon: FileText },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as 'org' | 'rbac' | 'audit')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded transition-colors ${
                  active ? 'bg-slate-900 text-white font-medium' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {tab === 'org' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {departments.map((d) => {
              const mgr = users.find((u) => u.id === d.managerId);
              const members = users.filter((u) => u.departmentId === d.id);
              return (
                <div key={d.id} className="bg-white border border-slate-200 rounded-lg p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900">{d.name}</span>
                    <span className="font-mono text-slate-400">{d.code}</span>
                  </div>
                  <p className="text-slate-600">{d.description}</p>
                  <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-slate-500">
                    <span>负责人：{mgr?.name || d.managerId}</span>
                    <span className="font-mono">{members.length} 人 · {d.capacityHoursPerWeek}h/周</span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <h2 className="text-sm font-bold text-slate-900 mb-3 flex items-center gap-1.5">
              <Users className="w-4 h-4 text-blue-600" />
              <span>成员技能图谱与智能派单画像 ({users.length})</span>
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="py-2">成员 / 岗位</th>
                    <th className="py-2">部门 / 角色</th>
                    <th className="py-2">专业技能标签</th>
                    <th className="py-2 text-right">按期率</th>
                    <th className="py-2 text-right">当前负载</th>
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
                          <div className="text-[11px] text-slate-500">{u.title}</div>
                        </td>
                        <td className="py-2.5">
                          <div>{dept?.name}</div>
                          <div className="text-[11px] text-indigo-700">{role?.name}</div>
                        </td>
                        <td className="py-2.5 text-slate-600 max-w-sm">
                          {(u.skills || []).join(' · ') || '通用协同'}
                        </td>
                        <td className="py-2.5 text-right font-mono tabular-nums text-emerald-700">
                          {wl.onTimeRate}%
                        </td>
                        <td className="py-2.5 text-right font-mono tabular-nums">
                          <span className={wl.loadPercent >= 100 ? 'text-red-600 font-bold' : 'text-slate-700'}>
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
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
          <div className="text-xs text-slate-600 bg-blue-50/50 border border-blue-200 rounded p-3">
            <strong>服务端强制鉴权与数据权限隔离说明：</strong>
            所有读/写接口、Bootstrap 初始化数据、执行控制（暂停/恢复/重试/接管）、审批验收、风险处置、连接器/低代码管理及审计日志均由 Express 服务端按认证会话校验「角色 × 资源 × 操作 × 数据范围」，越权访问一律返回 HTTP 403 并写入只追加审计日志。
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {roles.map((r) => {
              const policy = rbacMatrix.find((m) => m.roleCode === r.code);
              return (
                <div key={r.id} className="border border-slate-200 rounded-lg p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900">{r.name}</span>
                    <span className="font-mono text-indigo-700">{r.code}</span>
                  </div>
                  <p className="text-slate-600">{r.description}</p>
                  {policy && (
                    <div className="text-[11px] text-slate-700 bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5">
                      数据范围：<span className="font-semibold text-slate-900">{policy.dataScopeLabel}</span>
                    </div>
                  )}
                  <div className="text-[11px] text-slate-500 pt-1">
                    高风险 Agent 授权：{r.canApproveHighRiskAgent ? '允许' : '禁止 (403)'} ｜ AI 发现立项审批：
                    {r.canApproveDiscovery ? '允许' : '禁止 (403)'}
                  </div>
                  <div className="pt-2 border-t border-slate-100 text-[11px] text-slate-700">
                    权限范围：{r.permissions.join(' · ')}
                  </div>
                </div>
              );
            })}
          </div>

          {rbacMatrix.length > 0 && (
            <div className="space-y-2">
              <h2 className="text-sm font-bold text-slate-900">角色 × 资源 × 操作权限矩阵（服务端权威策略）</h2>
              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap">资源域</th>
                      {rbacMatrix.map((entry) => (
                        <th key={entry.roleCode} className="py-2.5 px-3 font-semibold min-w-[200px]">
                          <div>{entry.roleName}</div>
                          <div className="font-mono text-[10px] text-indigo-700 font-normal">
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
                                  <div className="font-mono text-[11px] text-emerald-800 break-words">
                                    {cell.actions.join(', ')}
                                  </div>
                                  <div className="text-[11px] text-slate-500">{cell.scopeRule}</div>
                                </div>
                              ) : (
                                <div className="space-y-0.5">
                                  <div className="font-semibold text-[11px] text-red-600">禁止 (403)</div>
                                  <div className="text-[11px] text-slate-400">{cell?.scopeRule || '无权访问'}</div>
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
            <h2 className="text-sm font-bold text-slate-900">全链路服务端不可变审计日志 ({filteredEvents.length})</h2>
            <div className="flex flex-wrap gap-1">
              {AUDIT_CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setAuditCat(cat)}
                  className={`px-2 py-1 text-[11px] rounded ${
                    auditCat === cat ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          {!permissions.includes('audit:read') ? (
            <div className="bg-amber-50 border border-amber-200 rounded p-4 text-xs text-amber-900">
              当前角色「{currentRole?.name}」不具备 <code>audit:read</code> 审计查询权限，服务端已隔离审计数据。请使用具备审计权限的账号（部门负责人、集成管理员或企业高管）重新登录查看。
            </div>
          ) : (
            <div className="space-y-3">
              {auditIntegrity && (
                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded px-3 py-2 text-[11px] text-slate-700">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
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
              <table className="w-full text-xs text-left">
                <thead className="text-slate-500 border-b border-slate-200 sticky top-0 bg-white">
                  <tr>
                    <th className="py-2">时间</th>
                    <th className="py-2">分类</th>
                    <th className="py-2">操作人</th>
                    <th className="py-2">对象</th>
                    <th className="py-2">动作与结果</th>
                    <th className="py-2">详情</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredEvents.map((ev) => (
                    <tr key={ev.id}>
                      <td className="py-2 font-mono text-slate-400 whitespace-nowrap pr-3">{ev.timestamp}</td>
                      <td className="py-2 font-medium text-slate-700 whitespace-nowrap pr-3">{ev.category || '任务编辑'}</td>
                      <td className="py-2 text-slate-800 whitespace-nowrap pr-3">{ev.actorName}</td>
                      <td className="py-2 font-mono text-slate-500 whitespace-nowrap pr-3">
                        {ev.entityType}:{ev.entityId}
                      </td>
                      <td className="py-2 whitespace-nowrap pr-3">
                        <span className="font-semibold text-slate-900">{ev.action}</span>{' '}
                        <span
                          className={
                            ev.result === '拒绝' || ev.result === '失败' ? 'text-red-600 font-semibold' : 'text-emerald-700'
                          }
                        >
                          [{ev.result || '成功'}]
                        </span>
                      </td>
                      <td className="py-2 text-slate-600">{ev.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

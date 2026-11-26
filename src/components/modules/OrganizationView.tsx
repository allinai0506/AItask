import { Bot, ShieldCheck, Users } from 'lucide-react';
import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { getDepartmentStats, getUserWorkload } from '../../utils/metrics';

export function OrganizationView() {
  const { organization, departments, users, roles, agents, workItems, executions, navigate } = useAppStore();
  const [selectedDeptId, setSelectedDeptId] = useState<string>('all');

  const filteredUsers = selectedDeptId === 'all' ? users : users.filter((u) => u.departmentId === selectedDeptId);
  const filteredAgents = selectedDeptId === 'all' ? agents : agents.filter((a) => a.departmentId === selectedDeptId);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900 tracking-tight">组织架构与权限管理</h1>
        <p className="text-xs text-slate-500 mt-1">
          {organization.name} ({organization.code}) · {departments.length} 个核心部门 · {users.length} 名成员 · {agents.length} 个企业 Agent
        </p>
      </div>

      {/* Department Selector Grid */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        {departments.map((d) => {
          const st = getDepartmentStats(d, workItems, users, executions);
          const mgr = users.find((u) => u.id === d.managerId);
          const active = selectedDeptId === d.id;
          return (
            <button
              key={d.id}
              type="button"
              onClick={() => setSelectedDeptId(active ? 'all' : d.id)}
              className={`text-left p-3.5 rounded-lg border transition-colors ${
                active ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className={`text-xs font-mono ${active ? 'text-slate-300' : 'text-slate-400'}`}>{d.code}</div>
              <div className="text-sm font-semibold mt-0.5 truncate">{d.name}</div>
              <div className={`text-[11px] mt-1.5 ${active ? 'text-slate-300' : 'text-slate-500'}`}>
                负责人 {mgr?.name} · {st.memberCount} 人
              </div>
              <div className={`text-[11px] font-mono mt-0.5 ${active ? 'text-blue-300' : 'text-slate-600'}`}>
                任务 {st.total} · 完成率 {st.completionRate}%
              </div>
            </button>
          );
        })}
      </div>

      {/* Members & Workload Table */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-slate-400" />
            <h2 className="text-sm font-semibold text-slate-900">
              员工与任务负载（{selectedDeptId === 'all' ? '全企业' : departments.find((d) => d.id === selectedDeptId)?.name}）
            </h2>
          </div>
          {selectedDeptId !== 'all' && (
            <button type="button" onClick={() => setSelectedDeptId('all')} className="text-xs text-blue-600 hover:underline">
              显示全部部门
            </button>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                <th className="py-2.5 px-4">员工 / 岗位</th>
                <th className="py-2.5 px-3">所属部门</th>
                <th className="py-2.5 px-3">系统角色</th>
                <th className="py-2.5 px-3">高风险审批权限</th>
                <th className="py-2.5 px-4">当前周负载（点击下钻）</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredUsers.map((u) => {
                const dept = departments.find((d) => d.id === u.departmentId);
                const role = roles.find((r) => r.id === u.roleId);
                const wl = getUserWorkload(u, workItems);
                return (
                  <tr
                    key={u.id}
                    onClick={() => navigate('workitems', { filterOwnerId: u.id, filterDeptId: null })}
                    className="hover:bg-slate-50 cursor-pointer"
                  >
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2.5">
                        <span
                          className="w-6 h-6 rounded text-[11px] font-medium text-white inline-flex items-center justify-center shrink-0"
                          style={{ backgroundColor: u.avatarColor }}
                        >
                          {u.initials}
                        </span>
                        <div>
                          <div className="font-medium text-slate-900">{u.name} · {u.title}</div>
                          <div className="text-[11px] text-slate-400 font-mono">{u.email}</div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-3 text-slate-700">{dept?.name}</td>
                    <td className="py-3 px-3 text-slate-700">{role?.name}</td>
                    <td className="py-3 px-3">
                      <span className={role?.canApproveHighRiskAgent ? 'text-emerald-700 font-medium' : 'text-slate-400'}>
                        {role?.canApproveHighRiskAgent ? '可审批高风险 Agent' : '标准执行权限'}
                      </span>
                    </td>
                    <td className="py-3 px-4 w-56">
                      <div className="flex justify-between font-mono tabular-nums mb-1">
                        <span className="text-slate-600">{wl.activeCount} 项 · {wl.activePoints}/{u.weeklyCapacityPoints} pt</span>
                        <span className={wl.loadPercent > 90 ? 'text-red-700 font-semibold' : 'text-slate-900'}>{wl.loadPercent}%</span>
                      </div>
                      <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full ${wl.loadPercent > 90 ? 'bg-red-600' : wl.loadPercent > 70 ? 'bg-amber-500' : 'bg-blue-600'}`}
                          style={{ width: `${Math.min(wl.loadPercent, 100)}%` }}
                        />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Agent Ownership */}
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center gap-2">
            <Bot className="w-4 h-4 text-indigo-600" />
            <h2 className="text-sm font-semibold text-slate-900">Agent 归属与授权边界 ({filteredAgents.length})</h2>
          </div>
          <div className="divide-y divide-slate-100">
            {filteredAgents.map((a) => {
              const dept = departments.find((d) => d.id === a.departmentId);
              return (
                <div key={a.id} className="p-4 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-900">{a.name}</span>
                    <span className="text-xs text-slate-500">归属 {dept?.name}</span>
                  </div>
                  <div className="text-xs text-slate-600">允许动作：{a.allowedActions.join(' · ')}</div>
                  <div className="text-[11px] text-amber-700">
                    {a.requiresApprovalForHighRisk ? '高风险动作强制人工审批授权' : '只读 / 建议型，无直接外部写操作权限'}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Roles & Permissions Matrix */}
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-slate-500" />
            <h2 className="text-sm font-semibold text-slate-900">角色与权限配置</h2>
          </div>
          <div className="divide-y divide-slate-100">
            {roles.map((r) => (
              <div key={r.id} className="p-4 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900">
                    {r.name} <span className="font-mono text-slate-400 font-normal">({r.code})</span>
                  </span>
                  <span className="text-[11px] text-slate-500">
                    {users.filter((u) => u.roleId === r.id).length} 名成员
                  </span>
                </div>
                <div className="text-xs text-slate-500">{r.description}</div>
                <div className="text-[11px] text-slate-700 pt-0.5">权限范围：{r.permissions.join(' / ')}</div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

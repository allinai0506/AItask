import { ArrowRight, Info } from 'lucide-react';
import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import {
  getCrossDeptCollaboration,
  getDepartmentStats,
  getProjectProgress,
  getUserWorkload,
  isOverdue,
} from '../../utils/metrics';

type ScopeTab = 'personal' | 'department' | 'enterprise';

export function AnalyticsView() {
  const {
    organization,
    departments,
    users,
    workItems,
    projects,
    executions,
    metricDefinitions,
    evidence,
    navigate,
  } = useAppStore();

  const [scope, setScope] = useState<ScopeTab>('department');

  const validItems = workItems.filter((w) => w.status !== '已取消');
  const completedItems = validItems.filter((w) => w.status === '已完成');
  const onTimeCompleted = completedItems.filter((w) => !w.completedAt || w.completedAt <= w.dueDate);
  const strategicLinked = validItems.filter((w) => {
    const prj = projects.find((p) => p.id === w.projectId);
    return Boolean(prj?.strategicGoalId);
  });

  const valueBreakdown = (['营收增长', '客户留存', '研发效能', '合规风控', '成本优化'] as const).map((cat) => {
    const items = validItems.filter((w) => w.businessValueCategory === cat);
    const done = items.filter((w) => w.status === '已完成').length;
    return { category: cat, total: items.length, done };
  });

  const crossDept = getCrossDeptCollaboration(projects, workItems, departments);
  const scopedMetrics = metricDefinitions.filter((m) => m.scope === scope);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">结果分析与工作价值</h1>
          <p className="text-xs text-slate-500 mt-1">
            严格区分「工作投入 · 执行过程 · 交付结果 · 业务价值」四个维度，所有指标均公开计算口径，不以任务数量简单评价个人贡献
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg self-start">
          {(
            [
              { id: 'personal', label: '个人分析' },
              { id: 'department', label: '部门分析' },
              { id: 'enterprise', label: '企业价值分析' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setScope(t.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                scope === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Explicit Metric Governance Banner */}
      <div className="bg-slate-100/80 border border-slate-200 rounded-lg p-4 text-xs text-slate-700 flex items-start gap-2.5">
        <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <div className="font-semibold text-slate-900">指标口径透明声明</div>
          <div>
            本页所有数字均从当前系统内 <strong>{validItems.length}</strong> 条有效 WorkItem、<strong>{projects.length}</strong> 个项目及{' '}
            <strong>{evidence.length}</strong> 条客观验收证据实时计算。系统严禁将 AI 主观推断包装为客观个人绩效分数；点击任意成员或部门行均可下钻核查具体任务与原始证据。
          </div>
        </div>
      </div>

      {/* ==================== PERSONAL ANALYTICS ==================== */}
      {scope === 'personal' && (
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">成员多维工作特征表（区分投入、过程、交付与协同）</h2>
              <span className="text-xs text-slate-500">点击任意成员下钻查看任务与验收证据</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                    <th className="py-2.5 px-4">成员 / 部门</th>
                    <th className="py-2.5 px-3 text-right">【投入】活跃复杂度点数</th>
                    <th className="py-2.5 px-3 text-right">【投入】高复杂度任务</th>
                    <th className="py-2.5 px-3 text-right">【过程】Agent 协同率</th>
                    <th className="py-2.5 px-3 text-right">【交付】已完成数</th>
                    <th className="py-2.5 px-4 text-right">【交付】按期验收率</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {users.map((u) => {
                    const wl = getUserWorkload(u, workItems);
                    const dept = departments.find((d) => d.id === u.departmentId);
                    return (
                      <tr
                        key={u.id}
                        onClick={() => navigate('workitems', { filterOwnerId: u.id, filterDeptId: null })}
                        className="hover:bg-slate-50 cursor-pointer"
                      >
                        <td className="py-3 px-4">
                          <div className="font-medium text-slate-900">{u.name} · {u.title}</div>
                          <div className="text-[11px] text-slate-400">{dept?.name}</div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-800">
                          {wl.activePoints} / {u.weeklyCapacityPoints} pt ({wl.loadPercent}%)
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700">{wl.highComplexityCount} 项</td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-indigo-700">{wl.agentCollabRate}%</td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-800">{wl.completedCount} / {wl.totalCount}</td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700 font-medium">
                          {wl.completedCount === 0 ? '暂无已验收项' : `${wl.onTimeRate}%`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* ==================== DEPARTMENT ANALYTICS ==================== */}
      {scope === 'department' && (
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">各部门交付结果与负载健康度对比（点击下钻部门任务）</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                    <th className="py-2.5 px-4">部门</th>
                    <th className="py-2.5 px-3 text-right">有效任务总量</th>
                    <th className="py-2.5 px-3 text-right">完成率</th>
                    <th className="py-2.5 px-3 text-right">延期率</th>
                    <th className="py-2.5 px-3 text-right">阻塞任务</th>
                    <th className="py-2.5 px-3 text-right">Agent 协同事项</th>
                    <th className="py-2.5 px-4 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {departments.map((d) => {
                    const st = getDepartmentStats(d, workItems, users, executions);
                    return (
                      <tr
                        key={d.id}
                        onClick={() => navigate('workitems', { filterDeptId: d.id, filterOwnerId: null })}
                        className="hover:bg-slate-50 cursor-pointer"
                      >
                        <td className="py-3 px-4 font-semibold text-slate-900">{d.name}</td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums">{st.total}</td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-emerald-700 font-medium">{st.completionRate}%</td>
                        <td className={`py-3 px-3 text-right font-mono tabular-nums ${st.overdueRate > 0 ? 'text-red-700 font-semibold' : 'text-slate-600'}`}>
                          {st.overdueRate}%
                        </td>
                        <td className={`py-3 px-3 text-right font-mono tabular-nums ${st.blocked > 0 ? 'text-red-700' : 'text-slate-500'}`}>{st.blocked}</td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-indigo-700">{st.agentCount}</td>
                        <td className="py-3 px-4 text-right">
                          <span className="text-blue-600 inline-flex items-center gap-0.5">
                            下钻 <ArrowRight className="w-3 h-3" />
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">跨部门项目交付情况</h3>
              <div className="space-y-3">
                {crossDept.map(({ project, involvedDepartments, progress }) => (
                  <div
                    key={project.id}
                    onClick={() => navigate('projects', { projectId: project.id })}
                    className="p-3 bg-slate-50 hover:bg-slate-100/80 rounded border border-slate-200/70 cursor-pointer"
                  >
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-medium text-slate-900 truncate">{project.code} · {project.name}</span>
                      <span className="font-mono text-slate-700 shrink-0">{progress.completed}/{progress.total} ({progress.percent}%)</span>
                    </div>
                    <div className="text-[11px] text-slate-500">协作部门：{involvedDepartments.join(' / ')}</div>
                  </div>
                ))}
              </div>
            </section>

            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">高频共性业务问题归因（基于真实信号与风险聚合）</h3>
              <div className="space-y-2.5 text-xs">
                <div className="p-3 bg-slate-50 rounded border border-slate-200/70">
                  <div className="font-medium text-slate-900">1. ERP 结算单大批量导出 504 超时与税率/冲红口径差异</div>
                  <div className="text-slate-500 mt-0.5">关联 5 条跨渠道信号、阻塞 2 项财务任务，已在 AI 发现中心生成立项建议 DISC-301。</div>
                </div>
                <div className="p-3 bg-slate-50 rounded border border-slate-200/70">
                  <div className="font-medium text-slate-900">2. 制造业大客户安全准入（等保三级 + 180 天审计日志）</div>
                  <div className="text-slate-500 mt-0.5">涉及 ¥320 万 Q4 商机签约，建议沉淀为标准产品模块（见 DISC-303）。</div>
                </div>
                <div className="p-3 bg-slate-50 rounded border border-slate-200/70">
                  <div className="font-medium text-slate-900">3. 核心研发架构资源瓶颈（单点负载 &gt; 100%）</div>
                  <div className="text-slate-500 mt-0.5">赵凯同时承担导出重构与架构评审，已触发延期告警 RISK-401，需测试与 Agent 分担。</div>
                </div>
              </div>
            </section>
          </div>
        </div>
      )}

      {/* ==================== ENTERPRISE VALUE ANALYTICS ==================== */}
      {scope === 'enterprise' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">战略目标关联覆盖率</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-blue-700">
                {validItems.length === 0 ? 0 : Math.round((strategicLinked.length / validItems.length) * 100)}%
              </div>
              <div className="text-[11px] text-slate-400 mt-1">{strategicLinked.length}/{validItems.length} 项任务直连 Q4 战略</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">已验收任务按期率</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-emerald-700">
                {completedItems.length === 0 ? 100 : Math.round((onTimeCompleted.length / completedItems.length) * 100)}%
              </div>
              <div className="text-[11px] text-slate-400 mt-1">按期 {onTimeCompleted.length} / 已完成 {completedItems.length}</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">可追溯证据归档总数</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">{evidence.length}</div>
              <div className="text-[11px] text-slate-400 mt-1">含原始信号 / Agent 产物 / 验收单</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">当前逾期风险任务</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-red-700">
                {validItems.filter((w) => isOverdue(w)).length}
              </div>
              <div className="text-[11px] text-slate-400 mt-1">需重点协调跨部门资源解阻</div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">工作事项业务价值分布（按价值类别）</h3>
              <div className="space-y-3">
                {valueBreakdown.map((vb) => {
                  const pct = validItems.length === 0 ? 0 : Math.round((vb.total / validItems.length) * 100);
                  return (
                    <div key={vb.category} className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="font-medium text-slate-800">{vb.category}</span>
                        <span className="font-mono tabular-nums text-slate-600">
                          共 {vb.total} 项（已完成 {vb.done}）· 占比 {pct}%
                        </span>
                      </div>
                      <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                        <div className="h-full bg-blue-600 rounded-full" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">战略目标与项目交付映射</h3>
              <div className="space-y-2.5">
                {organization.strategicGoals.map((sg) => {
                  const prjs = projects.filter((p) => p.strategicGoalId === sg.id);
                  return (
                    <div key={sg.id} className="p-3 bg-slate-50 rounded border border-slate-200/70 text-xs space-y-1">
                      <div className="font-semibold text-slate-900">{sg.title}</div>
                      <div className="text-slate-500">衡量标准：{sg.targetMetric}</div>
                      <div className="flex flex-wrap gap-2 pt-1">
                        {prjs.map((p) => {
                          const prog = getProjectProgress(p.id, workItems);
                          return (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => navigate('projects', { projectId: p.id })}
                              className="font-mono text-[11px] text-blue-700 hover:underline"
                            >
                              {p.code} ({prog.percent}%)
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* Explicit Formula Dictionary */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">当前视图指标计算口径字典（Metric Definitions）</h2>
        </div>
        <div className="divide-y divide-slate-100">
          {scopedMetrics.map((m) => (
            <div key={m.id} className="p-4 text-xs grid grid-cols-1 md:grid-cols-12 gap-2">
              <div className="md:col-span-3">
                <div className="font-semibold text-slate-900">{m.name}</div>
                <div className="text-[11px] text-slate-400 mt-0.5">维度：{m.category} · 单位 {m.unit}</div>
              </div>
              <div className="md:col-span-5 font-mono text-[11px] text-slate-700 bg-slate-50 rounded p-2 border border-slate-200/60">
                {m.formula}
              </div>
              <div className="md:col-span-4 text-slate-500 leading-relaxed">
                说明：{m.caveat}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

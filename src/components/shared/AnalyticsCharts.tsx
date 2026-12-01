import React from 'react';

export interface TrendBucketItem {
  label: string;
  startDate: string;
  endDate: string;
  completed: number;
  active: number;
  overdue: number;
}

export function CompletionTrendChart({
  data,
  title = '任务完成与活跃趋势',
  subtitle,
}: {
  data: TrendBucketItem[];
  title?: string;
  subtitle?: string;
}) {
  if (!data || data.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="text-base font-semibold text-slate-900">{title}</div>
        <div className="text-[13px] text-slate-500 py-8 text-center">当前周期口径下暂无趋势数据</div>
      </div>
    );
  }

  const width = 560;
  const height = 210;
  const padL = 34;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxVal = Math.max(
    4,
    ...data.flatMap((d) => [d.completed, d.active, d.overdue])
  );
  const yTicks = [0, Math.round(maxVal / 2), maxVal];

  const xAt = (idx: number) =>
    data.length === 1 ? padL + plotW / 2 : padL + (idx / (data.length - 1)) * plotW;
  const yAt = (val: number) => padT + plotH - (val / maxVal) * plotH;

  const buildPath = (getter: (d: TrendBucketItem) => number) =>
    data
      .map((d, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i).toFixed(1)} ${yAt(getter(d)).toFixed(1)}`)
      .join(' ');

  const completedArea =
    `${buildPath((d) => d.completed)} L ${xAt(data.length - 1).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${xAt(0).toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-slate-900">{title}</h3>
          {subtitle && <p className="text-[13px] text-slate-500 mt-0.5">{subtitle}</p>}
        </div>
        <div className="flex items-center gap-3 text-[13px] text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-600 inline-block" />
            已完成
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-blue-700 inline-block" />
            活跃进行
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-red-600 inline-block" />
            逾期风险
          </span>
        </div>
      </div>

      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto overflow-visible" role="img" aria-label={title}>
        {/* Horizontal gridlines */}
        {yTicks.map((tick) => {
          const y = yAt(tick);
          return (
            <g key={tick}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="#E2E8F0"
                strokeDasharray={tick === 0 ? undefined : '3 3'}
              />
              <text x={padL - 8} y={y + 4} textAnchor="end" fontSize="11" fill="#64748B" className="tabular-nums">
                {tick}
              </text>
            </g>
          );
        })}

        {/* Completed subtle area */}
        <path d={completedArea} fill="#10B981" fillOpacity="0.10" />

        {/* Series lines */}
        <path d={buildPath((d) => d.active)} fill="none" stroke="#1D4ED8" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        <path d={buildPath((d) => d.completed)} fill="none" stroke="#059669" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        <path d={buildPath((d) => d.overdue)} fill="none" stroke="#DC2626" strokeWidth="1.8" strokeDasharray="4 3" strokeLinecap="round" strokeLinejoin="round" />

        {/* Data points & X axis labels */}
        {data.map((d, i) => {
          const x = xAt(i);
          return (
            <g key={`${d.startDate}-${i}`}>
              <circle cx={x} cy={yAt(d.active)} r="3.5" fill="#1D4ED8" stroke="#FFFFFF" strokeWidth="1.5">
                <title>{`${d.startDate} ~ ${d.endDate}｜活跃进行：${d.active} 项`}</title>
              </circle>
              <circle cx={x} cy={yAt(d.completed)} r="3.8" fill="#059669" stroke="#FFFFFF" strokeWidth="1.5">
                <title>{`${d.startDate} ~ ${d.endDate}｜已完成：${d.completed} 项`}</title>
              </circle>
              <circle cx={x} cy={yAt(d.overdue)} r="3" fill="#DC2626" stroke="#FFFFFF" strokeWidth="1.2">
                <title>{`${d.startDate} ~ ${d.endDate}｜逾期风险：${d.overdue} 项`}</title>
              </circle>
              <text x={x} y={height - 10} textAnchor="middle" fontSize="11" fill="#64748B" className="tabular-nums">
                {d.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

const DONUT_PALETTE = ['#1D4ED8', '#059669', '#D97706', '#7C3AED', '#0F766E', '#64748B'];

export function ValueShareDonutChart({
  items,
  title = '业务价值类别占比分布',
  subtitle,
}: {
  items: Array<{ category: string; total: number; done: number; sharePercent: number }>;
  title?: string;
  subtitle?: string;
}) {
  const totalCount = items.reduce((acc, i) => acc + i.total, 0);
  const nonZero = items.filter((i) => i.total > 0);
  const radius = 56;
  const circumference = 2 * Math.PI * radius;

  let cumulativeOffset = 0;

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
      <div>
        <h3 className="text-base font-semibold text-slate-900">{title}</h3>
        {subtitle && <p className="text-[13px] text-slate-500 mt-0.5">{subtitle}</p>}
      </div>

      {totalCount === 0 ? (
        <div className="text-[13px] text-slate-500 py-8 text-center">当前口径下暂无业务价值样本</div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-center">
          <div className="sm:col-span-5 flex justify-center">
            <svg viewBox="0 0 150 150" className="w-36 h-36" role="img" aria-label={title}>
              <circle cx="75" cy="75" r={radius} fill="none" stroke="#F1F5F9" strokeWidth="18" />
              {nonZero.map((seg, idx) => {
                const ratio = seg.total / totalCount;
                const segLen = ratio * circumference;
                const dashArray = `${segLen.toFixed(2)} ${(circumference - segLen).toFixed(2)}`;
                const dashOffset = (-cumulativeOffset).toFixed(2);
                cumulativeOffset += segLen;
                const color = DONUT_PALETTE[idx % DONUT_PALETTE.length];
                return (
                  <circle
                    key={seg.category}
                    cx="75"
                    cy="75"
                    r={radius}
                    fill="none"
                    stroke={color}
                    strokeWidth="18"
                    strokeDasharray={dashArray}
                    strokeDashoffset={dashOffset}
                    transform="rotate(-90 75 75)"
                  >
                    <title>{`${seg.category}：共 ${seg.total} 项（已完成 ${seg.done}），占比 ${seg.sharePercent}%`}</title>
                  </circle>
                );
              })}
              <text x="75" y="71" textAnchor="middle" fontSize="22" fontWeight="700" fill="#0F172A" className="tabular-nums">
                {totalCount}
              </text>
              <text x="75" y="88" textAnchor="middle" fontSize="11" fill="#64748B">
                有效任务数
              </text>
            </svg>
          </div>
          <div className="sm:col-span-7 space-y-2 text-[13px]">
            {items.map((seg, idx) => {
              const color = DONUT_PALETTE[idx % DONUT_PALETTE.length];
              return (
                <div key={seg.category} className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: color }} />
                    <span className="font-medium text-slate-800 truncate">{seg.category}</span>
                  </div>
                  <div className="tabular-nums text-slate-600 shrink-0">
                    <span className="font-semibold text-slate-900">{seg.sharePercent}%</span>
                    <span className="text-[13px] text-slate-500 ml-1.5">
                      ({seg.done}/{seg.total})
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export function TeamLoadBarChart({
  members,
  title = '团队负载分布图（80% 预警 / 100% 过载红线）',
  onSelectUser,
}: {
  members: Array<{
    userId: string;
    name: string;
    title?: string;
    loadPercent: number;
    activePoints: number;
    weeklyCapacityPoints: number;
  }>;
  title?: string;
  onSelectUser?: (userId: string) => void;
}) {
  if (!members || members.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="text-base font-semibold text-slate-900">{title}</div>
        <div className="text-[13px] text-slate-500 py-8 text-center">暂无授权成员负载记录</div>
      </div>
    );
  }

  const maxLoad = Math.max(120, ...members.map((m) => m.loadPercent));
  const rowH = 34;
  const padL = 86;
  const padR = 54;
  const padT = 18;
  const padB = 24;
  const width = 560;
  const height = padT + padB + members.length * rowH;
  const plotW = width - padL - padR;

  const xFor = (pct: number) => padL + (Math.min(pct, maxLoad) / maxLoad) * plotW;

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-slate-900">{title}</h3>
        <div className="flex items-center gap-3 text-[13px] text-slate-600">
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-blue-700 inline-block" /> 正常 (&lt;80%)
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-amber-500 inline-block" /> 高负荷 (80-99%)
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-red-600 inline-block" /> 过载 (≥100%)
          </span>
        </div>
      </div>

      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto" role="img" aria-label={title}>
        {/* 80% & 100% threshold reference lines */}
        <line x1={xFor(80)} y1={padT - 4} x2={xFor(80)} y2={height - padB} stroke="#F59E0B" strokeDasharray="3 3" strokeWidth="1.2" />
        <text x={xFor(80)} y={height - 8} textAnchor="middle" fontSize="10" fill="#B45309" className="tabular-nums">
          80%
        </text>

        <line x1={xFor(100)} y1={padT - 4} x2={xFor(100)} y2={height - padB} stroke="#DC2626" strokeDasharray="3 3" strokeWidth="1.3" />
        <text x={xFor(100)} y={height - 8} textAnchor="middle" fontSize="10" fill="#B91C1C" className="tabular-nums">
          100%
        </text>

        {members.map((m, idx) => {
          const y = padT + idx * rowH;
          const barW = Math.max(3, xFor(m.loadPercent) - padL);
          const color = m.loadPercent >= 100 ? '#DC2626' : m.loadPercent >= 80 ? '#F59E0B' : '#1D4ED8';
          return (
            <g
              key={m.userId}
              onClick={() => onSelectUser?.(m.userId)}
              className={onSelectUser ? 'cursor-pointer hover:opacity-85' : undefined}
            >
              <text x={padL - 8} y={y + 15} textAnchor="end" fontSize="12" fill="#0F172A" fontWeight="500">
                {m.name}
              </text>
              <rect x={padL} y={y + 4} width={plotW} height="14" rx="4" fill="#F1F5F9" />
              <rect x={padL} y={y + 4} width={barW} height="14" rx="4" fill={color}>
                <title>{`${m.name}：${m.activePoints}/${m.weeklyCapacityPoints} pt (${m.loadPercent}%)`}</title>
              </rect>
              <text
                x={width - padR + 8}
                y={y + 15}
                fontSize="12"
                fontWeight={m.loadPercent >= 100 ? '700' : '500'}
                fill={m.loadPercent >= 100 ? '#B91C1C' : '#334155'}
                className="tabular-nums"
              >
                {m.loadPercent}%
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function RootCauseBarChart({
  issues,
  title = '阻塞与风险根因分布图',
}: {
  issues: Array<{ type: string; total: number; active: number }>;
  title?: string;
}) {
  if (!issues || issues.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="text-base font-semibold text-slate-900">{title}</div>
        <div className="text-[13px] text-slate-500 py-8 text-center">当前口径下暂无风险或阻塞根因记录</div>
      </div>
    );
  }

  const maxCount = Math.max(3, ...issues.map((i) => i.total));
  const rowH = 34;
  const padL = 112;
  const padR = 72;
  const padT = 14;
  const padB = 14;
  const width = 560;
  const height = padT + padB + issues.length * rowH;
  const plotW = width - padL - padR;

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-slate-900">{title}</h3>
        <div className="flex items-center gap-3 text-[13px] text-slate-600">
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-red-600 inline-block" /> 活跃未缓解
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-slate-300 inline-block" /> 历史累计
          </span>
        </div>
      </div>

      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto" role="img" aria-label={title}>
        {issues.map((item, idx) => {
          const y = padT + idx * rowH;
          const totalW = Math.max(4, (item.total / maxCount) * plotW);
          const activeW = item.active > 0 ? Math.max(4, (item.active / maxCount) * plotW) : 0;
          return (
            <g key={item.type}>
              <text x={padL - 8} y={y + 16} textAnchor="end" fontSize="12" fill="#0F172A" fontWeight="500">
                {item.type}
              </text>
              <rect x={padL} y={y + 5} width={plotW} height="14" rx="4" fill="#F8FAFC" />
              <rect x={padL} y={y + 5} width={totalW} height="14" rx="4" fill="#CBD5E1">
                <title>{`${item.type}：累计 ${item.total} 次，当前活跃 ${item.active} 次`}</title>
              </rect>
              {activeW > 0 && (
                <rect x={padL} y={y + 5} width={activeW} height="14" rx="4" fill="#DC2626">
                  <title>{`${item.type}：当前活跃未缓解 ${item.active} 次`}</title>
                </rect>
              )}
              <text x={width - padR + 8} y={y + 16} fontSize="12" fill="#334155" className="tabular-nums">
                {item.active}/{item.total} 次
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

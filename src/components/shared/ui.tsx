import { AlertTriangle, CheckCircle2, X } from 'lucide-react';
import { ReactNode } from 'react';
import { HelpTip, TermTip, TooltipWrap } from './GlobalTooltipProvider';
export { HelpTip, TermTip, TooltipWrap };

export const inputCls =
  'w-full px-3 py-2 text-[13px] border border-[#D4E1F2] rounded-lg bg-white text-[#0F2544] placeholder:text-[#697D9B] focus:outline-none focus:border-[#21569E] focus:ring-2 focus:ring-[#21569E]/15 disabled:bg-[#F4F7FB]';
export const selectCls =
  'px-3 py-2 text-[13px] border border-[#D4E1F2] rounded-lg bg-white text-[#0F2544] focus:outline-none focus:border-[#21569E] focus:ring-2 focus:ring-[#21569E]/15 disabled:opacity-50';
export const btnPrimary =
  'inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-[#21569E] hover:bg-[#174A8D] active:bg-[#123E82] disabled:bg-[#87B0DF] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer';
export const btnSecondary =
  'inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-[#0F2544] bg-white border border-[#DCE5F2] hover:bg-[#EEF4FB] hover:border-[#B8D0EC] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer';
export const btnDanger =
  'inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer';

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`bg-white border border-[#DCE5F2] rounded-xl ${className}`}>{children}</section>;
}

export function SectionHeader({
  title,
  subtitle,
  icon,
  actions,
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="space-y-0.5 min-w-0">
        <div className="flex items-center gap-2">
          {icon}
          <h2 className="text-lg font-semibold text-[#0D306F] truncate">{title}</h2>
        </div>
        {subtitle && <p className="text-[13px] text-[#465B78]">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}

export function KpiStrip({
  items,
}: {
  items: Array<{
    id?: string;
    label: string;
    value: string | number;
    sub?: string;
    tone?: string;
    onClick?: () => void;
    active?: boolean;
    tooltip?: string;
  }>;
}) {
  const cols =
    items.length <= 3 ? 'grid-cols-1 sm:grid-cols-3' : items.length === 4 ? 'grid-cols-2 lg:grid-cols-4' : 'grid-cols-2 lg:grid-cols-5';
  return (
    <div className={`grid ${cols} divide-y sm:divide-y-0 sm:divide-x divide-[#DCE5F2] bg-white border border-[#DCE5F2] rounded-xl overflow-hidden`}>
      {items.map((it) => {
        const inner = (
          <>
            <div className="flex items-center gap-1 text-[13px] text-[#465B78] font-medium">
              <span>{it.label}</span>
              {it.tooltip && <HelpTip title={it.label} content={it.tooltip} />}
            </div>
            <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className={`text-2xl font-bold tabular-nums tracking-tight whitespace-nowrap ${it.tone || 'text-[#0D306F]'}`}>{it.value}</span>
              {it.sub && <span className="text-[13px] text-[#697D9B] leading-snug">{it.sub}</span>}
            </div>
          </>
        );
        return it.onClick ? (
          <button
            key={it.id ?? it.label}
            type="button"
            onClick={it.onClick}
            className={`relative min-w-0 px-4 py-3.5 text-left transition-colors hover:bg-[#F4F7FB] cursor-pointer ${
              it.active ? 'bg-[#EEF4FB]' : ''
            }`}
          >
            {it.active && <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 bg-[#21569E]" />}
            {inner}
          </button>
        ) : (
          <div key={it.id ?? it.label} className="min-w-0 px-4 py-3.5">
            {inner}
          </div>
        );
      })}
    </div>
  );
}

export function TabStrip<T extends string>({
  tabs,
  active,
  onChange,
}: {
  tabs: ReadonlyArray<{ id: T; label: string; count?: number; tooltip?: string }>;
  active: T;
  onChange: (id: T) => void;
}) {
  return (
    <div className="inline-flex flex-wrap items-center gap-0.5 bg-[#EEF3F9] border border-[#DCE5F2] p-0.5 rounded-lg text-[13px]">
      {tabs.map((t) => {
        const isActive = active === t.id;
        return (
          <button
            key={t.id}
            type="button"
            aria-pressed={isActive}
            onClick={() => onChange(t.id)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              isActive
                ? 'bg-white text-[#0D306F] shadow-[0_1px_2px_rgba(13,48,111,0.08)] font-semibold'
                : 'text-[#465B78] hover:text-[#0F2544] font-medium'
            }`}
          >
            <span>{t.label}</span>
            {t.count !== undefined && (
              <span className={`text-[12px] tabular-nums ${isActive ? 'text-[#21569E] font-semibold' : 'text-[#7E92AE]'}`}>
                {t.count}
              </span>
            )}
            {t.tooltip && <HelpTip title={t.label} content={t.tooltip} />}
          </button>
        );
      })}
    </div>
  );
}

export function NoticeBar({
  notice,
  onClose,
}: {
  notice: { type: 'success' | 'error'; text: string } | null;
  onClose: () => void;
}) {
  if (!notice) return null;
  const isErr = notice.type === 'error';
  return (
    <div
      role={isErr ? 'alert' : 'status'}
      className={`flex items-start justify-between gap-3 px-4 py-2.5 rounded-lg border text-[13px] ${
        isErr ? 'bg-red-50 border-red-200 text-red-700' : 'bg-emerald-50 border-emerald-200 text-emerald-700'
      }`}
    >
      <div className="flex items-start gap-2">
        {isErr ? <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" /> : <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />}
        <span>{notice.text}</span>
      </div>
      <button type="button" onClick={onClose} aria-label="关闭提示" className="opacity-70 hover:opacity-100 cursor-pointer">
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}

export function Field({
  label,
  hint,
  tooltip,
  children,
}: {
  label: string;
  hint?: string;
  tooltip?: string;
  children: ReactNode;
}) {
  return (
    <label className="block space-y-1">
      <span className="inline-flex items-center gap-1 text-[13px] font-medium text-[#0F2544]">
        <span>{label}</span>
        {tooltip && <HelpTip title={label} content={tooltip} />}
      </span>
      {children}
      {hint && <span className="block text-[13px] text-[#697D9B]">{hint}</span>}
    </label>
  );
}

export function EmptyBox({ title, desc, action }: { title: string; desc?: string; action?: ReactNode }) {
  return (
    <div className="py-10 px-4 text-center space-y-2 border border-dashed border-[#D4E1F2] rounded-xl bg-[#F4F7FB]">
      <div className="text-sm font-semibold text-[#0F2544]">{title}</div>
      {desc && <p className="text-[13px] text-[#465B78]">{desc}</p>}
      {action && <div className="pt-1">{action}</div>}
    </div>
  );
}

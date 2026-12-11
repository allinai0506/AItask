import { createPortal } from 'react-dom';

export interface GanttHoverInfo {
  x: number;
  y: number;
  kind: 'project' | 'task';
  title: string;
  subtitle?: string;
  statusLabel: string;
  statusTone?: 'normal' | 'success' | 'warning' | 'danger';
  priority: string;
  ownerLabel: string;
  dateRange: string;
  progressText?: string;
  warnings?: string[];
  note?: string;
}

const TONE_CLS: Record<NonNullable<GanttHoverInfo['statusTone']>, string> = {
  normal: 'text-[#21569E]',
  success: 'text-emerald-700',
  warning: 'text-amber-700',
  danger: 'text-rose-600',
};

export function GanttTooltip({ info }: { info: GanttHoverInfo | null }) {
  if (!info || typeof document === 'undefined') return null;

  const cardWidth = 310;
  const cardHeightEst = 170;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let left = info.x + 14;
  if (left + cardWidth > vw - 16) {
    left = Math.max(16, info.x - cardWidth - 14);
  }
  let top = info.y + 14;
  if (top + cardHeightEst > vh - 16) {
    top = Math.max(16, info.y - cardHeightEst - 12);
  }

  return createPortal(
    <div
      role="tooltip"
      style={{ left, top, width: cardWidth }}
      className="fixed z-[60] pointer-events-none bg-white border border-[#B8D0EC] rounded-xl shadow-lg p-3.5 space-y-2 text-left"
    >
      <div className="space-y-0.5">
        <div className="flex items-center gap-2 text-[11px] text-[#697D9B] tabular-nums">
          <span>{info.kind === 'project' ? '项目' : '任务'}</span>
          <span aria-hidden="true">·</span>
          <span className="font-semibold text-[#0F2544]">{info.priority}</span>
          <span aria-hidden="true">·</span>
          <span className={`font-semibold ${TONE_CLS[info.statusTone || 'normal']}`}>
            {info.statusLabel}
          </span>
        </div>
        <div className="text-[13px] font-semibold text-[#0F2544] leading-snug">{info.title}</div>
        {info.subtitle && (
          <div className="text-[12px] text-[#465B78] line-clamp-2 leading-relaxed">{info.subtitle}</div>
        )}
      </div>

      <div className="border-t border-[#E8EFF8] pt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[12px] tabular-nums">
        <div className="text-[#697D9B]">责任/执行</div>
        <div className="text-[#0F2544] font-medium truncate text-right">{info.ownerLabel}</div>
        <div className="text-[#697D9B]">计划排期</div>
        <div className="text-[#0F2544] font-medium text-right">{info.dateRange}</div>
        {info.progressText && (
          <>
            <div className="text-[#697D9B]">当前进度</div>
            <div className="text-[#21569E] font-semibold text-right">{info.progressText}</div>
          </>
        )}
      </div>

      {info.warnings && info.warnings.length > 0 && (
        <div className="border-t border-[#E8EFF8] pt-2 space-y-1">
          {info.warnings.map((w, i) => (
            <div key={i} className="text-[11px] text-rose-700 bg-rose-50 border border-rose-200 rounded-md px-2 py-1 leading-snug">
              {w}
            </div>
          ))}
        </div>
      )}

      {info.note && (
        <div className="text-[11px] text-[#465B78] border-t border-[#E8EFF8] pt-1.5 leading-snug line-clamp-2">
          {info.note}
        </div>
      )}
    </div>,
    document.body
  );
}

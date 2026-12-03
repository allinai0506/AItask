import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';

interface TopLayerToastProps {
  text: string;
  tone?: 'info' | 'success' | 'warning';
  variant?: 'desktop' | 'pda';
  onClose: () => void;
  onPauseChange?: (paused: boolean) => void;
}

export function TopLayerToast({
  text,
  tone = 'info',
  variant = 'desktop',
  onClose,
  onPauseChange,
}: TopLayerToastProps) {
  const elRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;

    const popoverEl = el as HTMLDivElement & {
      showPopover?: () => void;
      hidePopover?: () => void;
    };

    if (typeof popoverEl.showPopover === 'function') {
      try {
        if (!el.matches(':popover-open')) {
          popoverEl.showPopover();
        }
      } catch {
        // Fallback to fixed z-50 positioning if popover API throws
      }
    }

    return () => {
      if (typeof popoverEl.hidePopover === 'function') {
        try {
          if (el.matches(':popover-open')) {
            popoverEl.hidePopover();
          }
        } catch {
          // Ignore already-closed popover cleanup
        }
      }
    };
  }, [text, tone]);

  const positionAndThemeClass =
    variant === 'pda'
      ? 'haflow-toast--pda bg-amber-400 text-slate-950 font-semibold border border-amber-500/40 shadow-lg'
      : 'haflow-toast--desktop bg-[#0D306F] text-white border border-[#21569E]/60 shadow-lg';

  return (
    <div
      ref={elRef}
      popover="manual"
      role={tone === 'warning' ? 'alert' : 'status'}
      aria-live={tone === 'warning' ? 'assertive' : 'polite'}
      aria-atomic="true"
      onMouseEnter={() => onPauseChange?.(true)}
      onMouseLeave={() => onPauseChange?.(false)}
      onFocus={() => onPauseChange?.(true)}
      onBlur={() => onPauseChange?.(false)}
      className={`haflow-toast px-4 py-3 rounded-lg flex items-center justify-between gap-4 ${positionAndThemeClass}`}
    >
      <span className="text-[13px] leading-relaxed">{text}</span>
      <button
        type="button"
        onClick={onClose}
        className={variant === 'pda' ? 'text-slate-900 hover:text-slate-700 shrink-0' : 'text-slate-300 hover:text-white shrink-0'}
        aria-label="关闭提示"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}

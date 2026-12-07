import { AlertTriangle, HelpCircle } from 'lucide-react';
import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getGlossaryEntry, ResolvedTooltip, resolveTooltipForElement } from '../../utils/tooltipGlossary';

interface ActiveTip {
  anchor: HTMLElement;
  tooltip: ResolvedTooltip;
}

/**
 * Mounts once at the root of the application.
 * Renders accessible, viewport-aware Kármán Line tooltips ONLY when the user
 * hovers or focuses an explicit `?` help icon (`[data-tooltip-trigger="help"]`).
 */
export function GlobalTooltipProvider() {
  const [active, setActive] = useState<ActiveTip | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number; placement: 'top' | 'bottom' }>({
    top: -9999,
    left: -9999,
    placement: 'top',
  });
  const tipRef = useRef<HTMLDivElement | null>(null);
  const showTimerRef = useRef<number | null>(null);
  const activeAnchorRef = useRef<HTMLElement | null>(null);

  const clearTimer = () => {
    if (showTimerRef.current !== null) {
      window.clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
  };

  const hideTip = () => {
    clearTimer();
    activeAnchorRef.current = null;
    setActive(null);
  };

  useEffect(() => {
    const showForEventTarget = (target: EventTarget | null) => {
      const resolved = resolveTooltipForElement(target);
      if (!resolved) {
        if (activeAnchorRef.current) hideTip();
        return;
      }
      if (activeAnchorRef.current === resolved.anchor) return;

      clearTimer();
      activeAnchorRef.current = resolved.anchor;
      setActive(resolved);
    };

    const onMouseOver = (e: MouseEvent) => {
      showForEventTarget(e.target);
    };

    const onMouseOut = (e: MouseEvent) => {
      const anchor = activeAnchorRef.current;
      if (!anchor) return;
      const related = e.relatedTarget as Node | null;
      if (related && anchor.contains(related)) return;
      const targetNode = e.target as Node | null;
      if (targetNode && anchor.contains(targetNode)) {
        hideTip();
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement && e.target.matches('[data-tooltip-trigger="help"]')) {
        showForEventTarget(e.target);
      }
    };

    const onFocusOut = () => {
      hideTip();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hideTip();
    };

    const onDismiss = () => {
      if (activeAnchorRef.current) hideTip();
    };

    document.addEventListener('mouseover', onMouseOver, true);
    document.addEventListener('mouseout', onMouseOut, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('mousedown', onDismiss, true);
    window.addEventListener('scroll', onDismiss, true);
    window.addEventListener('resize', onDismiss);

    return () => {
      clearTimer();
      document.removeEventListener('mouseover', onMouseOver, true);
      document.removeEventListener('mouseout', onMouseOut, true);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('mousedown', onDismiss, true);
      window.removeEventListener('scroll', onDismiss, true);
      window.removeEventListener('resize', onDismiss);
    };
  }, []);

  useLayoutEffect(() => {
    if (!active || !tipRef.current) return;
    const anchorRect = active.anchor.getBoundingClientRect();
    const tipRect = tipRef.current.getBoundingClientRect();
    const gap = 8;
    const margin = 12;

    let placement: 'top' | 'bottom' = 'top';
    let top = anchorRect.top - tipRect.height - gap;
    if (top < margin) {
      placement = 'bottom';
      top = anchorRect.bottom + gap;
      if (top + tipRect.height > window.innerHeight - margin) {
        top = Math.max(margin, window.innerHeight - tipRect.height - margin);
      }
    }

    let left = anchorRect.left + anchorRect.width / 2 - tipRect.width / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - tipRect.width - margin));

    setCoords({ top, left, placement });
  }, [active]);

  if (!active || typeof document === 'undefined') return null;

  const isCaution = active.tooltip.tone === 'caution';
  const portalTarget = active.anchor.closest<HTMLElement>('dialog[open]') || document.body;

  return createPortal(
    <div
      ref={tipRef}
      role="tooltip"
      data-testid="global-tooltip"
      style={{ top: `${coords.top}px`, left: `${coords.left}px` }}
      className={`fixed z-[9999] pointer-events-none max-w-[310px] rounded-lg px-3 py-2 shadow-lg border text-left transition-opacity duration-100 ${
        isCaution
          ? 'bg-[#450A0A] border-red-400/50 text-red-50'
          : 'bg-[#0F2544] border-[#2C4E80] text-white'
      }`}
    >
      <div className="flex items-start gap-1.5 text-[12px] font-semibold leading-snug">
        {isCaution && <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0 mt-0.5" aria-hidden="true" />}
        <span>{active.tooltip.title}</span>
      </div>
      <div className={`mt-1 text-[12px] leading-relaxed ${isCaution ? 'text-red-100/95' : 'text-[#DCE5F2]'}`}>
        {active.tooltip.description}
      </div>
      {active.tooltip.extraNotes && active.tooltip.extraNotes.length > 0 && (
        <div
          className={`mt-1.5 pt-1.5 border-t space-y-1 text-[11px] leading-relaxed ${
            isCaution ? 'border-red-400/30 text-red-100/90' : 'border-white/15 text-[#B8D0EC]'
          }`}
        >
          {active.tooltip.extraNotes.map((note) => (
            <div key={note.term}>
              <span className="font-semibold text-white">{note.term}</span>：{note.text}
            </div>
          ))}
        </div>
      )}
    </div>,
    portalTarget
  );
}

/**
 * Visible `?` help icon. Hovering or focusing this `?` icon is the ONLY trigger for tooltips.
 * Safe to place inside or beside <button>, <label>, tabs, headings, and cards.
 */
export function HelpTip({
  term,
  terms,
  title,
  content,
  tone = 'info',
  invert = false,
  className = '',
}: {
  term?: string;
  terms?: string[];
  title?: string;
  content?: string;
  tone?: 'info' | 'caution';
  invert?: boolean;
  className?: string;
}) {
  const entry = term ? getGlossaryEntry(term) : undefined;
  const resolvedTitle = title || (entry ? `${entry.term} · ${entry.fullName}` : undefined);
  const resolvedContent = content || entry?.summary;
  const termsCsv = terms && terms.length > 0 ? terms.join(',') : undefined;

  if (!resolvedContent && !term && !termsCsv) return null;

  const colorCls = invert
    ? 'text-white/80 hover:text-white focus:text-white focus:ring-white/60'
    : tone === 'caution'
      ? 'text-red-500/80 hover:text-red-700 focus:text-red-700 focus:ring-red-400'
      : 'text-[#697D9B] hover:text-[#21569E] focus:text-[#21569E] focus:ring-[#21569E]';

  return (
    <span
      role="img"
      tabIndex={0}
      data-tooltip-trigger="help"
      data-term={term}
      data-terms={termsCsv}
      data-tooltip={resolvedContent}
      data-tooltip-title={resolvedTitle}
      data-tooltip-tone={tone}
      aria-label={resolvedTitle ? `说明：${resolvedTitle}` : '查看术语与操作说明'}
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
      }}
      onMouseDown={(e) => {
        e.stopPropagation();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.stopPropagation();
          e.preventDefault();
        }
      }}
      className={`inline-flex items-center justify-center align-middle shrink-0 cursor-help rounded-full transition-colors focus:outline-none focus:ring-1 ${colorCls} ${className}`}
    >
      <HelpCircle className="w-3.5 h-3.5 pointer-events-none" aria-hidden="true" />
    </span>
  );
}

/**
 * Renders a technical term label followed by a visible `?` icon.
 * Hovering the term text itself does NOT open a tooltip; only hovering the `?` icon does.
 */
export function TermTip({
  term,
  label,
  invert = false,
  className = '',
}: {
  term: string;
  label?: string;
  showIcon?: boolean;
  invert?: boolean;
  className?: string;
}) {
  return (
    <span className={`inline-flex items-center gap-1 ${className}`}>
      <span>{label || term}</span>
      <HelpTip term={term} invert={invert} />
    </span>
  );
}

/**
 * Renders children followed by an explicit `?` help icon.
 * Never triggers tooltip when hovering children directly.
 */
export function TooltipWrap({
  title,
  content,
  tone = 'info',
  invert = false,
  children,
  className = 'inline-flex items-center gap-1',
}: {
  title?: string;
  content: string;
  tone?: 'info' | 'caution';
  invert?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={className}>
      {children}
      <HelpTip title={title} content={content} tone={tone} invert={invert} />
    </span>
  );
}

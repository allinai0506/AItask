import { X } from 'lucide-react';
import { ReactNode, useEffect, useRef } from 'react';
import { useIsModuleActive } from '../../utils/moduleVisibility';

export type NativeDialogVariant = 'center' | 'top' | 'command' | 'drawer-right' | 'drawer-left' | 'bottom-sheet';

interface NativeDialogProps {
  open: boolean;
  onClose: () => void;
  variant?: NativeDialogVariant;
  closedBy?: 'any' | 'closerequest' | 'none';
  backdropTone?: 'subtle' | 'default' | 'dark';
  ariaLabel?: string;
  ariaLabelledBy?: string;
  className?: string;
  title?: string;
  maxWidthClass?: string;
  children: ReactNode;
}

const VARIANT_CLASSES: Record<NativeDialogVariant, string> = {
  center: 'm-auto w-[calc(100vw-2rem)]',
  top: 'mx-auto mt-[8dvh] mb-auto w-[calc(100vw-2rem)]',
  command: 'mx-auto mt-[min(12dvh,96px)] mb-auto w-[calc(100vw-2rem)]',
  'bottom-sheet': 'mx-auto mt-auto mb-3 sm:my-auto w-[calc(100vw-1.5rem)]',
  'drawer-right': 'ml-auto mr-0 my-0 h-dvh w-full',
  'drawer-left': 'mr-auto ml-0 my-0 h-dvh',
};

const BACKDROP_TONE_CLASSES: Record<'subtle' | 'default' | 'dark', string> = {
  subtle: 'haflow-dialog--subtle',
  default: 'haflow-dialog--default',
  dark: 'haflow-dialog--dark',
};

export function NativeDialog({
  open, onClose, variant = 'center', closedBy = 'any', backdropTone = 'default',
  ariaLabel, ariaLabelledBy, className = '', title, maxWidthClass = '', children,
}: NativeDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const isModuleActive = useIsModuleActive();
  const effectiveOpen = open && isModuleActive;

  useEffect(() => {
    if (open && !isModuleActive) onCloseRef.current();
  }, [open, isModuleActive]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!effectiveOpen || !el) return;
    if (!el.open) el.showModal();
    return () => { if (el.open) el.close(); };
  }, [effectiveOpen]);

  if (!effectiveOpen) return null;

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: closedBy } as Record<string, string>)}
      aria-label={ariaLabel || title}
      aria-labelledby={ariaLabelledBy}
      onCancel={(e) => { if (closedBy === 'none') e.preventDefault(); }}
      onClose={() => onCloseRef.current()}
      onClick={(e) => {
        const el = dialogRef.current;
        if (!el || closedBy !== 'any' || e.target !== el || e.detail === 0) return;
        const r = el.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) el.close();
      }}
      className={`haflow-dialog ${BACKDROP_TONE_CLASSES[backdropTone]} ${variant === 'drawer-right' ? 'haflow-dialog--drawer-right' : ''} ${VARIANT_CLASSES[variant]} ${maxWidthClass} ${className}`.trim()}
    >
      {title ? (
        <div className="bg-white border border-slate-200 rounded-lg w-full shadow-xl overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900 truncate">{title}</h2>
            <button type="button" onClick={onClose} aria-label="关闭" className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-100 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="p-5 max-h-[82dvh] overflow-y-auto">{children}</div>
        </div>
      ) : children}
    </dialog>
  );
}

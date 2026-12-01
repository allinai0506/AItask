import { ReactNode, useEffect, useRef } from 'react';

export type NativeDialogVariant = 'center' | 'top' | 'drawer-right' | 'drawer-left' | 'bottom-sheet';

interface NativeDialogProps {
  open: boolean;
  onClose: () => void;
  variant?: NativeDialogVariant;
  closedBy?: 'any' | 'closerequest' | 'none';
  backdropTone?: 'subtle' | 'default' | 'dark';
  ariaLabel?: string;
  ariaLabelledBy?: string;
  className?: string;
  children: ReactNode;
}

const VARIANT_CLASSES: Record<NativeDialogVariant, string> = {
  center: 'm-auto w-[calc(100vw-2rem)]',
  top: 'mx-auto mt-[8dvh] mb-auto w-[calc(100vw-2rem)]',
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
  open,
  onClose,
  variant = 'center',
  closedBy = 'any',
  backdropTone = 'default',
  ariaLabel,
  ariaLabelledBy,
  className = '',
  children,
}: NativeDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const el = dialogRef.current;
    if (!open || !el) return;

    if (!el.open) {
      el.showModal();
    }

    return () => {
      if (el.open) {
        el.close();
      }
    };
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: closedBy } as Record<string, string>)}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      onCancel={(e) => {
        if (closedBy === 'none') {
          e.preventDefault();
        }
      }}
      onClose={() => {
        onCloseRef.current();
      }}
      onClick={(e) => {
        const el = dialogRef.current;
        if (!el || closedBy !== 'any' || e.target !== el || e.detail === 0) return;
        const rect = el.getBoundingClientRect();
        const clickedBackdrop =
          e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom;
        if (clickedBackdrop) {
          el.close();
        }
      }}
      className={`haflow-dialog ${BACKDROP_TONE_CLASSES[backdropTone]} ${VARIANT_CLASSES[variant]} ${className}`.trim()}
    >
      {children}
    </dialog>
  );
}

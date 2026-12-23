'use client';

import { type ReactNode, useEffect, useId, useRef } from 'react';
import { useUiText } from './text';

export interface ModalProps {
  /** Accessible name of the dialog (the title's text when there is one). */
  label: string;
  onClose: () => void;
  /** A title bar with this title and a close button that closes like Esc (41-base-components). */
  title?: ReactNode;
  /** With a title, what sits before the close button: a `Menu` with the seldom used actions. */
  actions?: ReactNode;
  /** Actions at the bottom of the dialog. */
  footer?: ReactNode;
  /** `small` for a question, a code or a welcome; `wide` for a list or a form of several columns. */
  size?: 'small' | 'normal' | 'wide';
  children: ReactNode;
}

/**
 * A modal dialog: native `<dialog>` with `showModal()` (inert page, Esc closes, focus returns to
 * what had it when it closes). Moved from `apps/web/app/ui.tsx` (05) to `@superbaileys/ui`
 * (41-base-components, AD-057); without `title` and `footer` it looks and behaves as before.
 * Styles: `@superbaileys/ui/modal.css`.
 */
export function Modal({
  label,
  onClose,
  title,
  actions,
  footer,
  size = 'normal',
  children,
}: ModalProps) {
  const words = useUiText();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal();
    // Avoid focusing a destructive action or the first transfer target on open.
    dialog?.focus();
    return () => {
      dialog?.close();
      // ui-guidelines Focus 5: back to what opened it (React may have removed the dialog already)
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog
      className={`modal${size === 'normal' ? '' : ` modal-${size}`}`}
      ref={ref}
      aria-label={title ? undefined : label}
      aria-labelledby={title ? titleId : undefined}
      onKeyDown={(e) => {
        // Esc is taken here, before the browser's own close: that one closes, in one press, a dialog and
        // the one it had just opened to ask, and after a few refusals it stops asking
        if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) onClose();
      }}
      onCancel={(e) => {
        // `onClose` may refuse (a send is running): the owner removes the dialog, not the browser
        e.preventDefault();
        onClose();
      }}
      onClose={(e) => {
        // after a few refusals in a row the browser closes it anyway: still ours, so it opens again,
        // under the dialogs opened from it
        const dialog = e.currentTarget;
        if (e.target !== dialog || dialog.open || !dialog.isConnected) return;
        const above = [...dialog.querySelectorAll<HTMLDialogElement>('dialog[open]')];
        for (const d of [dialog, ...above]) {
          d.close();
          d.showModal();
        }
      }}
    >
      {title !== undefined && (
        <header className="modal-head">
          <h2 id={titleId}>{title}</h2>
          {actions}
          <button
            type="button"
            className="modal-close"
            aria-label={words.close}
            title={words.close}
            onClick={onClose}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path
                d="M6 6l12 12M18 6L6 18"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </header>
      )}
      {children}
      {footer !== undefined && <footer className="modal-foot">{footer}</footer>}
    </dialog>
  );
}

'use client';

import { type ReactNode, type SyntheticEvent, useEffect, useId, useRef } from 'react';
import { useUiText } from './text';

/** At or below this width the panel is a modal sheet; above it, docked beside the content. */
export const SIDE_PANEL_SHEET_MEDIA = '(max-width: 820px)';

/** Not from a dialog opened over the panel, which closes alone. */
const isOwn = (e: SyntheticEvent) =>
  e.target instanceof Element && e.target.closest('dialog') === e.currentTarget;

export interface SidePanelProps {
  open: boolean;
  /** Called for the close button, Esc and, when it is a sheet, a press on the backdrop. */
  onClose: () => void;
  title: ReactNode;
  /** Accessible name when the title is not plain text. */
  label?: string;
  /** Always the modal sheet, over the content: what is under it keeps its layout. */
  over?: boolean;
  /** The content fills the height of the panel and says itself what scrolls in it (a chat). */
  fill?: boolean;
  /** What sits before the close button: a `Menu` with the seldom used actions. */
  actions?: ReactNode;
  /** Actions at the bottom (save, cancel). */
  footer?: ReactNode;
  children: ReactNode;
}

/**
 * A panel beside the content (41-base-components, AD-057): docked and non-modal above 820 px,
 * so the page next to it stays usable, and a modal sheet from the right at 820 px or less, or at
 * every size with `over`. One `<dialog>` switches between `show()` and `showModal()` without
 * remounting its content, so what was typed survives a rotation or a resize. Focus goes to the
 * panel when it opens and back to what had it when it closes. A panel that docks is the last child
 * of a `.side-panel-host`.
 * Styles: `@superbaileys/ui/side-panel.css`.
 */
export function SidePanel({
  open,
  onClose,
  title,
  label,
  over = false,
  fill = false,
  actions,
  footer,
  children,
}: SidePanelProps) {
  const words = useUiText();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const opener = useRef<HTMLElement | null>(null);
  const latest = useRef(onClose);
  latest.current = onClose;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const query = window.matchMedia(SIDE_PANEL_SHEET_MEDIA);
    const place = () => {
      if (!open) return;
      const sheet = over || query.matches;
      const isModal = dialog.matches(':modal');
      if (dialog.open && isModal === sheet) return;
      const inside = dialog.contains(document.activeElement);
      if (dialog.open) dialog.close();
      if (sheet) dialog.showModal();
      else dialog.show();
      // a switch keeps focus inside; a first open focuses the panel, never a field (no phone keyboard)
      if (!inside) dialog.focus();
    };
    if (open) {
      const active = document.activeElement;
      if (!dialog.open && active instanceof HTMLElement && !dialog.contains(active))
        opener.current = active;
      place();
      query.addEventListener('change', place);
      return () => query.removeEventListener('change', place);
    }
    if (dialog.open) {
      const hadFocus =
        !document.activeElement ||
        document.activeElement === document.body ||
        dialog.contains(document.activeElement);
      dialog.close();
      const back = opener.current;
      opener.current = null;
      if (hadFocus && back?.isConnected) back.focus();
    }
    return undefined;
  }, [open, over]);

  return (
    <dialog
      ref={ref}
      className={`side-panel${fill ? ' side-panel-fill' : ''}`}
      aria-labelledby={label ? undefined : titleId}
      aria-label={label}
      tabIndex={-1}
      onCancel={(e) => {
        if (!isOwn(e)) return;
        e.preventDefault();
        latest.current();
      }}
      onKeyDown={(e) => {
        // a non-modal dialog gets no `cancel` from Esc
        if (e.key === 'Escape' && !e.defaultPrevented && isOwn(e)) {
          e.preventDefault();
          latest.current();
        }
      }}
      onClick={(e) => {
        // the backdrop of the sheet: a click on the dialog box itself, outside its content
        if (e.target === e.currentTarget && ref.current?.matches(':modal')) latest.current();
      }}
    >
      <div className="side-panel-box">
        <header className="side-panel-head">
          <h2 id={titleId}>{title}</h2>
          {actions}
          <button
            type="button"
            className="side-panel-close"
            aria-label={words.close}
            title={words.close}
            onClick={() => latest.current()}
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
        <div className="side-panel-body">{children}</div>
        {footer !== undefined && <footer className="side-panel-foot">{footer}</footer>}
      </div>
    </dialog>
  );
}

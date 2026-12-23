'use client';

import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { listMove } from './chips';

export interface MenuItem {
  /** Stable key. */
  id: string;
  label: string;
  onSelect: () => void;
  /** A switch item (`menuitemcheckbox`): shows its state and stays a toggle. */
  checked?: boolean;
  disabled?: boolean;
  /** Drawn before the label. */
  icon?: ReactNode;
  /** Drawn at the end of the line: the keys that do the same. */
  hint?: ReactNode;
  /** What removes something: in red, always the last of the list. */
  danger?: boolean;
}

export interface MenuProps {
  /** Accessible name and tooltip of the button, e.g. "More options". */
  label: string;
  items: MenuItem[];
  /** The button's content; three dots by default. */
  icon?: ReactNode;
  className?: string;
  /** Does not open for now; the button keeps its focus. */
  disabled?: boolean;
}

/** The items of an open menu, in order. */
function itemsOf(list: HTMLElement | null): HTMLElement[] {
  return Array.from(list?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? []);
}

/** The keys of an open menu: ↑/↓, Home and End move, Esc and Tab close. */
function menuKeys(
  e: React.KeyboardEvent,
  list: HTMLElement | null,
  close: (refocus: boolean) => void,
) {
  const els = itemsOf(list);
  const next = listMove(els.indexOf(document.activeElement as HTMLElement), e.key, els.length);
  if (next !== null) {
    e.preventDefault();
    els[next]?.focus();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    close(true);
  } else if (e.key === 'Tab') close(false);
}

function MenuLines({ items, close }: { items: MenuItem[]; close: (refocus: boolean) => void }) {
  return items.map((it) => (
    <button
      key={it.id}
      type="button"
      {...(it.checked === undefined
        ? { role: 'menuitem' }
        : { role: 'menuitemcheckbox', 'aria-checked': it.checked })}
      disabled={it.disabled}
      tabIndex={-1}
      className={`ui-menu-item${it.danger ? ' ui-menu-danger' : ''}`}
      onClick={() => {
        close(true);
        it.onSelect();
      }}
    >
      {it.icon}
      <span className="ui-menu-label">{it.label}</span>
      {it.hint}
      {it.checked !== undefined && (
        <span className={`ui-menu-switch${it.checked ? ' on' : ''}`} aria-hidden="true" />
      )}
    </button>
  ));
}

/**
 * A "more options" menu (48-screen-layout, AD-062): a button that opens a list of actions in the
 * top layer (popover), so no scroll box cuts it. It opens below the button, or above it when there
 * is no room below. Opening focuses the first item; ↑/↓, Home and End move; Enter or Space runs
 * the item and closes; Esc, Tab or a click outside closes and focus goes back to the button.
 * Styles: `@superbaileys/ui/menu.css`.
 */
export function Menu({ label, items, icon, className, disabled = false }: MenuProps) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();

  function close(refocus: boolean) {
    const el = list.current;
    if (el?.matches(':popover-open')) el.hidePopover();
    setOpen(false);
    if (refocus) button.current?.focus();
  }

  useEffect(() => {
    const el = list.current;
    const b = button.current;
    if (!open || !el || !b) return;
    if (!el.matches(':popover-open')) el.showPopover();
    const r = b.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const below = r.bottom + 6;
    const above = r.top - 6 - h;
    el.style.top = `${Math.round(below + h > window.innerHeight - 8 && above >= 8 ? above : below)}px`;
    el.style.left = `${Math.round(Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)))}px`;
    itemsOf(el)[0]?.focus();
    const onToggle = (e: Event) => {
      // light dismiss (a click outside) closes the popover by itself
      if ((e as ToggleEvent).newState !== 'closed') return;
      setOpen(false);
      // a click on nothing focusable would leave focus on the page: give it back (criterion 22)
      const at = document.activeElement;
      if (!at || at === document.body || el.contains(at)) b.focus();
    };
    el.addEventListener('toggle', onToggle);
    return () => el.removeEventListener('toggle', onToggle);
  }, [open]);

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`ui-menu-button${icon ? '' : ' ui-menu-dots'}${className ? ` ${className}` : ''}`}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        aria-disabled={disabled || undefined}
        onClick={() => (open ? close(true) : !disabled && setOpen(true))}
      >
        {icon ?? (
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path
              d="M5 12h.01M12 12h.01M19 12h.01"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
            />
          </svg>
        )}
      </button>
      <div
        ref={list}
        id={id}
        popover="auto"
        role="menu"
        aria-label={label}
        className="ui-menu"
        tabIndex={-1}
        onKeyDown={(e) => menuKeys(e, list.current, close)}
      >
        {open && <MenuLines items={items} close={close} />}
      </div>
    </>
  );
}

/**
 * The same list opened at a point by a right click (98-flow-editor-full-page): everything in it
 * must also be reachable without one. Focus goes back to what had it.
 */
export function ContextMenu({
  label,
  items,
  at,
  onClose,
}: {
  label: string;
  items: MenuItem[];
  /** Where on the window, in pixels. */
  at: { x: number; y: number };
  onClose: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const before = useRef<Element | null>(null);
  const latest = useRef(onClose);
  latest.current = onClose;

  function close(refocus: boolean) {
    const el = list.current;
    if (el?.matches(':popover-open')) el.hidePopover();
    if (refocus && before.current instanceof HTMLElement) before.current.focus();
    latest.current();
  }

  useEffect(() => {
    const el = list.current;
    if (!el) return;
    if (!el.contains(document.activeElement)) before.current = document.activeElement;
    if (!el.matches(':popover-open')) el.showPopover();
    const place = (from: number, size: number, room: number) =>
      `${Math.round(Math.max(8, Math.min(from, room - size - 8)))}px`;
    el.style.left = place(at.x, el.offsetWidth, window.innerWidth);
    el.style.top = place(at.y, el.offsetHeight, window.innerHeight);
    itemsOf(el)[0]?.focus();
    const onToggle = (e: Event) => {
      if ((e as ToggleEvent).newState === 'closed') latest.current();
    };
    el.addEventListener('toggle', onToggle);
    return () => el.removeEventListener('toggle', onToggle);
  }, [at.x, at.y]);

  return (
    <div
      ref={list}
      popover="auto"
      role="menu"
      aria-label={label}
      className="ui-menu"
      tabIndex={-1}
      onKeyDown={(e) => menuKeys(e, list.current, close)}
    >
      <MenuLines items={items} close={close} />
    </div>
  );
}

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
}

/**
 * A "more options" menu (48-screen-layout, AD-062): a button that opens a list of actions in the
 * top layer (popover), so no scroll box cuts it. Opening focuses the first item; ↑/↓, Home and
 * End move; Enter or Space runs the item and closes; Esc, Tab or a click outside closes and focus
 * goes back to the button. Styles: `@superbaileys/ui/menu.css`.
 */
/** The items of an open menu, in order. */
function itemsOf(list: HTMLElement | null): HTMLElement[] {
  return Array.from(list?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? []);
}

export function Menu({ label, items, icon, className }: MenuProps) {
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
    el.style.top = `${Math.round(r.bottom + 6)}px`;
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

  function onKeyDown(e: React.KeyboardEvent) {
    const els = itemsOf(list.current);
    const at = els.indexOf(document.activeElement as HTMLElement);
    const next = listMove(at, e.key, els.length);
    if (next !== null) {
      e.preventDefault();
      els[next]?.focus();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'Tab') {
      close(false);
    }
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`ui-menu-button${className ? ` ${className}` : ''}`}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => (open ? close(true) : setOpen(true))}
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
        onKeyDown={onKeyDown}
      >
        {open &&
          items.map((it) => (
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
              {it.checked !== undefined && (
                <span className={`ui-menu-switch${it.checked ? ' on' : ''}`} aria-hidden="true" />
              )}
            </button>
          ))}
      </div>
    </>
  );
}

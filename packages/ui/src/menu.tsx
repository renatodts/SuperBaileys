'use client';

import { Fragment, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { listMove } from './chips';

export interface MenuItem {
  /** Stable key. */
  id: string;
  label: string;
  /** What it does; an item with `href` may have none. */
  onSelect?: () => void;
  /** The item is a link to this address, which also opens in a new tab. */
  href?: string;
  /** The link leads to the page that is open. */
  current?: boolean;
  /** One of several choices (`menuitemradio`): the chosen one has a tick. */
  chosen?: boolean;
  /** Items in a row with the same group are drawn together, under this heading and between lines. */
  group?: string;
  /**
   * With `group` and `chosen`: the group is one row, its heading and a button with only the icon of each
   * choice. Picking one leaves the menu open, so the person sees what it did.
   */
  compact?: boolean;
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
  const at = document.activeElement as HTMLElement;
  // a row of icons is walked with ←/→ too, and never left with them
  const row = at?.closest('.ui-menu-row');
  const beside = e.key === 'ArrowLeft' ? 'ArrowUp' : e.key === 'ArrowRight' ? 'ArrowDown' : null;
  if (row && beside) {
    e.preventDefault();
    const choices = itemsOf(row as HTMLElement);
    choices[listMove(choices.indexOf(at), beside, choices.length) ?? 0]?.focus();
    return;
  }
  // for ↑ and ↓ the row is one stop, on the choice that holds
  const els = itemsOf(list).filter(
    (el) =>
      el === at ||
      !el.matches('.ui-menu-choice') ||
      (el.getAttribute('aria-checked') === 'true' && el.closest('.ui-menu-row') !== row),
  );
  const next = listMove(els.indexOf(at), e.key, els.length);
  if (next !== null) {
    e.preventDefault();
    els[next]?.focus();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    close(true);
  } else if (e.key === 'Tab') close(false);
  else if (e.key === ' ' && document.activeElement instanceof HTMLAnchorElement) {
    // a button takes Space by itself, a link does not
    e.preventDefault();
    document.activeElement.click();
  }
}

type Close = (refocus: boolean) => void;

function MenuIcon({ item: it }: { item: MenuItem }) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={!!it.chosen}
      aria-label={it.label}
      title={it.label}
      tabIndex={-1}
      className="ui-menu-choice"
      disabled={it.disabled}
      onClick={() => it.onSelect?.()}
    >
      {it.icon}
    </button>
  );
}

function MenuLine({ item: it, close }: { item: MenuItem; close: Close }) {
  const line = {
    tabIndex: -1,
    className: `ui-menu-item${it.danger ? ' ui-menu-danger' : ''}`,
    onClick: () => {
      close(true);
      it.onSelect?.();
    },
  };
  const inside = (
    <>
      {it.icon}
      <span className="ui-menu-label">{it.label}</span>
      {it.hint}
      {it.checked !== undefined && (
        <span className={`ui-menu-switch${it.checked ? ' on' : ''}`} aria-hidden="true" />
      )}
      {it.chosen && (
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path
            d="m5 12 5 5L20 7"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </>
  );
  if (it.href)
    return (
      <a role="menuitem" href={it.href} aria-current={it.current ? 'page' : undefined} {...line}>
        {inside}
      </a>
    );
  return (
    <button
      type="button"
      {...(it.chosen !== undefined
        ? { role: 'menuitemradio', 'aria-checked': it.chosen }
        : it.checked !== undefined
          ? { role: 'menuitemcheckbox', 'aria-checked': it.checked }
          : { role: 'menuitem' })}
      disabled={it.disabled}
      {...line}
    >
      {inside}
    </button>
  );
}

function MenuLines({ items, close }: { items: MenuItem[]; close: Close }) {
  const runs: MenuItem[][] = [];
  for (const it of items) {
    const last = runs.at(-1);
    if (last && last[0]?.group === it.group) last.push(it);
    else runs.push([it]);
  }
  return runs.map((run, i) => {
    const group = run[0]?.group;
    const compact = !!group && !!run[0]?.compact;
    const lines = run.map((it) =>
      compact ? (
        <MenuIcon key={it.id} item={it} />
      ) : (
        <MenuLine key={it.id} item={it} close={close} />
      ),
    );
    return (
      <Fragment key={run[0]?.id}>
        {i > 0 && <hr className="ui-menu-sep" />}
        {group ? (
          // biome-ignore lint/a11y/useSemanticElements: a fieldset is no part of a menu
          <div
            role="group"
            aria-label={group}
            className={`ui-menu-group${compact ? ' ui-menu-row' : ''}`}
          >
            <span className="ui-menu-heading" aria-hidden="true">
              {group}
            </span>
            {compact ? <span className="ui-menu-choices">{lines}</span> : lines}
          </div>
        ) : (
          lines
        )}
      </Fragment>
    );
  });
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
    el.style.top = `${Math.round(Math.max(8, below + h > window.innerHeight - 8 && above >= 8 ? above : Math.min(below, window.innerHeight - h - 8)))}px`;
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

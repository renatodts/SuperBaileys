'use client';

import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { listMove } from './chips';
import { type ComboGroup, comboRows, comboStart } from './combo';
import { placeList } from './place-list';
import { Bone, Bones, boneWidth, Skeleton } from './skeleton';

/** Room for about five options. */
const MIN_UNDER_PX = 200;

export interface ComboBoxProps {
  /** Of the text box, for the `htmlFor` of its label (never wrap this in a `<label>`). */
  id: string;
  value: string;
  /** What was typed or picked: any text is a value. */
  onChange: (value: string) => void;
  groups: readonly ComboGroup[];
  /** Accessible name of the list and of the button that opens it. */
  listLabel: string;
  /** Two ways of writing one option, to mark the current one. Default: the same text. */
  same?: (a: string, b: string) => boolean;
  /** In place of the list when it has nothing to show, null for no box at all; `typed`: because of what was typed. */
  empty: (typed: boolean) => ReactNode;
  loading?: boolean;
  onOpenChange?: (open: boolean) => void;
  placeholder?: string;
  maxLength?: number;
  disabled?: boolean;
  describedBy?: string;
}

/**
 * A text box that offers a list and searches it as the person types (133-model-picker). The list
 * helps and never refuses: any text stays. Esc gives back the value from before the typing; leaving
 * by Tab or a click keeps the text. The list is a popover (top layer) inside the dialog the box is
 * in. Rules in `combo.ts`. Styles: `@superbaileys/ui/combo-box.css`.
 */
export function ComboBox({
  id,
  value,
  onChange,
  groups,
  listLabel,
  same = Object.is,
  empty,
  loading,
  onOpenChange,
  placeholder,
  maxLength,
  disabled,
  describedBy,
}: ComboBoxProps) {
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  /** The value when the list opened, for Esc. */
  const before = useRef(value);
  /** The box just got the focus: the click that gave it selects the text. */
  const fresh = useRef(false);
  const [open, setOpen] = useState(false);
  /** What was typed since the list opened. */
  const [query, setQuery] = useState<string | null>(null);
  /** The row the arrows went to; null before any. */
  const [moved, setMoved] = useState<number | null>(null);
  const rows = open ? comboRows(groups, query) : [];
  const options = rows.flatMap((g) => g.options);
  const active = moved ?? comboStart(options, value, query, same);
  const marked = options[active];
  const nothing = open && !loading && options.length === 0 ? empty(!!query?.trim()) : null;
  const shown = open && (!!loading || options.length > 0 || nothing !== null);

  const show = (on: boolean) => {
    if (on === open) return;
    if (on) before.current = value;
    setQuery(null);
    setMoved(null);
    setOpen(on);
    onOpenChange?.(on);
  };
  const latest = useRef(show);
  latest.current = show;

  function place() {
    const el = list.current;
    const at = field.current?.getBoundingClientRect();
    if (!el || !at) return;
    const v = window.visualViewport;
    el.style.width = `${at.width}px`;
    el.style.maxHeight = '';
    const view = {
      left: v?.offsetLeft ?? 0,
      top: v?.offsetTop ?? 0,
      width: v?.width ?? window.innerWidth,
      height: v?.height ?? window.innerHeight,
    };
    // a shorter list under the box is better than a whole one over the rest of the form
    const under = view.top + view.height - at.bottom - 14;
    const height = under >= MIN_UNDER_PX ? Math.min(el.offsetHeight, under) : el.offsetHeight;
    // over the box it also leaves the field's name in sight
    const top = field.current?.labels?.[0]?.getBoundingClientRect().top ?? at.top;
    const p = placeList(
      { left: at.left, top, bottom: at.bottom },
      { width: el.offsetWidth, height },
      view,
    );
    el.style.left = `${p.left}px`;
    el.style.top = `${p.top}px`;
    el.style.maxHeight = `${p.maxHeight}px`;
  }

  // runs on every render while open: the rows found and the place change together
  useLayoutEffect(() => {
    const el = list.current;
    if (!open || !el) return;
    if (!el.matches(':popover-open')) el.showPopover();
    const top = el.scrollTop;
    place();
    el.scrollTop = top;
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the marked row comes into view when it changes, never while the person scrolls
  useLayoutEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: moved === null ? 'center' : 'nearest' });
  }, [open, marked, moved, loading]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `place` reads only refs
  useEffect(() => {
    if (!open) return;
    const move = (e: Event) => {
      if (e.target instanceof Node && list.current?.contains(e.target)) return;
      place();
    };
    // opened by its button on a phone the box has no focus, so no blur closes it
    const press = (e: Event) => {
      if (e.target instanceof Node && root.current?.contains(e.target)) return;
      latest.current(false);
    };
    document.addEventListener('scroll', move, true);
    document.addEventListener('pointerdown', press, true);
    window.addEventListener('resize', move);
    window.visualViewport?.addEventListener('resize', move);
    window.visualViewport?.addEventListener('scroll', move);
    return () => {
      document.removeEventListener('scroll', move, true);
      document.removeEventListener('pointerdown', press, true);
      window.removeEventListener('resize', move);
      window.visualViewport?.removeEventListener('resize', move);
      window.visualViewport?.removeEventListener('scroll', move);
    };
  }, [open]);

  function pick(option: string) {
    if (option !== value) onChange(option);
    show(false);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        show(true);
      }
      return;
    }
    if (e.key === 'Escape') {
      // only the list: the dialog closes on an Esc nobody took
      e.preventDefault();
      if (value !== before.current) onChange(before.current);
      show(false);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = listMove(active, e.key, options.length);
      if (next !== null) setMoved(next);
    } else if (e.key === 'Enter') {
      // never sends the form while the list is open
      e.preventDefault();
      if (marked !== undefined) pick(marked);
      else show(false);
    }
  }

  let at = -1;
  return (
    <div className="ui-combo" ref={root}>
      <input
        ref={field}
        id={id}
        type="text"
        role="combobox"
        aria-expanded={shown}
        aria-controls={shown ? listId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={open && marked !== undefined ? `${listId}-${active}` : undefined}
        aria-describedby={describedBy}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        value={value}
        placeholder={placeholder}
        maxLength={maxLength}
        disabled={disabled}
        onFocus={() => {
          fresh.current = true;
        }}
        onClick={(e) => {
          // typing then searches instead of adding to the model that is there
          if (fresh.current && e.currentTarget.selectionStart === e.currentTarget.selectionEnd)
            e.currentTarget.select();
          fresh.current = false;
          show(true);
        }}
        onChange={(e) => {
          show(true);
          setQuery(e.target.value);
          setMoved(null);
          onChange(e.target.value);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => show(false)}
      />
      <button
        type="button"
        className="ui-combo-open"
        aria-label={listLabel}
        title={listLabel}
        aria-expanded={shown}
        // the arrow keys of the box do the same
        tabIndex={-1}
        disabled={disabled}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          // on a phone the focus would open the keyboard over the list
          if (!open && !window.matchMedia?.('(pointer: coarse)').matches) field.current?.focus();
          show(!open);
        }}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {shown && (
        // biome-ignore lint/a11y/noStaticElementInteractions: the press must not take the focus from the box
        <div
          ref={list}
          popover="manual"
          // a box that scrolls is a stop of Tab by itself: the focus would go in and be lost
          tabIndex={-1}
          className="ui-combo-list"
          onMouseDown={(e) => e.preventDefault()}
        >
          {loading ? (
            <Skeleton status>
              <Bones n={4}>
                {(i) => (
                  <p className="ui-combo-bone">
                    <Bone w={boneWidth(i)} />
                  </p>
                )}
              </Bones>
            </Skeleton>
          ) : (
            options.length === 0 && (
              <p className="ui-combo-empty" role="status">
                {nothing}
              </p>
            )
          )}
          <div id={listId} role="listbox" aria-label={listLabel}>
            {!loading &&
              rows.map((g) => (
                // biome-ignore lint/a11y/useSemanticElements: a group of options, not of fields
                <div key={g.label ?? ''} role="group" aria-label={g.label}>
                  {g.label && (
                    <div className="ui-combo-group" aria-hidden="true">
                      {g.label}
                    </div>
                  )}
                  {g.options.map((o) => {
                    at += 1;
                    const i = at;
                    return (
                      // biome-ignore lint/a11y/useKeyWithClickEvents: the text box takes the keys
                      <div
                        key={o}
                        id={`${listId}-${i}`}
                        role="option"
                        tabIndex={-1}
                        aria-selected={i === active}
                        className={same(o, value) ? 'current' : undefined}
                        onClick={() => pick(o)}
                      >
                        {o}
                      </div>
                    );
                  })}
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}

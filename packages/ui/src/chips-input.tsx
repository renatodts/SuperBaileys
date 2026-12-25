'use client';

import {
  type ClipboardEvent,
  type FocusEvent,
  type KeyboardEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import {
  addChips,
  type Chip,
  chipsError,
  DEFAULT_SEPARATORS,
  foldLabel,
  listMove,
  matchSuggestions,
  splitAll,
  splitDraft,
} from './chips';
import { useUiText } from './text';

export interface ChipsInputProps {
  /** Accessible name of the text box (the field's label text). */
  label: string;
  items: Chip[];
  onChange: (items: Chip[]) => void;
  placeholder?: string;
  /** What ends a chip as it is typed or pasted. Default comma and line break. */
  separators?: readonly string[];
  /** Items to pick, with their database ids. */
  suggestions?: readonly Chip[];
  /** Only suggestions may become chips. */
  restricted?: boolean;
  /** A message for an item that is not valid, or null. Invalid chips are marked and the message shown. */
  validate?: (label: string) => string | null;
  max?: number;
  disabled?: boolean;
  id?: string;
  /** `aria-describedby` for a help line rendered elsewhere. */
  describedBy?: string;
}

/**
 * A list typed as chips (48-screen-layout, AD-062). A separator in the box (typed on any keyboard
 * or pasted), Enter or Tab makes the text a chip; Backspace in the empty box removes the last one;
 * the box's text becomes a chip on blur, so a save never loses it. With `suggestions`, a picked
 * chip keeps its id. Rules in `chips.ts`. Styles: `@superbaileys/ui/chips.css`.
 */
export function ChipsInput({
  label,
  items,
  onChange,
  placeholder,
  separators = DEFAULT_SEPARATORS,
  suggestions,
  restricted,
  validate,
  max,
  disabled,
  id,
  describedBy,
}: ChipsInputProps) {
  const words = useUiText();
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const box = useRef<HTMLInputElement>(null);
  const listId = useId();
  const errorId = useId();
  const options = suggestions ? matchSuggestions(suggestions, items, text) : [];
  const showList = open && options.length > 0 && !disabled;
  const list = useRef<HTMLDivElement>(null);
  // near the end of a dialog the list would open out of sight
  useEffect(() => {
    if (showList) list.current?.scrollIntoView({ block: 'nearest' });
  }, [showList]);
  const error = chipsError(items, validate);

  /** Adds `pieces`; what the field refused stays in the box. */
  function commit(pieces: string[], rest = '') {
    if (pieces.length === 0) {
      setText(rest);
      return;
    }
    const r = addChips(items, pieces, { suggestions, restricted, max });
    if (r.items.length !== items.length) onChange(r.items);
    setText([...r.left, rest].filter(Boolean).join(' ').trimStart());
    setActive(-1);
  }

  function pick(chip: Chip) {
    const r = addChips(items, [chip.label], { suggestions: [chip], max });
    if (r.items.length !== items.length) onChange(r.items);
    setText('');
    setActive(-1);
    box.current?.focus();
  }

  function remove(i: number) {
    onChange(items.filter((_, j) => j !== i));
    box.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (showList) {
      const next = listMove(active, e.key, options.length);
      if (next !== null && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        setActive(next);
        return;
      }
      if (e.key === 'Enter' && active >= 0 && options[active]) {
        e.preventDefault();
        pick(options[active]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        return;
      }
    }
    if ((e.key === 'Enter' || e.key === 'Tab') && text.trim()) {
      if (e.key === 'Enter') e.preventDefault();
      commit(splitAll(text, separators));
      return;
    }
    if (e.key === 'Backspace' && text === '' && items.length > 0) {
      e.preventDefault();
      onChange(items.slice(0, -1));
    }
  }

  // A blur that moves focus to a button (Save, Create field) waits for that click: making the
  // chip at once reflows the form, the button moves under the pointer and the click is lost. The
  // chip is made (flushSync) in the capture phase of the click, before the button's handler.
  const pending = useRef<(() => void) | null>(null);
  useEffect(() => () => pending.current?.(), []);

  function onBlur(e: FocusEvent<HTMLInputElement>) {
    setOpen(false);
    if (!text.trim()) return;
    const pieces = splitAll(text, separators);
    // Only a button waits: a radio or checkbox is checked before the click's listeners run, and a
    // render in its capture phase would undo that.
    if (!(e.relatedTarget instanceof HTMLButtonElement)) {
      commit(pieces);
      return;
    }
    pending.current?.();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      document.removeEventListener('click', run, true);
      clearTimeout(timer);
      pending.current = null;
      flushSync(() => commit(pieces));
    };
    pending.current = () => {
      document.removeEventListener('click', run, true);
      clearTimeout(timer);
      pending.current = null;
    };
    document.addEventListener('click', run, true);
    // focus moved by a key or a press that never clicks: still make the chip
    timer = setTimeout(run, 1500);
  }

  function onPaste(e: ClipboardEvent<HTMLInputElement>) {
    const pasted = e.clipboardData.getData('text');
    if (!separators.some((s) => pasted.includes(s)) && !pasted.includes('\r')) return;
    e.preventDefault();
    commit(splitAll(text + pasted, separators));
  }

  return (
    <div className={`ui-chips${disabled ? ' disabled' : ''}`}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a click on the field's padding focuses its box */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the box itself takes the keys */}
      <div className="ui-chips-field" onClick={() => box.current?.focus()}>
        {items.map((c, i) => {
          const bad = validate?.(c.label) ?? null;
          return (
            <span
              key={c.id ?? foldLabel(c.label)}
              className={`ui-chip${bad ? ' invalid' : ''}${c.className ? ` ${c.className}` : ''}`}
            >
              <span className="ui-chip-label">{c.label}</span>
              <button
                type="button"
                aria-label={words.remove(c.label)}
                disabled={disabled}
                onClick={(e) => {
                  e.stopPropagation();
                  remove(i);
                }}
              >
                ×
              </button>
            </span>
          );
        })}
        <input
          ref={box}
          id={id}
          type="text"
          value={text}
          placeholder={items.length === 0 ? placeholder : undefined}
          aria-label={label}
          aria-invalid={error ? true : undefined}
          aria-describedby={
            [describedBy, error ? errorId : undefined].filter(Boolean).join(' ') || undefined
          }
          {...(suggestions
            ? {
                role: 'combobox',
                'aria-expanded': showList,
                'aria-controls': listId,
                'aria-autocomplete': 'list' as const,
                'aria-activedescendant':
                  showList && active >= 0 ? `${listId}-${active}` : undefined,
              }
            : {})}
          disabled={disabled}
          enterKeyHint="enter"
          autoComplete="off"
          onChange={(e) => {
            setOpen(true);
            const { pieces, rest } = splitDraft(e.target.value, separators);
            if (pieces.length) commit(pieces, rest);
            else setText(e.target.value);
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onFocus={() => {
            pending.current?.();
            setOpen(true);
          }}
          onBlur={onBlur}
        />
      </div>
      {showList && (
        <div ref={list} className="ui-chips-list" id={listId} role="listbox" aria-label={label}>
          {options.map((o, i) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: keys are handled by the combobox box
            <div
              key={o.id ?? o.label}
              id={`${listId}-${i}`}
              role="option"
              tabIndex={-1}
              aria-selected={i === active}
              className={i === active ? 'active' : undefined}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(o)}
            >
              {o.label}
            </div>
          ))}
        </div>
      )}
      {error && (
        <p className="ui-chips-error" id={errorId} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

'use client';

import { listMove } from '@superbaileys/ui';
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  matchChoices,
  missingIn,
  placeList,
  type Slot,
  type StepVariables,
  slotAt,
  slotToSwap,
  splitVariables,
} from '../lib/variables';
import { useT } from './i18n';
import { Tip } from './keys';
import { Icon } from './visual';

/** A text with its variables as marks; the ones not in `known` in the alert colour. */
export function VariableText({
  text,
  known,
  loose = false,
}: {
  text: string;
  known?: ReadonlySet<string> | undefined;
  loose?: boolean;
}) {
  return splitVariables(text).map((p) => {
    if (!p.variable || (loose && p.variable.name === null)) return p.text;
    const bad = known !== undefined && missingIn(p.text, known).length > 0;
    return (
      <mark key={p.from} className={bad ? 'var-mark bad' : 'var-mark'}>
        {p.text}
      </mark>
    );
  });
}

/** One line under a field where a variable is not filled (criterion 11). */
export function NoVariables({ text }: { text: string }) {
  const tr = useT();
  return text.includes('{{') ? (
    <p className="var-missing wide" role="status">
      {tr('flow.variablesDontWorkHere')}
    </p>
  ) : null;
}

/**
 * A text that takes variables, of a flow's step or of a quick reply (96-flow-variables criteria 1 to
 * 4): the browser's own text box, with the marks in a layer behind it, and the list of what this text
 * can use. The list is a popover (top layer), a child of the dialog the box is in, so it also works
 * while that dialog is modal.
 */
export function VariableField({
  label,
  hideLabel,
  value,
  onChange,
  variables,
  rows,
  loose,
  hint,
  className,
  ...box
}: {
  label: string;
  /** The label is only spoken. */
  hideLabel?: boolean;
  value: string;
  onChange: (v: string) => void;
  variables: Pick<StepVariables, 'choices' | 'known'>;
  /** A box of several lines; else one line. */
  rows?: number;
  /** An invalid name is text for another system. */
  loose?: boolean;
  hint?: ReactNode;
  className?: string;
  maxLength?: number;
  placeholder?: string | undefined;
  required?: boolean;
  spellCheck?: boolean;
  inputMode?: 'url';
}) {
  const tr = useT();
  const id = useId();
  const field = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const back = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [active, setActive] = useState(0);
  const options = slot ? matchChoices(variables.choices, slot.query) : [];
  const open = slot !== null;
  // what is being typed is not wrong yet
  const rest = slot ? value.slice(0, slot.from) + value.slice(slot.to) : value;
  const missing = variables.known ? missingIn(rest, variables.known, loose) : [];
  const describedBy =
    [hint ? `${id}-hint` : '', missing.length ? `${id}-missing` : ''].filter(Boolean).join(' ') ||
    undefined;

  const show = (s: Slot | null) => {
    setSlot(s);
    setActive(0);
  };

  /** The layer has the box's inner size and scroll, so its marks sit under the same letters. */
  function follow() {
    const el = field.current;
    if (!el || !back.current || !layer.current) return;
    back.current.style.font = getComputedStyle(el).font;
    back.current.style.width = `${el.clientWidth}px`;
    back.current.style.height = `${el.clientHeight}px`;
    layer.current.style.transform = `translate(${-el.scrollLeft}px, ${-el.scrollTop}px)`;
  }
  function place() {
    const el = list.current;
    const at = anchor.current?.getBoundingClientRect();
    const area = field.current?.getBoundingClientRect();
    if (!el || !at || !area) return;
    const v = window.visualViewport;
    // over a dialog in the middle of the page the list stays between its sides
    const sides = el.closest('dialog.modal')?.getBoundingClientRect();
    el.style.maxHeight = '';
    const p = placeList(
      {
        left: at.left,
        // a line scrolled out of the box: the list stays by the box
        top: Math.min(Math.max(at.top, area.top), area.bottom),
        bottom: Math.min(Math.max(at.bottom, area.top), area.bottom),
      },
      { width: el.offsetWidth, height: el.offsetHeight },
      {
        left: sides?.left ?? v?.offsetLeft ?? 0,
        top: v?.offsetTop ?? 0,
        width: sides?.width ?? v?.width ?? window.innerWidth,
        height: v?.height ?? window.innerHeight,
      },
    );
    el.style.left = `${p.left}px`;
    el.style.top = `${p.top}px`;
    el.style.maxHeight = `${p.maxHeight}px`;
  }

  useLayoutEffect(() => {
    follow();
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `follow` and `place` read only refs
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    const seen = new ResizeObserver(follow);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  // runs on every render while open: the text, the rows found and the place change together
  useLayoutEffect(() => {
    const el = list.current;
    if (!open || !el) return;
    if (!el.matches(':popover-open')) el.showPopover();
    place();
    el.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `follow` and `place` read only refs
  useEffect(() => {
    if (!open) return;
    const move = (e: Event) => {
      if (e.target instanceof Node && list.current?.contains(e.target)) return;
      follow();
      place();
    };
    document.addEventListener('scroll', move, true);
    window.addEventListener('resize', move);
    window.visualViewport?.addEventListener('resize', move);
    window.visualViewport?.addEventListener('scroll', move);
    return () => {
      document.removeEventListener('scroll', move, true);
      window.removeEventListener('resize', move);
      window.visualViewport?.removeEventListener('resize', move);
      window.visualViewport?.removeEventListener('scroll', move);
    };
  }, [open]);

  function pick(name: string) {
    const el = field.current;
    if (!el || !slot) return;
    const text = `{{${name}}}`;
    // the browser would write only the part that fits
    if (value.length - (slot.to - slot.from) + text.length > (box.maxLength ?? Infinity))
      return show(null);
    el.focus();
    el.setSelectionRange(slot.from, slot.to);
    // typed by the browser, so undo gives the text back; it fires the box's own change
    if (!document.execCommand('insertText', false, text))
      onChange(value.slice(0, slot.from) + text + value.slice(slot.to));
    show(null);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (!open || e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      // only the list: the panel closes on an Esc nobody took
      e.preventDefault();
      show(null);
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const next = listMove(active, e.key, options.length);
      if (next !== null) {
        e.preventDefault();
        setActive(next);
      }
      return;
    }
    const chosen = options[active];
    if ((e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) && chosen) {
      e.preventDefault();
      pick(chosen.name);
    }
  }

  const shared = {
    ...box,
    ref: field,
    id,
    value,
    'aria-haspopup': 'listbox' as const,
    'aria-autocomplete': 'list' as const,
    'aria-controls': open ? `${id}-list` : undefined,
    'aria-activedescendant': open && options[active] ? `${id}-${active}` : undefined,
    'aria-describedby': describedBy,
    'aria-invalid': missing.length > 0 || undefined,
    autoComplete: 'off',
    onChange: (e: { target: HTMLTextAreaElement | HTMLInputElement }) => {
      const { value: v, selectionStart } = e.target;
      onChange(v);
      show(slotAt(v, selectionStart ?? v.length, loose));
    },
    onScroll: follow,
    onSelect: follow,
    onKeyDown,
    onBlur: () => show(null),
    onClick: () => {
      const el = field.current;
      if (!el || el.selectionStart !== el.selectionEnd) return;
      show(slotToSwap(value, el.selectionStart ?? 0));
    },
  };
  const groups = (['service', 'contact', undefined] as const).map((g) => ({
    g,
    rows: options.map((o, i) => ({ o, i })).filter(({ o }) => o.group === g),
  }));
  const at = slot ? Math.min(slot.from, value.length) : 0;

  return (
    <div className={`var-field${className ? ` ${className}` : ''}`}>
      <label htmlFor={id} className={hideLabel ? 'sr' : undefined}>
        {label}
      </label>
      <div className={`var-box${rows ? '' : ' line'}`}>
        <div className="var-back" ref={back} aria-hidden="true">
          <div ref={layer}>
            {slot ? (
              <>
                <VariableText text={value.slice(0, at)} known={variables.known} loose={loose} />
                <span ref={anchor} />
                <VariableText text={value.slice(at)} loose={loose} />
              </>
            ) : (
              <VariableText text={value} known={variables.known} loose={loose} />
            )}
          </div>
        </div>
        {rows ? <textarea rows={rows} {...shared} /> : <input {...shared} />}
        <Tip label={tr('flow.insertVariable')}>
          <button
            type="button"
            className="var-add"
            aria-label={tr('flow.insertVariable')}
            // the box keeps the focus and the cursor
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              const el = field.current;
              if (!el) return;
              if (open) return show(null);
              const mine = document.activeElement === el;
              el.focus();
              // a box never used gets the variable at its end
              const from = mine || el.selectionStart ? (el.selectionStart ?? 0) : value.length;
              const to = mine ? (el.selectionEnd ?? from) : from;
              show(slotToSwap(value, from) ?? { from, to, query: '' });
            }}
          >
            <Icon name="variable" size={17} />
          </button>
        </Tip>
      </div>
      {hint && (
        <small id={`${id}-hint`} className="muted" aria-hidden="true">
          {hint}
        </small>
      )}
      {missing.length > 0 && (
        <p id={`${id}-missing`} className="var-missing" role="status">
          {tr('flow.variablesNotAvailable', { names: missing.join(', '), n: missing.length })}
          <span className="var-swap"> {tr('flow.clickToSwap', { n: missing.length })}</span>
        </p>
      )}
      {open && (
        <div
          ref={list}
          id={`${id}-list`}
          popover="manual"
          role="listbox"
          aria-label={tr('flow.variables')}
          className="var-list"
          onMouseDown={(e) => e.preventDefault()}
        >
          {groups.map(({ g, rows: found }) => {
            if (found.length === 0) return null;
            const items = found.map(({ o, i }) => (
              // biome-ignore lint/a11y/useKeyWithClickEvents: the text box takes the keys
              <div
                key={o.name}
                id={`${id}-${i}`}
                role="option"
                tabIndex={-1}
                aria-selected={i === active}
                onMouseMove={() => setActive(i)}
                onClick={() => pick(o.name)}
              >
                <span>{o.source ?? o.label}</span>
                <code>{`{{${o.name}}}`}</code>
              </div>
            ));
            if (!g) return items;
            const heading = tr(g === 'contact' ? 'flow.variablesContact' : 'flow.variablesService');
            return (
              // biome-ignore lint/a11y/useSemanticElements: a group of options, not of fields
              <div key={g} role="group" aria-label={heading}>
                <p aria-hidden="true">{heading}</p>
                {items}
              </div>
            );
          })}
          {options.length === 0 && <p>{tr('flow.noVariableFound')}</p>}
        </div>
      )}
    </div>
  );
}

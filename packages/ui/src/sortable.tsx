'use client';

import {
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { afterOf, autoScrollStep, dragStarted, dropIndex, keyMove, moveItem } from './sort';

export interface SortableRow {
  /** The drag handle to place in the row: a button that drags by pointer and by keyboard. */
  handle: ReactNode;
  /** True while this row is being moved. */
  moving: boolean;
}

export interface SortableListProps<T> {
  items: readonly T[];
  getId: (item: T) => string;
  /** The item's name, for the handle's label and the announcements. */
  getLabel: (item: T) => string;
  /**
   * Saves one move: `after` is the id the item now follows, `null` when first (AD-056).
   * Resolves true when the api accepted it; on false the list shows `items` again.
   */
  onMove: (id: string, after: string | null) => Promise<boolean>;
  renderItem: (item: T, row: SortableRow) => ReactNode;
  /** `ol` (default) or `tbody`, whose rows are `tr`. */
  as?: 'ol' | 'tbody';
  className?: string;
  /** No row can be picked (an edit form is open, the list is read-only). */
  disabled?: boolean;
  /** Accessible name of the list. */
  label?: string;
}

interface PointerDrag {
  id: string;
  pointerId: number;
  from: number;
  to: number;
  startX: number;
  startY: number;
  y: number;
  started: boolean;
  /** Row midpoints and the moved row's step, measured when the drag starts. */
  mids: number[];
  step: number;
  scroller: HTMLElement | null;
  scroll0: number;
}

interface KeyPick {
  id: string;
  from: number;
  to: number;
}

function scrollParent(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node) {
    const style = getComputedStyle(node);
    if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight) return node;
    node = node.parentElement;
  }
  return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null;
}

function edgesOf(scroller: HTMLElement | null): { top: number; bottom: number } {
  if (!scroller || scroller === document.scrollingElement) return { top: 0, bottom: innerHeight };
  const r = scroller.getBoundingClientRect();
  return { top: r.top, bottom: r.bottom };
}

function GripIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      {[3, 8, 13].map((y) => (
        <g key={y}>
          <circle cx="5.5" cy={y} r="1.4" fill="currentColor" />
          <circle cx="10.5" cy={y} r="1.4" fill="currentColor" />
        </g>
      ))}
    </svg>
  );
}

/**
 * A list reordered by dragging a handle with a mouse or a finger, or with the keyboard
 * (40-base-components, AD-056). Rules in `sort.ts`; styles `@superbaileys/ui/sortable.css`.
 * One move is saved at a time; the list shows the new order while it is saved and goes back to
 * `items` if the save fails.
 */
export function SortableList<T>({
  items,
  getId,
  getLabel,
  onMove,
  renderItem,
  as = 'ol',
  className,
  disabled = false,
  label,
}: SortableListProps<T>) {
  const ids = items.map(getId);
  const idsKey = ids.join('\n');
  /** The order shown while a move is being saved, or null to show `items`. */
  const [pending, setPending] = useState<string[] | null>(null);
  const [drag, setDrag] = useState<PointerDrag | null>(null);
  const [pick, setPick] = useState<KeyPick | null>(null);
  const [live, setLive] = useState('');
  const busy = useRef(false);
  const rowRefs = useRef(new Map<string, HTMLElement>());
  const handleRefs = useRef(new Map<string, HTMLButtonElement>());
  const dragRef = useRef<PointerDrag | null>(null);
  const pickRef = useRef<KeyPick | null>(null);
  pickRef.current = pick;
  const refocus = useRef<string | null>(null);
  const frame = useRef(0);
  const byId = new Map(items.map((it) => [getId(it), it]));
  /** What the list shows before a keyboard pick: the saved-but-not-reloaded order, or `items`. */
  const base = pending ?? ids;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const latest = useRef({ ids: base, onMove, getLabel });
  latest.current = { ids: base, onMove, getLabel };
  const shown = pick ? moveItem(base, pick.from, pick.to) : base;

  // A reload of the list ends what was shown for a pending move and cancels a keyboard pick
  // (criterion 3: "A lista mudou. Movimento cancelado.").
  useEffect(() => {
    // the reload of our own move shows what was already on screen: nothing changed for the user
    const ours = pendingRef.current?.join('\n') === idsKey;
    setPending(null);
    if (pickRef.current && !ours) {
      setPick(null);
      setLive('A lista mudou. Movimento cancelado.');
    }
  }, [idsKey]);

  // Focus stays on the moved row's handle across the re-render and the reload (criterion 3).
  useLayoutEffect(() => {
    const id = refocus.current;
    if (!id) return;
    const el = handleRefs.current.get(id);
    if (el && document.activeElement !== el) el.focus();
    // done once nothing is picked, saving or waiting for the reload
    if (!pick && !busy.current && pending === null) refocus.current = null;
  });

  const save = useCallback(async (id: string, from: number, to: number) => {
    const { ids: now, onMove: move } = latest.current;
    if (from === to) return;
    busy.current = true;
    setPending(moveItem(now, from, to));
    refocus.current = id;
    let ok = false;
    try {
      ok = await move(id, afterOf(now, from, to));
    } finally {
      busy.current = false;
      if (!ok) setPending(null);
    }
  }, []);

  const stopFrame = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
  }, []);

  /** Recomputes the landing index from the pointer and the scroller's offset since the start. */
  const update = useCallback((d: PointerDrag) => {
    const shift = (d.scroller?.scrollTop ?? 0) - d.scroll0;
    const y = d.y + shift;
    const to = dropIndex(y, d.mids, d.from);
    const next = { ...d, to };
    dragRef.current = next;
    setDrag(next);
  }, []);

  const tick = useCallback(() => {
    const d = dragRef.current;
    if (!d?.started) return stopFrame();
    const { top, bottom } = edgesOf(d.scroller);
    const step = autoScrollStep(d.y, top, bottom);
    if (step !== 0 && d.scroller) {
      d.scroller.scrollTop += step;
      update(d);
    }
    frame.current = requestAnimationFrame(tick);
  }, [update, stopFrame]);

  const endDrag = useCallback(
    (commit: boolean) => {
      const d = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      stopFrame();
      document.documentElement.classList.remove('sortable-dragging');
      if (d?.started && commit) void save(d.id, d.from, d.to);
    },
    [save, stopFrame],
  );

  useEffect(() => () => stopFrame(), [stopFrame]);

  // A finger on a handle never reaches the navigation drawer's `document` listener; React also
  // listens on `document`, so only a native listener on the element can stop it (break H4).
  const stopTouch = useCallback((e: TouchEvent) => e.stopPropagation(), []);
  const setHandleRef = useCallback(
    (id: string) => (el: HTMLButtonElement | null) => {
      const old = handleRefs.current.get(id);
      if (old && old !== el) old.removeEventListener('touchstart', stopTouch);
      if (el) {
        handleRefs.current.set(id, el);
        el.addEventListener('touchstart', stopTouch, { passive: true });
      } else handleRefs.current.delete(id);
    },
    [stopTouch],
  );

  function onPointerDown(id: string, e: PointerEvent<HTMLButtonElement>) {
    if (disabled || busy.current || pickRef.current || dragRef.current) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const from = latest.current.ids.indexOf(id);
    if (from < 0) return;
    // A finger fires no mousedown, so a name box being typed in keeps focus; blurring it here
    // saves the rename before the move is sent, as a mouse does (criterion 1, review finding 1).
    const typing = document.activeElement;
    if (typing instanceof HTMLElement && typing !== e.currentTarget) typing.blur();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      id,
      pointerId: e.pointerId,
      from,
      to: from,
      startX: e.clientX,
      startY: e.clientY,
      y: e.clientY,
      started: false,
      mids: [],
      step: 0,
      scroller: null,
      scroll0: 0,
    };
  }

  function onPointerMove(e: PointerEvent<HTMLButtonElement>) {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    if (!d.started) {
      if (!dragStarted(e.clientX - d.startX, e.clientY - d.startY)) return;
      const rects = latest.current.ids.map(
        (x) => rowRefs.current.get(x)?.getBoundingClientRect() ?? null,
      );
      const own = rects[d.from];
      const nextTop = rects[d.from + 1]?.top;
      const prevBottom = rects[d.from - 1]?.bottom;
      const step = own
        ? nextTop !== undefined
          ? nextTop - own.top
          : prevBottom !== undefined
            ? own.bottom - prevBottom
            : own.height
        : 0;
      const scroller = scrollParent(rowRefs.current.get(d.id) ?? null);
      const started: PointerDrag = {
        ...d,
        started: true,
        mids: rects.map((r) => (r ? r.top + r.height / 2 : 0)),
        step,
        scroller,
        scroll0: scroller?.scrollTop ?? 0,
        y: e.clientY,
      };
      document.documentElement.classList.add('sortable-dragging');
      update(started);
      frame.current = requestAnimationFrame(tick);
      return;
    }
    e.preventDefault();
    update({ ...d, y: e.clientY });
  }

  function onPointerUp(e: PointerEvent<HTMLButtonElement>) {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    endDrag(true);
  }

  function onPointerCancel(e: PointerEvent<HTMLButtonElement>) {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    endDrag(false);
  }

  function onKeyDown(id: string, e: KeyboardEvent<HTMLButtonElement>) {
    const p = pickRef.current;
    const count = latest.current.ids.length;
    const name = latest.current.getLabel(byId.get(id) as T);
    if (!p) {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      e.preventDefault();
      if (disabled || busy.current || dragRef.current) return;
      const from = latest.current.ids.indexOf(id);
      if (from < 0) return;
      refocus.current = id;
      setPick({ id, from, to: from });
      setLive(
        `Movendo ${name}. Use as setas para mover e Espaço ou Enter para soltar. Esc cancela.`,
      );
      return;
    }
    if (e.key === 'Escape') {
      // never let Esc also close the dialog the list sits in
      e.preventDefault();
      e.stopPropagation();
      refocus.current = null;
      setPick(null);
      setLive('Movimento cancelado.');
      return;
    }
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      setPick(null);
      setLive(`${name} solta na posição ${p.to + 1} de ${count}.`);
      void save(p.id, p.from, p.to);
      return;
    }
    const to = keyMove(p.to, e.key, count);
    if (to === null) return;
    e.preventDefault();
    setPick({ ...p, to });
    setLive(`Posição ${to + 1} de ${count}.`);
  }

  function onBlur(id: string, e: FocusEvent<HTMLButtonElement>) {
    const p = pickRef.current;
    // a keyboard move re-inserts the row (blur with no next target): only leaving it cancels
    if (p?.id === id && e.relatedTarget && e.relatedTarget !== e.currentTarget) {
      refocus.current = null;
      setPick(null);
      setLive('Movimento cancelado.');
    }
  }

  const Row = (as === 'tbody' ? 'tr' : 'li') as 'li';
  const List = as as 'ol';
  return (
    <>
      <List className={`sortable${className ? ` ${className}` : ''}`} aria-label={label}>
        {shown.map((id, i) => {
          const item = byId.get(id);
          if (item === undefined) return null;
          const name = getLabel(item);
          let style: CSSProperties | undefined;
          const dragging = drag?.started && drag.id === id;
          if (drag?.started) {
            if (dragging) {
              const shift = (drag.scroller?.scrollTop ?? 0) - drag.scroll0;
              style = { transform: `translateY(${drag.y + shift - drag.startY}px)` };
            } else if (drag.from < drag.to && i > drag.from && i <= drag.to) {
              style = { transform: `translateY(${-drag.step}px)` };
            } else if (drag.to < drag.from && i >= drag.to && i < drag.from) {
              style = { transform: `translateY(${drag.step}px)` };
            }
          }
          const moving = !!dragging || pick?.id === id;
          const handle = (
            <button
              type="button"
              ref={setHandleRef(id)}
              className="sort-handle"
              aria-label={`Reordenar ${name}`}
              aria-pressed={pick?.id === id ? true : undefined}
              aria-disabled={disabled || undefined}
              data-sort-handle={id}
              onPointerDown={(e) => onPointerDown(id, e)}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerCancel}
              onLostPointerCapture={onPointerCancel}
              onKeyDown={(e) => onKeyDown(id, e)}
              onBlur={(e) => onBlur(id, e)}
            >
              <GripIcon />
            </button>
          );
          return (
            <Row
              key={id}
              ref={(el: HTMLElement | null) => {
                if (el) rowRefs.current.set(id, el);
                else rowRefs.current.delete(id);
              }}
              className={`sortable-row${moving ? ' is-moving' : ''}${drag?.started && !dragging ? ' is-shifting' : ''}`}
              style={style}
            >
              {renderItem(item, { handle, moving })}
            </Row>
          );
        })}
      </List>
      <span className="sortable-live" role="status" aria-live="assertive">
        {live}
      </span>
    </>
  );
}

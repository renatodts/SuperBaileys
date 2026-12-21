'use client';

import {
  autoScrollStep,
  type BoardColumnBox,
  boardDrop,
  boardKeyMove,
  dragStarted,
} from '@superbaileys/ui';
import {
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { ApiError, api } from '../../lib/client';
import {
  type Board,
  CARD_MOVE_ERROR,
  CARD_ORDER_CHANGED,
  cardMoveText,
  cardSpot,
  placeCard,
} from '../../lib/sales';

const PICK_HINT = ' Setas movem, Espaço solta, Esc cancela.';

interface Drag {
  id: string;
  title: string;
  mode: 'pointer' | 'key';
  /** The board before the drag: what a refusal or Esc puts back. */
  origin: Board;
  started: boolean;
  x: number;
  y: number;
  startX: number;
  startY: number;
}

/**
 * Dragging a deal card on the board by its handle (48-screen-layout criteria 34-37): a mouse or a
 * finger moves it over any column (the card itself is the placeholder), the keys pick, move and
 * drop it, and the board scrolls near its edges. One move in flight; the drop sends one
 * `PATCH /deals/:id {stageId?, after}` (AD-064) and a refusal puts the board back.
 */
export function useCardDrag({
  board,
  setBoard,
  kanban,
  onError,
  reload,
  active,
}: {
  /** True while a card is picked or dragged, so a realtime refetch waits (criterion 33). */
  active: RefObject<boolean>;
  board: Board | null;
  setBoard: (b: Board) => void;
  kanban: RefObject<HTMLElement | null>;
  onError: (text: string | null) => void;
  reload: () => void;
}) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const [announce, setAnnounce] = useState('');
  const dragRef = useRef<Drag | null>(null);
  const boardRef = useRef(board);
  boardRef.current = board;
  const busy = useRef(false);
  const frame = useRef<number | null>(null);

  const update = useCallback(
    (d: Drag | null) => {
      dragRef.current = d;
      active.current = d !== null || busy.current;
      setDrag(d);
    },
    [active],
  );

  /** Places the dragged card under the pointer, measured from the cards on screen. */
  const follow = useCallback(() => {
    const d = dragRef.current;
    const b = boardRef.current;
    const root = kanban.current;
    if (!d || !b || !root) return;
    const at = cardSpot(b, d.id);
    if (!at) return;
    const columns: BoardColumnBox[] = [...root.querySelectorAll<HTMLElement>('.column')].map(
      (col) => {
        const r = col.getBoundingClientRect();
        const mids = [...col.querySelectorAll<HTMLElement>('[data-deal]')].map((el) => {
          const c = el.getBoundingClientRect();
          return c.top + c.height / 2;
        });
        return { left: r.left, right: r.right, mids };
      },
    );
    const spot = boardDrop(d.x, d.y, columns, { col: at.col, index: at.index });
    const stage = spot ? b.stages[spot.col] : undefined;
    if (!spot || !stage || (spot.col === at.col && spot.index === at.index)) return;
    const next = placeCard(b, d.id, stage.id, spot.index);
    boardRef.current = next;
    setBoard(next);
  }, [kanban, setBoard]);

  const stopFrame = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);

  // Near the board's sides it scrolls sideways; near a column's top or bottom, the column scrolls.
  const tick = useCallback(() => {
    const d = dragRef.current;
    const root = kanban.current;
    if (!d?.started || d.mode !== 'pointer' || !root) {
      frame.current = null;
      return;
    }
    const r = root.getBoundingClientRect();
    const dx = autoScrollStep(d.x, r.left, r.right);
    if (dx) root.scrollLeft += dx;
    let dy = 0;
    for (const list of root.querySelectorAll<HTMLElement>('.cards')) {
      const c = list.getBoundingClientRect();
      if (d.x < c.left || d.x > c.right) continue;
      dy = autoScrollStep(d.y, c.top, c.bottom);
      if (dy) list.scrollTop += dy;
    }
    if (dx || dy) follow();
    frame.current = requestAnimationFrame(tick);
  }, [follow, kanban]);

  const finish = useCallback(
    async (commit: boolean) => {
      const d = dragRef.current;
      stopFrame();
      document.documentElement.classList.remove('sortable-dragging');
      update(null);
      if (!d) return;
      const now = boardRef.current;
      if (!commit || !now) {
        if (d.started) setBoard(d.origin);
        return;
      }
      const was = cardSpot(d.origin, d.id);
      const is = cardSpot(now, d.id);
      if (!was || !is || (was.stageId === is.stageId && was.after === is.after)) {
        if (was && is && (was.col !== is.col || was.index !== is.index)) setBoard(d.origin);
        return;
      }
      busy.current = true;
      active.current = true;
      onError(null);
      try {
        await api(`/deals/${d.id}`, {
          method: 'PATCH',
          body: { ...(was.stageId !== is.stageId ? { stageId: is.stageId } : {}), after: is.after },
        });
      } catch (err) {
        setBoard(d.origin);
        if (err instanceof ApiError && err.code === 'order_changed') {
          onError(CARD_ORDER_CHANGED);
          reload();
        } else {
          onError(CARD_MOVE_ERROR);
        }
      } finally {
        busy.current = false;
        active.current = false;
      }
    },
    [onError, reload, setBoard, stopFrame, update, active],
  );

  useEffect(() => {
    if (drag?.mode !== 'pointer') return;
    const move = (e: globalThis.PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const started = d.started || dragStarted(e.clientX - d.startX, e.clientY - d.startY);
      const next = { ...d, x: e.clientX, y: e.clientY, started };
      dragRef.current = next;
      if (started && !d.started) {
        document.documentElement.classList.add('sortable-dragging');
        setDrag(next);
      }
      if (started) {
        e.preventDefault();
        follow();
        if (frame.current === null) frame.current = requestAnimationFrame(tick);
      }
    };
    const up = () => void finish(true);
    const cancel = () => void finish(false);
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
    };
  }, [drag, finish, follow, tick]);

  useEffect(() => () => stopFrame(), [stopFrame]);

  // A picked card keeps focus on its handle when it moves to another column (criterion 35).
  useEffect(() => {
    if (drag?.mode !== 'key') return;
    const el = kanban.current?.querySelector<HTMLElement>(`[data-card-handle="${drag.id}"]`);
    if (el && document.activeElement !== el) el.focus();
  });

  function onPointerDown(id: string, title: string, e: PointerEvent<HTMLButtonElement>) {
    if (!board || busy.current || dragRef.current) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    update({
      id,
      title,
      mode: 'pointer',
      origin: board,
      started: false,
      x: e.clientX,
      y: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
    });
  }

  function say(b: Board, d: { id: string; title: string }, hint = '') {
    const at = cardSpot(b, d.id);
    const stage = at ? b.stages[at.col] : undefined;
    if (at && stage) {
      setAnnounce(cardMoveText(d.title, stage.name, at.index, stage.items.length) + hint);
    }
  }

  function onKeyDown(id: string, title: string, e: KeyboardEvent<HTMLButtonElement>) {
    const d = dragRef.current;
    const b = boardRef.current;
    if (!b) return;
    if (!d) {
      if ((e.key === ' ' || e.key === 'Enter') && !busy.current) {
        e.preventDefault();
        update({
          id,
          title,
          mode: 'key',
          origin: b,
          started: true,
          x: 0,
          y: 0,
          startX: 0,
          startY: 0,
        });
        say(b, { id, title }, PICK_HINT);
      }
      return;
    }
    if (d.mode !== 'key' || d.id !== id) return;
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      setAnnounce('');
      void finish(true);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      setAnnounce('Movimento cancelado.');
      void finish(false);
      return;
    }
    if (e.key === 'Tab') {
      void finish(false);
      return;
    }
    const at = cardSpot(b, id);
    if (!at) return;
    const lengths = b.stages.map((s, i) => s.items.length - (i === at.col ? 1 : 0));
    const spot = boardKeyMove({ col: at.col, index: at.index }, e.key, lengths);
    if (!spot) return;
    e.preventDefault();
    const stage = b.stages[spot.col];
    if (!stage) return;
    const next = placeCard(b, id, stage.id, spot.index);
    boardRef.current = next;
    setBoard(next);
    say(next, d);
  }

  return { drag, announce, onPointerDown, onKeyDown };
}

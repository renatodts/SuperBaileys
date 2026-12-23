// Undo and redo of the flow editor (98-flow-editor-full-page criterion 15). Pure: the page keeps
// the value and applies the board each function answers.

import type { Step } from './bots';
import type { Board } from './canvas';

/** Edits that can be undone; the oldest ones are forgotten past this. */
export const HISTORY_MAX = 200;
/** Typing in one field goes on being one edit while the keys come this close together. */
export const TYPING_MS = 1000;

export interface History {
  /** The boards before each edit, the oldest first. */
  past: Board[];
  /** The boards an undo left, the next redo last. */
  future: Board[];
  /** The field being typed in, and when its last key came. */
  typing: { field: string; at: number } | null;
}

export const NO_HISTORY: History = { past: [], future: [], typing: null };

/** Records an edit made over `before`; `field` names the text being typed, when it is typing. */
export function record(h: History, before: Board, now: number, field?: string | null): History {
  const typing = field ? { field, at: now } : null;
  const goesOn =
    typing && h.typing?.field === typing.field && now - h.typing.at <= TYPING_MS && h.past.length;
  return {
    past: goesOn ? h.past : [...h.past, before].slice(-HISTORY_MAX),
    future: [],
    typing,
  };
}

/** The board before the last edit; null when there is nothing to undo. */
export function undo(h: History, now: Board): { history: History; board: Board } | null {
  const board = h.past.at(-1);
  if (!board) return null;
  return {
    history: { past: h.past.slice(0, -1), future: [...h.future, now], typing: null },
    board,
  };
}

/** The board the last undo left; null when there is nothing to redo. */
export function redo(h: History, now: Board): { history: History; board: Board } | null {
  const board = h.future.at(-1);
  if (!board) return null;
  return {
    history: { past: [...h.past, now], future: h.future.slice(0, -1), typing: null },
    board,
  };
}

/**
 * The one text that changed between two versions of a step ("options.0.label"), or null when
 * something else changed: only typing joins the edit before it.
 */
export function typedField(before: Step | undefined, after: Step): string | null {
  const found: string[] = [];
  let other = false;
  const walk = (a: unknown, b: unknown, path: string) => {
    if (a === b) return;
    const text = (v: unknown) => typeof v === 'string' || v === undefined;
    if (text(a) && text(b)) {
      found.push(path);
      return;
    }
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') {
      other = true;
      return;
    }
    if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) {
      other = true;
      return;
    }
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      walk(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
        path ? `${path}.${key}` : key,
      );
    }
  };
  walk(before, after, '');
  return !other && found.length === 1 ? (found[0] ?? null) : null;
}

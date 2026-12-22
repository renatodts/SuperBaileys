'use client';

import { inUse } from '../lib/viewing';

// When this page was last used, for whoever must know if a person is there (57-inbox-replies
// criterion 25). One set of passive listeners per page, however many ask.

let lastUsedAt = Date.now();
let listening = false;
const onUse = new Set<() => void>();

/** Something the person did that no listener saw, such as opening a conversation. */
export function noteUse() {
  lastUsedAt = Date.now();
}

function mark() {
  lastUsedAt = Date.now();
  for (const f of onUse) f();
}

function listen() {
  if (listening) return;
  listening = true;
  for (const name of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const) {
    document.addEventListener(name, mark, { passive: true, capture: true });
  }
}

export const pageInUse = () =>
  inUse({ visible: document.visibilityState === 'visible', lastUsedAt, now: Date.now() });

/** Calls `fn` at each use of the page; returns the way to stop. */
export function whenUsed(fn: () => void): () => void {
  listen();
  onUse.add(fn);
  return () => onUse.delete(fn);
}

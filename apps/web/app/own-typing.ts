'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/client';
import { nextOwnTyping, OWN_TYPING_RENEW_MS, type OwnTypingState } from '../lib/own-typing';

const TICK_MS = 1_000;

/**
 * The attendant's own "typing…" (AD-078): `composing` on the first key of a message, renewed
 * while keys come, `paused` when the box empties, the keys stop, the message goes or the
 * conversation changes. `shown` is true while the api says the customer sees it.
 */
export function useOwnTyping(conversationId: string, active: boolean) {
  const [shown, setShown] = useState(false);
  const state = useRef<OwnTypingState>({ typing: false, lastSentAt: 0, lastKeyAt: 0 });
  const activeRef = useRef(active);
  activeRef.current = active;

  // one request at a time, in order: a `paused` never overtakes its `composing` (review)
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const current = useRef(conversationId);
  current.current = conversationId;

  /** When the api last refused: no new ask for a renewal period. */
  const refusedAt = useRef(0);

  const step = useCallback(() => {
    const now = Date.now();
    const send = nextOwnTyping(state.current, activeRef.current, now);
    if (!send) return;
    if (send === 'composing' && now - refusedAt.current < OWN_TYPING_RENEW_MS) return;
    state.current = { ...state.current, typing: send === 'composing', lastSentAt: now };
    if (send === 'paused') setShown(false);
    queue.current = queue.current.then(() =>
      api<{ sent: boolean }>(`/conversations/${conversationId}/typing`, {
        method: 'POST',
        body: { state: send },
      })
        .then((r) => {
          if (send !== 'composing' || current.current !== conversationId) return;
          // refused (not yours to answer now): stop asking until the next key
          if (!r.sent) {
            state.current = { ...state.current, typing: false };
            refusedAt.current = Date.now();
          }
          if (state.current.typing || !r.sent) setShown(r.sent && state.current.typing);
        })
        .catch(() => {
          if (send === 'composing' && current.current === conversationId) setShown(false);
        }),
    );
  }, [conversationId]);

  /** Call on every change of the box text. */
  const keystroke = useCallback(() => {
    state.current.lastKeyAt = Date.now();
    // the state of `active` follows on the next render; the tick picks it up at once
    setTimeout(step, 0);
  }, [step]);

  useEffect(() => {
    if (!active) step();
  }, [active, step]);

  useEffect(() => {
    const timer = setInterval(step, TICK_MS);
    return () => {
      clearInterval(timer);
      if (state.current.typing) {
        state.current = { typing: false, lastSentAt: 0, lastKeyAt: 0 };
        queue.current = queue.current.then(() =>
          api(`/conversations/${conversationId}/typing`, {
            method: 'POST',
            body: { state: 'paused' },
          }).catch(() => undefined),
        );
      }
      setShown(false);
    };
  }, [conversationId, step]);

  return { shown, keystroke };
}

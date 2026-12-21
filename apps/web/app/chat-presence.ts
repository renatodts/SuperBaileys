'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/client';
import { TYPING_SHOWN_MS, type Typing, VIEWING_BEAT_MS } from '../lib/viewing';
import type { RealtimeEvent } from './chrome';
import { pageInUse, whenUsed } from './in-use';

/**
 * The open conversation's presence (57-inbox-replies S3, S4): tells the api somebody is looking
 * while the tab is visible and in use, and keeps who else is and whether the customer is typing.
 */
export function useChatPresence(id: string) {
  const [viewers, setViewers] = useState<{ id: string; name: string }[]>([]);
  const [typing, setTyping] = useState<Typing | null>(null);
  const typingEnd = useRef<ReturnType<typeof setTimeout> | null>(null);
  const beatRef = useRef<() => void>(() => {});

  useEffect(() => {
    const tab = crypto.randomUUID();
    let here = false;
    let done = false;
    const beat = async () => {
      if (!pageInUse()) return leave();
      here = true;
      try {
        const r = await api<{ viewers: { id: string; name: string }[] }>(
          `/conversations/${id}/viewing`,
          { method: 'POST', body: { tab } },
        );
        if (!done && here) setViewers(r.viewers);
      } catch {
        // the next beat tries again; the last names shown would be a guess
        if (!done) setViewers([]);
      }
    };
    const leave = () => {
      if (!here) return;
      here = false;
      if (!done) {
        setViewers([]);
        setTyping(null);
      }
      // keepalive: also when the page is closing
      fetch(`/api/conversations/${id}/viewing?tab=${tab}`, {
        method: 'DELETE',
        headers: { 'x-sb-csrf': '1' },
        keepalive: true,
      }).catch(() => undefined);
    };
    beatRef.current = () => void beat();
    void beat();
    const timer = setInterval(() => void beat(), VIEWING_BEAT_MS);
    const onVisible = () => void beat();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pagehide', leave);
    const stop = whenUsed(() => {
      if (!here && document.visibilityState === 'visible') void beat();
    });
    return () => {
      leave();
      done = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pagehide', leave);
      stop();
      if (typingEnd.current) clearTimeout(typingEnd.current);
    };
  }, [id]);

  const show = useCallback((state: Typing | null) => {
    if (typingEnd.current) clearTimeout(typingEnd.current);
    typingEnd.current = null;
    const on = state === 'composing' || state === 'recording';
    setTyping(on ? state : null);
    if (on) typingEnd.current = setTimeout(() => setTyping(null), TYPING_SHOWN_MS);
  }, []);

  /** A `viewing`, `typing` or `message` event of this conversation. */
  const onEvent = useCallback(
    (e: RealtimeEvent) => {
      if (e.kind === 'viewing') beatRef.current();
      else if (e.kind === 'typing') show(e.typing ?? null);
      else if (e.kind === 'message') show(null);
    },
    [show],
  );
  return { viewers, typing, onEvent };
}

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/client';
import { TYPING_SHOWN_MS, type Typing, VIEWING_BEAT_MS } from '../lib/viewing';
import type { RealtimeEvent } from './chrome';
import { noteUse, pageInUse, whenUsed } from './in-use';

/** A random id for this tab; `randomUUID` is missing on a plain-HTTP address. */
function tabId(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  const hex = [...crypto.getRandomValues(new Uint8Array(16))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`;
}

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
    const tab = tabId();
    // the order of a beat and the leave after it must hold, or a ghost stays for a minute
    let last: Promise<unknown> = Promise.resolve();
    let here = false;
    let done = false;
    const beat = async () => {
      if (!pageInUse()) return leave();
      here = true;
      const sent = api<{ viewers: { id: string; name: string }[] }>(
        `/conversations/${id}/viewing`,
        { method: 'POST', body: { tab } },
      );
      last = sent.catch(() => undefined);
      try {
        const r = await sent;
        if (!done && here) setViewers(r.viewers);
      } catch {
        // the next beat tries again; the last names shown would be a guess
        if (!done) setViewers([]);
      }
    };
    const leave = (closing = false) => {
      if (!here) return;
      here = false;
      if (!done) {
        setViewers([]);
        setTyping(null);
      }
      // keepalive: also when the page is closing
      const tell = () =>
        fetch(`/api/conversations/${id}/viewing?tab=${tab}`, {
          method: 'DELETE',
          headers: { 'x-sb-csrf': '1' },
          keepalive: true,
        }).catch(() => undefined);
      if (closing) void tell();
      // back in the conversation meanwhile: the person never left
      else void last.then(() => (here ? undefined : tell()));
    };
    beatRef.current = () => void beat();
    const onHide = () => leave(true);
    // opening the conversation is a use of the page
    noteUse();
    void beat();
    const timer = setInterval(() => void beat(), VIEWING_BEAT_MS);
    const onVisible = () => void beat();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pagehide', onHide);
    const stop = whenUsed(() => {
      if (!here && document.visibilityState === 'visible') void beat();
    });
    return () => {
      leave();
      done = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pagehide', onHide);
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

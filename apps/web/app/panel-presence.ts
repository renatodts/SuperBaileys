'use client';

import { useEffect } from 'react';
import { api } from '../lib/client';
import { PRESENCE_BEAT_MS } from '../lib/departments';
import { pageInUse, whenUsed } from './in-use';

/**
 * Tells the api somebody is using the panel (58-inbox-queues criterion 10), on any page: only
 * while the tab is visible and was used in the last minutes, and again at the first use after a
 * pause. An open tab nobody looks at says nothing.
 */
export function usePanelPresence() {
  useEffect(() => {
    let sentAt = 0;
    const beat = () => {
      if (!pageInUse()) return;
      sentAt = Date.now();
      api('/me/presence', { method: 'POST' }).catch(() => undefined);
    };
    const back = () => {
      if (Date.now() - sentAt >= PRESENCE_BEAT_MS) beat();
    };
    const stop = whenUsed(back);
    document.addEventListener('visibilitychange', back);
    beat();
    const timer = setInterval(beat, PRESENCE_BEAT_MS);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', back);
      clearInterval(timer);
    };
  }, []);
}

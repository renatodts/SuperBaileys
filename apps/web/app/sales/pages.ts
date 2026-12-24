import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/client';
import { type RealtimeEvent, useRealtime } from '../chrome';

/** Several events of one change, or an import of contacts, make one read. */
const SETTLE_MS = 200;
const RETRY_MS = 3000;

/**
 * A list read by pages that keeps up by itself: each read fetches pages 1..n of `path`, which has its
 * query, and an answer to an older request never replaces a newer one. `wants` says which events are of
 * the list. Null: nothing to read.
 */
export function usePages<T>(path: string | null, wants: (e: RealtimeEvent) => boolean) {
  // with what it answers: the rows of another contact or workspace are never shown as these
  const [read, setRead] = useState<{ path: string; pages: T[] } | null>(null);
  const pages = read && read.path === path ? read.pages : null;
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const wanted = useRef(1);
  const latest = useRef(0);

  const load = useCallback(
    async (n: number) => {
      if (!path) return;
      const ticket = ++latest.current;
      wanted.current = n;
      try {
        const got = await Promise.all(
          Array.from({ length: n }, (_, i) =>
            api<T>(`${path}${path.includes('?') ? '&' : '?'}page=${i + 1}`),
          ),
        );
        if (ticket !== latest.current) return;
        setRead({ path, pages: got });
        setFailed(false);
      } catch {
        if (ticket === latest.current) setFailed(true);
      }
    },
    [path],
  );
  const reload = useCallback(() => load(wanted.current), [load]);

  useEffect(() => {
    latest.current++;
    setRead(null);
    setFailed(false);
    void load(1);
  }, [load]);

  // where nothing says that they could not be read, one more try
  const retried = useRef<typeof load | null>(null);
  useEffect(() => {
    if (!failed || pages || retried.current === load) return;
    retried.current = load;
    const t = setTimeout(() => void load(1), RETRY_MS);
    return () => clearTimeout(t);
  }, [failed, pages, load]);

  const later = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const now = useRef(reload);
  now.current = reload;
  useEffect(() => () => clearTimeout(later.current), []);
  useRealtime(
    (e) => {
      if (!wants(e)) return;
      clearTimeout(later.current);
      later.current = setTimeout(() => void now.current(), SETTLE_MS);
    },
    () => void reload(),
  );

  async function more() {
    setLoadingMore(true);
    await load(wanted.current + 1);
    setLoadingMore(false);
  }

  return { pages, failed, loadingMore, reload, more };
}

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/client';
import type { StorePeople } from '../../lib/store-people';
import { useRealtime } from '../chrome';

/** The people of a workspace's store, kept fresh; undefined until read, and read only when `asks`. */
export function useStorePeople(workspaceId: string, asks: boolean) {
  const [read, setRead] = useState<{ of: string; people: StorePeople } | null>(null);
  const [failed, setFailed] = useState(false);
  const asked = useRef(0);
  /** The newest answer on screen: a slower, older one never takes its place. */
  const shown = useRef(0);
  const reload = useCallback(async () => {
    const ticket = ++asked.current;
    if (!asks || !workspaceId) return;
    try {
      const people = await api<StorePeople>(`/store-people?workspaceId=${workspaceId}`);
      if (ticket < shown.current) return;
      shown.current = ticket;
      setRead({ of: workspaceId, people });
      setFailed(false);
    } catch {
      if (ticket === asked.current) setFailed(true);
    }
  }, [workspaceId, asks]);
  useEffect(() => {
    void reload();
  }, [reload]);
  // a sale of the store arrived, somebody was linked, or the store changed
  useRealtime(
    (e) => {
      if (e.kind === 'deal' && e.workspaceId === workspaceId) void reload();
    },
    () => void reload(),
  );
  // never the people of the workspace that was on screen before
  const people = asks && read?.of === workspaceId ? read.people : undefined;
  return { people, failed, reload };
}

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/client';
import { type Funnel, pipelineKey } from '../../lib/sales';
import { useRealtime } from '../chrome';

// The company's funnels in the panel (63-sales-pipelines): read, picked and remembered.

/** The company's funnels with their stages; null until they arrive. Follows other people's changes. */
export function useFunnels(companyId: string) {
  const [funnels, setFunnels] = useState<Funnel[] | null>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(0);
  const load = useCallback(async () => {
    const ticket = ++latest.current;
    try {
      const r = await api<{ pipelines: Funnel[] }>(`/companies/${companyId}/pipelines`);
      if (ticket === latest.current) {
        setFunnels(r.pipelines);
        setFailed(false);
      }
      return r.pipelines;
    } catch {
      if (ticket === latest.current) setFailed(true);
      return null;
    }
  }, [companyId]);
  useEffect(() => {
    setFunnels(null);
    void load();
  }, [load]);
  useRealtime(
    (e) => {
      // a funnel or stage changed: the event names no deal
      if (e.kind === 'deal' && !e.dealId && e.companyId === companyId) void load();
    },
    () => void load(),
  );
  return { funnels, failed: failed && !funnels, reload: load };
}

/** A stage select's options, grouped by funnel in a company with several (criterion 7). */
export function StageOptions({
  funnels,
  current,
}: {
  funnels: Funnel[];
  /** The stage the select shows, kept while the list is loading or old. */
  current?: { id: string; name: string } | undefined;
}) {
  const known = funnels.some((p) => p.stages.some((s) => s.id === current?.id));
  const options = (p: Funnel) =>
    p.stages.map((s) => (
      <option key={s.id} value={s.id}>
        {s.name}
      </option>
    ));
  return (
    <>
      {current && !known && <option value={current.id}>{current.name}</option>}
      {funnels.length > 1
        ? funnels.map((p) => (
            <optgroup key={p.id} label={p.name}>
              {options(p)}
            </optgroup>
          ))
        : funnels.map(options)}
    </>
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function stored(userId: string, companyId: string): string | null {
  try {
    const v = window.localStorage.getItem(pipelineKey(userId, companyId));
    return v && UUID.test(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * The board's funnel (criterion 5): the link's, else the one the person picked last in this company,
 * else null, the company's default. `forget` drops one that is gone.
 */
export function useFunnelChoice(userId: string, companyId: string, link: string | undefined) {
  const [linked, setLinked] = useState(link && UUID.test(link) ? link : null);
  const [picked, setPicked] = useState<Record<string, string | null>>({});
  // the browser's memory is read only once there is a company, which is after the first render
  const id = !companyId
    ? null
    : (linked ?? (companyId in picked ? (picked[companyId] ?? null) : stored(userId, companyId)));
  const set = useCallback(
    (next: string | null) => {
      setLinked(null);
      setPicked((p) => ({ ...p, [companyId]: next }));
      try {
        const key = pipelineKey(userId, companyId);
        if (next) window.localStorage.setItem(key, next);
        else window.localStorage.removeItem(key);
      } catch {
        // private mode: the choice lasts while the page is open
      }
    },
    [userId, companyId],
  );
  return {
    id,
    choose: set,
    /** The funnel is gone: a link's is dropped first, and the remembered one is tried next. */
    forget: useCallback(() => (linked ? setLinked(null) : set(null)), [linked, set]),
    /** Another company: the link's funnel is not of it. */
    unlink: useCallback(() => setLinked(null), []),
  };
}

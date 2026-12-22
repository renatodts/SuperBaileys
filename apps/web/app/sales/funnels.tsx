'use client';

import { SortableList } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import type { Translate } from '../../lib/i18n';
import {
  dealCountsText,
  deleteFunnelText,
  type Funnel,
  pipelineKey,
  salesErrorText,
} from '../../lib/sales';
import { useRealtime } from '../chrome';
import { useT } from '../i18n';
import { ConfirmButton, ErrorLine, Modal } from '../ui';

// The company's funnels in the panel (63-sales-pipelines): read, picked, remembered and managed.

/** The company's funnels with their stages; null until they arrive. Follows other people's changes. */
export function useFunnels(companyId: string) {
  const [funnels, setFunnels] = useState<Funnel[] | null>(null);
  const latest = useRef(0);
  const load = useCallback(async () => {
    const ticket = ++latest.current;
    try {
      const r = await api<{ pipelines: Funnel[] }>(`/companies/${companyId}/pipelines`);
      if (ticket === latest.current) setFunnels(r.pipelines);
      return r.pipelines;
    } catch {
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
  return { funnels, reload: load };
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

const errorOf = (tr: Translate, err: unknown) =>
  err instanceof ApiError ? salesErrorText(tr, err.code, err.body) : salesErrorText(tr, undefined);

/** "Funis" (criteria 2-4a): admins and masters only; the api checks the role too. */
export function FunnelManager({
  companyId,
  onClose,
  onChanged,
}: {
  companyId: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const tr = useT();
  const { funnels, reload } = useFunnels(companyId);
  const [error, setError] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [name, setName] = useState('');
  const [asking, setAsking] = useState<{ funnel: Funnel; flows: string[] } | null>(null);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await reload();
      onChanged();
      return true;
    } catch (err) {
      setError(errorOf(tr, err));
      // somebody else may have changed the list meanwhile
      void reload();
      return false;
    }
  }

  function rename(p: Funnel) {
    const v = (names[p.id] ?? p.name).trim();
    const drop = () =>
      setNames((all) => {
        const { [p.id]: _, ...rest } = all;
        return rest;
      });
    if (!v || v === p.name) return drop();
    void run(() => api(`/pipelines/${p.id}`, { method: 'PATCH', body: { name: v } })).then(drop);
  }

  /** Asks the api first: what the funnel holds and which flows use it (criterion 4a). */
  async function askDelete(funnel: Funnel) {
    setError(null);
    try {
      const u = await api<{
        deals: { open: number; won: number; lost: number };
        flows: string[];
      }>(`/pipelines/${funnel.id}/usage`);
      if (dealCountsText(tr, u.deals)) {
        return setError(`${funnel.name}: ${salesErrorText(tr, 'pipeline_not_empty', u.deals)}`);
      }
      setAsking({ funnel, flows: u.flows });
    } catch (err) {
      setError(errorOf(tr, err));
      void reload();
    }
  }

  return (
    <Modal
      label={tr('sales.pipelines')}
      title={tr('sales.pipelines')}
      size="wide"
      onClose={onClose}
    >
      {!funnels && (
        <p className="muted" aria-busy="true">
          {tr('common.loading')}
        </p>
      )}
      {funnels && (
        <SortableList
          className="stage-list funnel-list"
          label={tr('sales.pipelines')}
          items={funnels}
          getId={(p) => p.id}
          getLabel={(p) => p.name}
          onMove={(id, after) =>
            run(() => api(`/pipelines/${id}`, { method: 'PATCH', body: { after } }))
          }
          renderItem={(p, { handle }) => (
            <>
              {handle}
              <input
                aria-label={tr('sales.nameOfThePipelineP', { p: p.name })}
                value={names[p.id] ?? p.name}
                maxLength={40}
                onChange={(e) => setNames({ ...names, [p.id]: e.target.value })}
                onBlur={() => rename(p)}
              />
              {p.isDefault ? (
                <span className="chip">{tr('sales.default')}</span>
              ) : (
                <span className="row-actions">
                  <ConfirmButton
                    label={tr('sales.makeDefault')}
                    question={tr('sales.makePTheDefaultPipelineDeals', { p: p.name })}
                    onConfirm={async () => {
                      await run(() =>
                        api(`/pipelines/${p.id}`, { method: 'PATCH', body: { isDefault: true } }),
                      );
                    }}
                  />
                  <button
                    type="button"
                    aria-label={tr('sales.deleteP', { p: p.name })}
                    onClick={() => void askDelete(p)}
                  >
                    {tr('common.delete')}
                  </button>
                </span>
              )}
            </>
          )}
        />
      )}
      <form
        className="inline"
        onSubmit={(e) => {
          e.preventDefault();
          const v = name.trim();
          if (!v) return;
          void run(() => api('/pipelines', { method: 'POST', body: { companyId, name: v } })).then(
            (ok) => {
              if (ok) setName('');
            },
          );
        }}
      >
        <label>
          {tr('sales.newPipeline')}
          <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
        </label>
        <button type="submit">{tr('sales.add')}</button>
      </form>
      <ErrorLine error={error} />
      {asking && (
        <Modal
          label={tr('sales.deletePipeline')}
          title={tr('sales.deletePipeline')}
          onClose={() => setAsking(null)}
        >
          <p>{deleteFunnelText(tr, asking.funnel.name, asking.flows)}</p>
          <div className="row-actions">
            <button
              type="button"
              className="danger"
              onClick={() => {
                const { id } = asking.funnel;
                setAsking(null);
                void run(() => api(`/pipelines/${id}`, { method: 'DELETE' }));
              }}
            >
              {tr('common.delete')}
            </button>
            <button type="button" onClick={() => setAsking(null)}>
              {tr('common.cancel')}
            </button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}

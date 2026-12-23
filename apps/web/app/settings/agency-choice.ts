'use client';

import { useToast } from '@superbaileys/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/client';
import { agenciesShown } from '../../lib/mode';
import { agencyOf } from '../../lib/settings';
import type { Me } from '../../lib/types';
import { useBrand } from '../brand';
import type { Agency } from './agency';
import type { AgencyChoice } from './parts';

/**
 * Loads the page on an agency, as the top bar does: the look, the companies and the access of the
 * whole panel are of the active agency, so nothing of the one before may stay.
 */
export function openAgency(id: string) {
  const tab = new URLSearchParams(window.location.search).get('tab') ?? '';
  window.location.assign(`/settings/agency?${new URLSearchParams({ tab, agency: id })}`);
}

/** Opens the brand or the domain of another agency of the person, which becomes the active one. */
export async function openAgencyBrand(id: string, tab: string): Promise<void> {
  await api('/me/agency', { method: 'POST', body: { agencyId: id } });
  window.location.assign(`/settings/brand?${new URLSearchParams({ tab, company: 'agency' })}`);
}

/**
 * The agency on screen in the Agency category (82-settings-page criteria 20, 21). Picking one the
 * person works in also makes it the active one, as in the top bar, so Companies, Masters and Audit
 * log are always of the agency that the picker names. Any other shows its details alone.
 */
export function useAgencyChoice(
  me: Me,
  enabled: boolean,
  wanted: string | null,
): AgencyChoice & { foreign: boolean } {
  const [all, setAll] = useState<Agency[] | null>(null);
  const list = useMemo(() => all && agenciesShown(me, all), [me, all]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const say = useToast('success');
  const setNotice = useCallback<AgencyChoice['setNotice']>((n) => say(n?.text ?? null), [say]);
  // a link to an agency of theirs opens the active one: the top bar may have changed it since. On a
  // custom domain the active one never changes, so there the link says what was on screen
  const { pinned } = useBrand();
  const [chosen, setChosen] = useState(() =>
    !pinned && me.agencies.some((a) => a.id === wanted) ? null : wanted,
  );
  const reload = useCallback(async () => {
    const r = await api<Agency[]>('/admin/agencies').catch(() => null);
    if (r) setAll(r);
    setFailed(!r);
  }, []);
  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, reload]);

  const id = enabled ? agencyOf(me.activeAgencyId, list, chosen) : null;
  const pick = useCallback(
    async (to: string, own = me.agencies.some((a) => a.id === to)) => {
      if (own && to !== me.activeAgencyId) {
        setBusy(true);
        // refused on the domain of another agency, or without access: then its details alone
        const r = await api('/me/agency', { method: 'POST', body: { agencyId: to } }).catch(
          () => null,
        );
        if (r) return openAgency(to);
        setBusy(false);
      }
      setChosen(to);
    },
    [me],
  );
  return useMemo(
    () => ({
      list,
      failed,
      busy,
      notice: null,
      setNotice,
      picked: list?.find((a) => a.id === id) ?? null,
      reload,
      pick,
      id,
      foreign: id !== null && id !== me.activeAgencyId,
    }),
    [list, failed, busy, setNotice, reload, pick, id, me.activeAgencyId],
  );
}

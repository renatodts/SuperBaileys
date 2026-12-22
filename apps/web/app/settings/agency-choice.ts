'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/client';
import { agencyOf } from '../../lib/settings';
import type { Me } from '../../lib/types';
import type { Agency } from './agency';
import type { AgencyChoice } from './parts';

/**
 * The agency on screen in the Agency category (82-settings-page criteria 20, 21). An agency the person
 * works in is always the active one, as in the top bar, so Companies, Masters and Audit log are of
 * the agency that the picker names. Any other shows its details alone.
 */
export function useAgencyChoice(
  me: Me,
  enabled: boolean,
  wanted: string | null,
): AgencyChoice & { id: string | null; foreign: boolean } {
  const [list, setList] = useState<Agency[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [chosen, setChosen] = useState(wanted);
  const reload = useCallback(async () => {
    const r = await api<Agency[]>('/admin/agencies').catch(() => null);
    if (r) setList(r);
    setFailed(!r);
  }, []);
  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, reload]);

  const id = enabled ? agencyOf(me, list, chosen) : null;
  const pick = useCallback(
    async (to: string, own = me.agencies.some((a) => a.id === to)) => {
      if (own && to !== me.activeAgencyId) {
        const r = await api('/me/agency', { method: 'POST', body: { agencyId: to } }).catch(
          () => null,
        );
        // it was blocked, or left, since the page was opened: the list says what is true now
        if (!r) return reload();
        const tab = new URLSearchParams(window.location.search).get('tab') ?? '';
        window.location.assign(`/settings/agency?${new URLSearchParams({ tab, agency: to })}`);
        return;
      }
      setChosen(to);
    },
    [me, reload],
  );
  return useMemo(
    () => ({
      list,
      failed,
      picked: list?.find((a) => a.id === id) ?? null,
      reload,
      pick,
      id,
      foreign: id !== null && id !== me.activeAgencyId,
    }),
    [list, failed, reload, pick, id, me.activeAgencyId],
  );
}

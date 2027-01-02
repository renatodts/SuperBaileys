'use client';

import { Bone, Skeleton, Switch, useToast } from '@superbaileys/ui';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client';
import { useT } from '../i18n';
import { useRunner } from '../ui';

interface PoweredByState {
  poweredBy: boolean;
}

/** Platform › SuperBaileys branding (135-powered-by criterion 1). */
export function PlatformPoweredBy() {
  const tr = useT();
  const router = useRouter();
  const [state, setState] = useState<PoweredByState | null>(null);
  const [failed, setFailed] = useState(false);
  const say = useToast('success');
  const { busy, run } = useRunner('toast');
  const load = useCallback(async () => {
    const r = await api<PoweredByState>('/admin/powered-by').catch(() => null);
    if (r) setState(r);
    setFailed(!r);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!state)
    return failed ? (
      <div className="empty">
        <p>{tr('settings.couldntLoadPoweredBy')}</p>
        <button type="button" onClick={() => void load()}>
          {tr('common.tryAgain')}
        </button>
      </div>
    ) : (
      <Skeleton>
        <section className="ui-card">
          <div>
            <Bone w={220} />
            <Bone w="80%" />
          </div>
        </section>
      </Skeleton>
    );

  async function save(poweredBy: boolean) {
    say(null);
    const r = await run(() =>
      api<PoweredByState>('/admin/powered-by', { method: 'PUT', body: { poweredBy } }),
    );
    if (!r) return;
    setState(r);
    say(tr('common.saved'));
    // the menu and the line under the page follow the brand of the layout
    router.refresh();
  }
  return (
    <section className="ui-card" aria-label={tr('settings.poweredByTab')}>
      <Switch
        label={tr('settings.showPoweredBy')}
        description={tr('settings.showPoweredByHelp')}
        checked={state.poweredBy}
        busy={busy}
        onChange={(on) => void save(on)}
      />
    </section>
  );
}

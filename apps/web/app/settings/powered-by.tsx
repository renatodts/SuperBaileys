'use client';

import { Bone, Skeleton, Switch, useToast } from '@superbaileys/ui';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client';
import { useT } from '../i18n';
import { useRunner } from '../ui';
import { BlockFailed, InstallationBlock } from './installation-block';

interface PoweredByState {
  poweredBy: boolean;
}

/** Platform › Installation: the SuperBaileys branding (135-powered-by criterion 1). */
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

  const title = tr('settings.poweredBy');
  if (!state)
    return failed ? (
      <BlockFailed
        title={title}
        text={tr('settings.couldntLoadPoweredBy')}
        onRetry={() => void load()}
      />
    ) : (
      <Skeleton>
        <InstallationBlock title={title} line={tr('settings.showPoweredByHelp')}>
          <Bone kind="block" w={38} h={22} />
        </InstallationBlock>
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
    <section aria-label={title}>
      <Switch
        className="installation-switch"
        label={title}
        description={tr('settings.showPoweredByHelp')}
        checked={state.poweredBy}
        busy={busy}
        onChange={(on) => void save(on)}
      />
    </section>
  );
}

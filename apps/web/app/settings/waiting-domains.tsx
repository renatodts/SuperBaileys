'use client';

import { useToast } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client';
import { useT } from '../i18n';
import { ConfirmDialog, useRunner } from '../ui';

/** A domain that still opens every workspace of a former organization (118-workspaces-only 10). */
export interface WaitingDomain {
  domain: string;
  name: string;
  /** The active ones; `domain`: one of its own, so it can't take this one. */
  workspaces: { id: string; name: string; domain: string | null }[];
}

export interface Waiting {
  list: WaitingDomain[];
  set: (list: WaitingDomain[]) => void;
  load: () => Promise<void>;
}

/** Read by the browser on every page of Settings, for the dot on the menu; a failure is no answer. */
export function useWaitingDomains(asks: boolean): Waiting {
  const [list, set] = useState<WaitingDomain[]>([]);
  const load = useCallback(async () => {
    const r = await api<WaitingDomain[]>('/admin/domains/waiting').catch(() => null);
    if (r) set(r);
  }, []);
  useEffect(() => {
    if (asks) void load();
  }, [asks, load]);
  return { list, set, load };
}

/** Over the tabs of Platform, while a domain waits for its workspace. */
export function WaitingDomains({ waiting }: { waiting: Waiting }) {
  return waiting.list.map((d) => (
    <WaitingCard key={d.domain} of={d} onChange={waiting.set} onRefused={waiting.load} />
  ));
}

function WaitingCard({
  of: { domain, name, workspaces },
  onChange,
  onRefused,
}: {
  of: WaitingDomain;
  onChange: (list: WaitingDomain[]) => void;
  /** Somebody may have settled it, or changed the workspaces, meanwhile. */
  onRefused: () => Promise<void>;
}) {
  const tr = useT();
  const say = useToast('success');
  // a toast, because the card may be gone once the list is read again
  const { busy, run } = useRunner('toast');
  const [chosen, setChosen] = useState('');
  const [leaving, setLeaving] = useState(false);

  async function settle(workspaceId: string | null) {
    const r = await run(() =>
      api<WaitingDomain[]>('/admin/domains/waiting', {
        method: 'POST',
        body: { domain, workspaceId },
      }),
    );
    if (!r) return void onRefused();
    const workspace = workspaces.find((w) => w.id === workspaceId)?.name;
    say(
      workspace
        ? tr('domains.domainGiven', { domain, workspace })
        : tr('domains.domainLetGo', { domain }),
    );
    onChange(r);
  }

  const none = workspaces.length === 0;
  return (
    <form
      className="ui-card"
      aria-label={domain}
      onSubmit={(e) => {
        e.preventDefault();
        void settle(chosen);
      }}
    >
      <h2>{tr(none ? 'domains.waitingNobodyTitle' : 'domains.waitingTitle', { domain })}</h2>
      <p className="muted">
        {tr(none ? 'domains.waitingNobody' : 'domains.waitingText', { name })}
      </p>
      {!none && (
        <label className="waiting-pick">
          {tr('common.workspace')}
          <select
            required
            value={chosen}
            disabled={busy || workspaces.every((w) => w.domain)}
            onChange={(e) => setChosen(e.target.value)}
          >
            <option value="">{tr('domains.chooseAWorkspace')}</option>
            {workspaces.map((w) => (
              <option key={w.id} value={w.id} disabled={w.domain !== null}>
                {w.domain ? tr('domains.waitingTaken', { name: w.name, domain: w.domain }) : w.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="row-actions">
        {!none && (
          <button type="submit" className="primary" disabled={busy || !chosen}>
            {tr('domains.giveDomain')}
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => setLeaving(true)}>
          {tr('domains.letGo')}
        </button>
      </div>
      {leaving && (
        <ConfirmDialog
          label={tr('domains.letGoTitle', { domain })}
          question={tr('domains.letGoAsk')}
          confirmLabel={tr('domains.letGoConfirm')}
          onConfirm={() => settle(null)}
          onClose={() => setLeaving(false)}
        />
      )}
    </form>
  );
}

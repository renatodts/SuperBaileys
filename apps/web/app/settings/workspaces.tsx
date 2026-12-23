'use client';

import { Fields, useToast } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { parseLimitInput } from '../../lib/accounts';
import { api } from '../../lib/client';
import type { Translate } from '../../lib/i18n';
import { severalAgencies } from '../../lib/mode';
import { useT } from '../i18n';
import { ErrorLine, Hint, Modal, useRunner } from '../ui';
import { Rows, useSettings } from './parts';

interface Workspace {
  id: string;
  name: string;
  agencyName: string;
  status: 'active' | 'archived';
  limits: { numbers?: number; users?: number };
  usage: { numbers: number; users: number; pending: number };
}

/** "2 of 5 WhatsApp numbers · 12 people · 1 pending invitation" */
function usageText(tr: Translate, { limits, usage }: Workspace): string {
  const of = (key: 'usedNumbers' | 'usedPeople', n: number, max?: number) => {
    if (max === undefined) return tr(`settings.${key}`, { n: String(n), count: n });
    // "5 of 3" would read as a mistake
    if (n > max)
      return tr('settings.overLimit', {
        used: tr(`settings.${key}`, { n: String(n), count: n }),
        max,
      });
    return tr(`settings.${key}`, { n: tr('settings.nOfMax', { n, max }), count: max });
  };
  return [
    of('usedNumbers', usage.numbers, limits.numbers),
    of('usedPeople', usage.users, limits.users),
    usage.pending > 0 && tr('settings.pendingInvitations', { n: usage.pending }),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Platform › Workspaces: every one of the installation and its limits (118-workspaces-only 12). */
export function Workspaces() {
  const tr = useT();
  const { me } = useSettings();
  const [list, setList] = useState<Workspace[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<Workspace | null>(null);
  const say = useToast('success');
  const load = useCallback(async () => {
    const r = await api<Workspace[]>('/admin/workspaces').catch(() => null);
    if (r) setList(r);
    setFailed(!r);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <Rows
        label={tr('settings.companies')}
        head={[tr('common.company'), tr('common.status')]}
        empty={tr('team.noCompaniesYet')}
        failed={failed && !list && tr('settings.couldntLoadTheList')}
        onRetry={() => void load()}
        items={
          list?.map((w) => ({
            id: w.id,
            name: w.name,
            sub: [severalAgencies(me) && w.agencyName, usageText(tr, w)]
              .filter(Boolean)
              .join(' · '),
            state:
              w.status === 'active' ? (
                <span className="badge">{tr('common.active')}</span>
              ) : (
                <span className="badge warn">{tr('team.archived')}</span>
              ),
            open: {
              label: tr('settings.limitsOf', { name: w.name }),
              onOpen: () => setEditing(w),
            },
          })) ?? null
        }
      />
      {editing && (
        <LimitsDialog
          of={editing}
          onClose={() => setEditing(null)}
          onSaved={(w) => {
            setEditing(null);
            setList((now) => now?.map((x) => (x.id === w.id ? w : x)) ?? null);
            say(tr('settings.limitsSaved'));
          }}
        />
      )}
    </>
  );
}

function LimitsDialog({
  of: w,
  onClose,
  onSaved,
}: {
  of: Workspace;
  onClose: () => void;
  onSaved: (w: Workspace) => void;
}) {
  const tr = useT();
  const { error, setError, busy, run } = useRunner();
  const title = tr('settings.limitsOf', { name: w.name });

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const read = (k: string) => parseLimitInput(String(f.get(k) ?? ''));
    const limits = { numbers: read('numbers'), users: read('users') };
    if (Object.values(limits).includes('invalid'))
      return setError(tr('admin.limitsMustBeWholeNumbers'));
    const r = await run(() =>
      api<Workspace>(`/admin/workspaces/${w.id}`, { method: 'PATCH', body: { limits } }),
    );
    if (r) onSaved(r);
  }
  const { numbers, users, pending } = w.usage;
  const field = (k: 'numbers' | 'users', label: string, inUse: string) => (
    <label>
      {label}
      <input
        name={k}
        aria-describedby={`limit-${k}`}
        placeholder={tr('admin.noLimit')}
        inputMode="numeric"
        pattern="[0-9]*"
        defaultValue={w.limits[k] ?? ''}
      />
      <Hint id={`limit-${k}`}>{inUse}</Hint>
    </label>
  );
  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="primary" type="submit" form="workspace-limits" disabled={busy}>
            {busy ? tr('common.saving') : tr('common.save')}
          </button>
          <button type="button" onClick={onClose}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      <form id="workspace-limits" className="stack" onSubmit={save} aria-label={title}>
        <p className="muted">{tr('settings.limitsHint')}</p>
        <Fields>
          {field('numbers', tr('common.numbers'), tr('settings.inUse', { n: numbers }))}
          {field(
            'users',
            tr('admin.users'),
            pending > 0
              ? tr('settings.inUseAndInvited', { n: users, pending })
              : tr('settings.inUse', { n: users }),
          )}
        </Fields>
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

'use client';

import { Bone, Bones, Card, Skeleton, useToast } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import {
  aiErrorText,
  aiFailureText,
  type Connection,
  connectionsPath,
  inUseText,
  keyProblem,
  type Preset,
  type TestResult,
} from '../../lib/ai';
import { ApiError, api } from '../../lib/client';
import { useT } from '../i18n';
import { Icon } from '../visual';
import { ConnectionForm } from './connection-form';

/** The providers a form offers; empty until read. */
export function usePresets(): Preset[] {
  const [presets, setPresets] = useState<Preset[]>([]);
  useEffect(() => {
    void api<Preset[]>('/ai-presets').then(setPresets, () => undefined);
  }, []);
  return presets;
}

/**
 * What can be done with the connections of one owner, a workspace or the platform (`owner` null):
 * add, edit, test and delete. Each answer is a toast.
 */
export function useConnectionEditor({
  owner,
  presets,
  perWorkspace = false,
  personal = true,
  load,
  onAdded,
  onDeleted,
}: {
  owner: string | null;
  presets: Preset[];
  perWorkspace?: boolean;
  /** No workspace is named in what holds a connection: there is only one. */
  personal?: boolean;
  load: () => Promise<void>;
  onAdded?: (added: Connection) => void;
  onDeleted: (id: string) => void;
}) {
  const tr = useT();
  const [form, setForm] = useState<{ connection: Connection | null } | null>(null);
  const setError = useToast('error');
  const setNotice = useToast('success');
  const warn = useToast('warning');
  /** The connections being tested or activated. */
  const [busy, setBusy] = useState<string[]>([]);
  /** The connection whose pressed button was off for a while, or went away. */
  const [moved, setMoved] = useState<string | null>(null);
  /** What the last test of each found wrong: it stays on the card after the toast is closed. */
  const [broken, setBroken] = useState<Record<string, string | null>>({});
  const path = connectionsPath(owner);

  // the pressed button lost the focus: it goes to the first one of the card
  useEffect(() => {
    if (!moved) return;
    setMoved(null);
    if (document.activeElement === document.body)
      document.getElementById(`connection-${moved}`)?.querySelector('button')?.focus();
  }, [moved]);

  function clear() {
    setError(null);
    setNotice(null);
    warn(null);
  }
  const open = (connection: Connection | null) => {
    clear();
    setForm({ connection });
  };

  /** Runs `work` with the buttons of the card off. */
  async function during(id: string, work: () => Promise<void>) {
    setBusy((b) => [...b, id]);
    await work();
    setBusy((b) => b.filter((x) => x !== id));
    setMoved(id);
  }

  const test = (c: Pick<Connection, 'id' | 'name'>) =>
    during(c.id, async () => {
      const failed = (text: string) =>
        setError(tr('connections.nameFailed', { name: c.name, text }));
      try {
        const r = await api<TestResult>(`${path}/${c.id}/test`, { method: 'POST' });
        setBroken((b) => ({
          ...b,
          [c.id]: r.ok
            ? null
            : tr(r.code === 'ai_auth' ? 'connections.keyRefused' : 'connections.testFailed'),
        }));
        if (!r.ok) failed(aiFailureText(tr, r, owner === null));
        else
          setNotice(
            r.via === 'chat'
              ? tr('connections.nameConnectedNoList', { name: c.name })
              : tr('connections.nameConnected', { name: c.name, count: r.count }),
          );
      } catch (err) {
        failed(aiErrorText(tr, err instanceof ApiError ? err.code : undefined, {}, 'connection'));
      }
    });

  async function remove(c: Connection) {
    clear();
    try {
      await api(`${path}/${c.id}`, { method: 'DELETE' });
      onDeleted(c.id);
      await load();
      setNotice(tr('connections.connectionDeleted'));
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === 'connection_in_use'
          ? inUseText(tr, err.body, 'all', personal)
          : aiErrorText(tr, err instanceof ApiError ? err.code : undefined, {}, 'connection'),
      );
    }
  }

  return {
    clear,
    setError,
    setNotice,
    during,
    refocus: setMoved,
    isBusy: (id: string) => busy.includes(id),
    problemOf: (id: string) => broken[id] ?? null,
    add: () => open(null),
    edit: (c: Connection) => open(c),
    test: (c: Connection) => {
      clear();
      return test(c);
    },
    remove,
    dialog: form && (
      <ConnectionForm
        owner={owner}
        connection={form.connection}
        presets={presets}
        perWorkspace={perWorkspace}
        onClose={() => setForm(null)}
        onSaved={async (saved, { added, tryIt }) => {
          // the connection does not work until the key is typed again
          if (saved.keyDropped) warn(tr('connections.theKeyWasRemovedBecauseThe'));
          else setNotice(tr(added ? 'connections.connectionAdded' : 'common.saved'));
          setForm(null);
          await load();
          if (added) onAdded?.(saved);
          // a wrong key is said now, not when a customer waits for an answer
          if (tryIt && !saved.keyDropped && !keyProblem(tr, saved)) void test(saved);
        }}
        onKeyRemoved={async () => {
          setForm(null);
          setNotice(tr('connections.keyRemoved'));
          await load();
        }}
      />
    ),
  };
}

export const ConnectionsSkeleton = () => (
  <Skeleton>
    <ul className="ai-list">
      <Bones n={2}>
        {(i) => (
          <li>
            <Card
              icon={<Icon name="spark" />}
              title={<Bone w={120 + i * 40} />}
              description={<Bone w={200} />}
              actions={
                <>
                  <Bone kind="button" w={76} />
                  <Bone kind="button" w={70} />
                  <Bone kind="button" w={40} />
                </>
              }
            />
          </li>
        )}
      </Bones>
    </ul>
  </Skeleton>
);

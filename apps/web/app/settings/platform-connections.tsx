'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type Connection,
  type ConnectionWorkspace,
  connectionActive,
  inUseText,
  limitReached,
  providerOf,
  type UsageRow,
  usageShown,
} from '../../lib/ai';
import { ApiError, api } from '../../lib/client';
import { severalWorkspaces } from '../../lib/mode';
import { useT } from '../i18n';
import { EmptyState } from '../ui';
import { ConnectionCard, WorkspacesDialog } from './connection-cards';
import { ConnectionsSkeleton, useConnectionEditor, usePresets } from './connection-editor';
import { ConnectionUsage } from './connection-usage';
import { AddButton, useSettings } from './parts';
import { OwnCards, useWorkspaceConnections } from './workspace-connections';

/**
 * The connections of the platform and the workspaces that may use each (13-ai-agents S1, S4;
 * 118-workspaces-only criteria 6-8). In Personal, also what the one workspace added (131 criterion 14).
 */
export function PlatformConnections() {
  const tr = useT();
  const { me, workspaceId } = useSettings();
  const several = severalWorkspaces(me);
  const presets = usePresets();
  const [list, setList] = useState<Connection[] | null>(null);
  const [workspaces, setWorkspaces] = useState<ConnectionWorkspace[]>([]);
  /** The connection whose workspaces are open. */
  const [sharing, setSharing] = useState<string | null>(null);
  const [usage, setUsage] = useState<{ month: string; rows: UsageRow[] } | null>(null);
  const [failed, setFailed] = useState(false);

  /** Two reads may cross: only the newest one counts. */
  const reads = useRef(0);
  const load = useCallback(async () => {
    reads.current += 1;
    const read = reads.current;
    try {
      const [l, u] = await Promise.all([
        api<{ connections: Connection[]; workspaces: ConnectionWorkspace[] }>(
          '/admin/ai/connections',
        ),
        api<{ month: string; rows: UsageRow[] }>('/admin/ai/usage'),
      ]);
      if (read !== reads.current) return;
      setList(l.connections);
      setWorkspaces(l.workspaces);
      setUsage(u);
      setFailed(false);
    } catch {
      if (read === reads.current) setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const mine = several ? null : workspaceId || null;
  const own = useWorkspaceConnections(mine);
  /** The two reports change together: a limit raised here shows in the use of the workspace. */
  const reload = async () => {
    await Promise.all([load(), own.load()]);
  };

  /** What the api just accepted is shown even if the list can't be read again. */
  const allowed = async (id: string, workspaceId: string, on: boolean) => {
    setList(
      (l) =>
        l?.map((c) =>
          c.id === id
            ? {
                ...c,
                workspaceIds: [
                  ...c.workspaceIds.filter((w) => w !== workspaceId),
                  ...(on ? [workspaceId] : []),
                ],
              }
            : c,
        ) ?? null,
    );
    await reload();
  };

  /** Personal: the one workspace, while it is active. */
  const only = several ? undefined : workspaces[0];
  const shared = list?.find((c) => c.id === sharing);
  const editor = useConnectionEditor({
    owner: null,
    presets,
    perWorkspace: several,
    personal: !several,
    load: reload,
    // nobody may use it yet: the next step opens by itself
    onAdded: (c) => several && setSharing(c.id),
    onDeleted: (id) => setList((l) => l?.filter((c) => c.id !== id) ?? null),
  });

  const ownEditor = useConnectionEditor({
    owner: mine,
    presets,
    load: own.load,
    onDeleted: own.forget,
  });
  const added = own.view?.connections ?? [];
  // the workspace's own report has the platform's connections too
  const rows = own.view?.usage.rows ?? usageShown(usage?.rows ?? [], several, only?.id);

  /** Personal: the one workspace starts or stops using it. */
  async function activate(c: Connection, workspace: ConnectionWorkspace, on: boolean) {
    editor.clear();
    await editor.during(c.id, async () => {
      try {
        await api(`/admin/ai/connections/${c.id}/workspaces/${workspace.id}`, {
          method: 'PUT',
          body: { allowed: on },
        });
        await allowed(c.id, workspace.id, on);
        editor.setNotice(
          tr(on ? 'connections.nameActivated' : 'connections.nameDeactivated', { name: c.name }),
        );
      } catch (err) {
        editor.setError(
          err instanceof ApiError && err.code === 'connection_in_use'
            ? inUseText(tr, err.body, 'workspace', true)
            : tr('common.couldntSaveWhat', { what: c.name }),
        );
      }
    });
  }

  const card = (c: Connection, active: boolean) => (
    <ConnectionCard
      key={c.id}
      connection={c}
      provider={providerOf(tr, presets, c.preset)}
      active={active}
      full={only !== undefined && limitReached(rows, c.id)}
      workspaces={workspaces}
      several={several}
      broken={editor.problemOf(c.id)}
      busy={editor.isBusy(c.id)}
      onTest={() => void editor.test(c)}
      onEdit={() => editor.edit(c)}
      onChoose={() => setSharing(c.id)}
      onActivate={only && ((on) => void activate(c, only, on))}
      onDelete={() => editor.remove(c)}
    />
  );
  const active = list?.filter((c) => connectionActive(c, workspaces, !several)) ?? [];
  const inactive = list?.filter((c) => !active.includes(c)) ?? [];

  return (
    <>
      <AddButton label={tr('connections.newConnection')} onClick={editor.add} />
      {shared && (
        <WorkspacesDialog
          connection={shared}
          workspaces={workspaces}
          onChanged={(w, on) => allowed(shared.id, w, on)}
          onClose={() => {
            setSharing(null);
            editor.refocus(shared.id);
          }}
        />
      )}
      {editor.dialog}
      {ownEditor.dialog}

      {(failed && !list) || (own.failed && !own.view) ? (
        <p className="empty">{tr('connections.couldntLoadTheConnections')}</p>
      ) : list === null || (mine && !own.view) ? (
        <ConnectionsSkeleton />
      ) : list.length + added.length === 0 ? (
        <EmptyState
          icon="spark"
          title={tr('connections.noAiConnectionsYet')}
          text={tr(
            several ? 'connections.addAProviderThenChoose' : 'connections.addAProviderToStart',
          )}
        />
      ) : (
        <>
          {active.length + added.length > 0 && (
            <ul className="ai-list">
              {active.map((c) => card(c, true))}
              <OwnCards
                connections={added}
                editor={ownEditor}
                presets={presets}
                usage={rows}
                note={tr('connections.addedByTheWorkspace')}
              />
            </ul>
          )}
          {inactive.length > 0 && (
            <section className="ai-inactive" aria-labelledby="ai-inactive">
              <h2 id="ai-inactive">{tr('connections.notActive')}</h2>
              <ul className="ai-list">{inactive.map((c) => card(c, false))}</ul>
            </section>
          )}
        </>
      )}

      {usage && (several || only) && (
        <ConnectionUsage month={usage.month} rows={rows} several={several} />
      )}
    </>
  );
}

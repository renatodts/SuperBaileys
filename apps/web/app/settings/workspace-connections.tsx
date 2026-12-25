'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type Connection,
  connectionsPath,
  limitReached,
  type Preset,
  providerOf,
  type UsageRow,
  type WorkspaceConnections as View,
} from '../../lib/ai';
import { api } from '../../lib/client';
import { useT } from '../i18n';
import { EmptyState } from '../ui';
import { ConnectionCard, SharedConnectionCard } from './connection-cards';
import { ConnectionsSkeleton, useConnectionEditor, usePresets } from './connection-editor';
import { ConnectionUsage } from './connection-usage';
import { AddButton } from './parts';

/** The connections of a workspace, with their keys, limits and use; nothing is read without one. */
export function useWorkspaceConnections(workspaceId: string | null) {
  const [view, setView] = useState<View | null>(null);
  const [failed, setFailed] = useState(false);
  /** Two reads may cross: only the newest one counts. */
  const reads = useRef(0);
  const load = useCallback(async () => {
    if (!workspaceId) return;
    reads.current += 1;
    const read = reads.current;
    try {
      const v = await api<View>(connectionsPath(workspaceId));
      if (read !== reads.current) return;
      setView(v);
      setFailed(false);
    } catch {
      if (read === reads.current) setFailed(true);
    }
  }, [workspaceId]);
  useEffect(() => {
    void load();
  }, [load]);
  const forget = (id: string) =>
    setView((v) => v && { ...v, connections: v.connections.filter((c) => c.id !== id) });
  return { view, failed, load, forget };
}

/** The cards of the connections a workspace added, which its admins test, edit and delete. */
export function OwnCards({
  connections,
  editor,
  presets,
  usage,
  note,
}: {
  connections: Connection[];
  editor: ReturnType<typeof useConnectionEditor>;
  presets: Preset[];
  usage: UsageRow[];
  /** Said on each card, where they are beside the platform's. */
  note?: string;
}) {
  const tr = useT();
  return connections.map((c) => (
    <ConnectionCard
      key={c.id}
      connection={c}
      provider={providerOf(tr, presets, c.preset)}
      own={{ note }}
      active
      full={limitReached(usage, c.id)}
      broken={editor.problemOf(c.id)}
      busy={editor.isBusy(c.id)}
      onTest={() => void editor.test(c)}
      onEdit={() => editor.edit(c)}
      onDelete={() => editor.remove(c)}
    />
  ));
}

/** Settings › AI connections of a workspace (131-workspace-ai-connections criteria 12, 16-18). */
export function WorkspaceConnections({ workspaceId }: { workspaceId: string }) {
  const tr = useT();
  const presets = usePresets();
  const { view, failed, load, forget } = useWorkspaceConnections(workspaceId);
  const editor = useConnectionEditor({ owner: workspaceId, presets, load, onDeleted: forget });

  return (
    <>
      <AddButton label={tr('connections.newConnection')} onClick={editor.add} />
      {editor.dialog}
      {failed && !view ? (
        <p className="empty">{tr('connections.couldntLoadTheConnections')}</p>
      ) : !view ? (
        <ConnectionsSkeleton />
      ) : (
        <>
          {view.connections.length > 0 && (
            <section className="ai-inactive first" aria-label={tr('connections.ofThisWorkspace')}>
              {view.shared.length > 0 && <h2>{tr('connections.ofThisWorkspace')}</h2>}
              <ul className="ai-list">
                <OwnCards
                  connections={view.connections}
                  editor={editor}
                  presets={presets}
                  usage={view.usage.rows}
                />
              </ul>
            </section>
          )}
          {view.connections.length === 0 && view.shared.length === 0 && (
            <EmptyState
              icon="spark"
              title={tr('connections.noAiConnectionsYet')}
              text={tr('connections.addYourProvider')}
            />
          )}
          {view.shared.length > 0 && (
            <section
              className={view.connections.length > 0 ? 'ai-inactive' : 'ai-inactive first'}
              aria-labelledby="ai-shared"
            >
              <h2 id="ai-shared">{tr('connections.sharedByThePlatform')}</h2>
              <ul className="ai-list">
                {view.shared.map((c) => (
                  <SharedConnectionCard
                    key={c.id}
                    connection={c}
                    provider={providerOf(tr, presets, c.preset)}
                    full={limitReached(view.usage.rows, c.id)}
                  />
                ))}
              </ul>
            </section>
          )}
          {(view.connections.length > 0 ||
            view.shared.length > 0 ||
            view.usage.rows.length > 0) && (
            <ConnectionUsage month={view.usage.month} rows={view.usage.rows} several={false} />
          )}
        </>
      )}
    </>
  );
}

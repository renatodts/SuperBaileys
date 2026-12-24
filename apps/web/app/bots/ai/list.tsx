'use client';

import { SkeletonTable } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { type AiAgentItem, aiErrorText, type ConnectionChoice } from '../../../lib/ai';
import { ApiError, api } from '../../../lib/client';
import { AI_CONNECTIONS_HREF } from '../../../lib/settings';
import type { Me } from '../../../lib/types';
import { leaving } from '../../form-dialog';
import { rich, useT } from '../../i18n';
import { EmptyState } from '../../ui';
import { Icon } from '../../visual';
import { BotArea, useBotWorkspace } from '../area';
import { NameDialog } from '../name-dialog';
import { AgentSettings } from './settings';

/** "Bots › AI agents" (13-ai-agents criteria 16, 17): the workspace's AI agents. */
export function AiAgentList({ me }: { me: Me }) {
  const tr = useT();
  const workspace = useBotWorkspace(me);
  const workspaceId = workspace.id;
  const [list, setList] = useState<AiAgentItem[] | null>(null);
  const [connections, setConnections] = useState<ConnectionChoice[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [settings, setSettings] = useState(false);

  // the way here from an agent whose tools the workspace switched off
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('settings')) setSettings(true);
  }, []);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const [agents, conns] = await Promise.all([
        api<AiAgentItem[]>(`/ai-agents?workspaceId=${workspaceId}`),
        api<ConnectionChoice[]>(`/ai-connections?workspaceId=${workspaceId}`),
      ]);
      setList(agents);
      setConnections(conns);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function create(name: string) {
    try {
      const { id } = await api<{ id: string }>('/ai-agents', {
        method: 'POST',
        body: { workspaceId, name },
      });
      window.location.href = `/bots/ai/${id}`;
      return leaving();
    } catch (err) {
      return aiErrorText(
        tr,
        err instanceof ApiError ? err.code : undefined,
        err instanceof ApiError ? err.body : {},
        'agent',
      );
    }
  }

  const noConnection = connections !== null && connections.length === 0;

  return (
    <BotArea
      me={me}
      page="agents"
      workspace={workspace}
      action={
        <>
          <button type="button" disabled={!workspaceId} onClick={() => setSettings(true)}>
            <Icon name="settings" /> {tr('settings.settings')}
          </button>
          {(connections ? connections.length > 0 : !failed) && (
            <button
              className="primary"
              type="button"
              disabled={!connections}
              onClick={() => setCreating(true)}
            >
              <Icon name="plus" /> {tr('ai.newAiAgent')}
            </button>
          )}
        </>
      }
    >
      {settings && workspaceId && (
        <AgentSettings
          key={workspaceId}
          workspaceId={workspaceId}
          agents={list}
          onClose={() => setSettings(false)}
        />
      )}
      {creating && (
        <NameDialog
          title={tr('ai.newAiAgent')}
          placeholder={tr('common.eGSales')}
          onCreate={create}
          onClose={() => setCreating(false)}
        />
      )}
      {noConnection && (
        <p className="notice">
          {me.isSuperAdmin
            ? rich(
                tr,
                'ai.noAiConnectionsYetAddConnection',
                {},
                { a: (c) => <a href={AI_CONNECTIONS_HREF}>{c}</a> },
              )
            : tr('ai.askForAnAiConnection')}
        </p>
      )}
      {failed ? (
        <p className="empty">{tr('ai.couldntLoadTheAiAgents')}</p>
      ) : list === null ? (
        <SkeletonTable
          cols={[
            { label: tr('ai.agent') },
            { label: tr('common.connection') },
            { label: tr('common.model') },
          ]}
        />
      ) : list.length === 0 ? (
        <EmptyState icon="bot" title={tr('ai.noAiAgentsYet')} text={tr('ai.whatAnAiAgentDoes')} />
      ) : (
        <table>
          <thead>
            <tr>
              <th>{tr('ai.agent')}</th>
              <th>{tr('common.connection')}</th>
              <th>{tr('common.model')}</th>
            </tr>
          </thead>
          <tbody>
            {list.map((a) => (
              <tr key={a.id}>
                <td data-label={tr('ai.agent')}>
                  <a href={`/bots/ai/${a.id}`}>{a.name}</a>
                </td>
                <td data-label={tr('common.connection')}>{a.connection.name}</td>
                <td data-label={tr('common.model')}>{a.model || '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </BotArea>
  );
}

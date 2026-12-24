'use client';

import { SkeletonTable } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { type AgentList, botErrorText, entrySummary } from '../../lib/bots';
import { ApiError, api } from '../../lib/client';
import type { Me } from '../../lib/types';
import { useRealtime } from '../chrome';
import { leaving } from '../form-dialog';
import { useT } from '../i18n';
import { EmptyState } from '../ui';
import { Icon } from '../visual';
import { BotArea, useBotWorkspace } from './area';
import { BuilderButton, BuilderHost } from './builder';
import { NameDialog } from './name-dialog';

/** "Bots" (11-bot criteria 1, 2): the workspace's flows. */
export function BotList({ me }: { me: Me }) {
  const tr = useT();
  const workspace = useBotWorkspace(me);
  const workspaceId = workspace.id;
  const [list, setList] = useState<AgentList | null>(null);
  const [failed, setFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [builder, setBuilder] = useState(false);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    try {
      setList(await api<AgentList>(`/bot-agents?workspaceId=${workspaceId}`));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  useRealtime(
    (e) => {
      if (e.kind === 'number' && e.workspaceId === workspaceId) void load();
    },
    () => void load(),
  );

  async function create(name: string) {
    try {
      const { id } = await api<{ id: string }>('/bot-agents', {
        method: 'POST',
        body: { workspaceId, name },
      });
      window.location.href = `/bots/${id}`;
      return leaving();
    } catch (err) {
      return botErrorText(tr, err instanceof ApiError ? err.code : undefined);
    }
  }

  return (
    <BotArea
      me={me}
      page="flows"
      workspace={workspace}
      action={
        (list ? list.canManage : !failed) &&
        workspace.list.length > 0 && (
          <>
            <BuilderButton disabled={!list} open={builder} onOpen={() => setBuilder(true)} />
            <button
              className="primary"
              type="button"
              disabled={!list}
              onClick={() => setCreating(true)}
            >
              <Icon name="plus" /> {tr('bots.newFlow')}
            </button>
          </>
        )
      }
    >
      {creating && (
        <NameDialog
          title={tr('bots.newFlow')}
          placeholder={tr('bots.eGFirstContact')}
          onCreate={create}
          onClose={() => setCreating(false)}
        />
      )}
      <BuilderHost
        me={me}
        workspaceId={workspaceId}
        open={builder && !!list?.canManage}
        onOpenChange={setBuilder}
        onStored={load}
      >
        {failed ? (
          <p className="empty">{tr('bots.couldntLoadTheBots')}</p>
        ) : list === null ? (
          <SkeletonTable
            cols={[
              { label: tr('common.flow') },
              { label: tr('bots.state') },
              { label: tr('bots.whenItStepsIn') },
              { label: tr('flow.whereItIsInUse') },
            ]}
          />
        ) : list.items.length === 0 ? (
          <EmptyState icon="bot" title={tr('bots.noFlowsYet')} text={tr('bots.whatAFlowDoes')} />
        ) : (
          <table>
            <thead>
              <tr>
                <th>{tr('common.flow')}</th>
                <th>{tr('bots.state')}</th>
                <th>{tr('bots.whenItStepsIn')}</th>
                <th>{tr('flow.whereItIsInUse')}</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((a) => (
                <tr key={a.id}>
                  <td className="free-text" data-label={tr('common.flow')}>
                    <a href={`/bots/${a.id}`}>{a.name}</a>
                  </td>
                  <td data-label={tr('bots.state')}>
                    <span className={a.active ? 'badge' : 'badge neutral'}>
                      {a.active ? tr('common.active') : tr('common.inactive')}
                    </span>
                  </td>
                  <td data-label={tr('bots.whenItStepsIn')}>{entrySummary(tr, a.entry)}</td>
                  <td className="free-text" data-label={tr('flow.whereItIsInUse')}>
                    {[...a.numbers.map((n) => n.label), ...a.departments.map((q) => q.name)].join(
                      ', ',
                    ) || '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </BuilderHost>
    </BotArea>
  );
}

'use client';

import { type Chip, ChipsInput, Switch } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import type { AgentList } from '../../lib/bots';
import { ApiError, api } from '../../lib/client';
import type { Translate } from '../../lib/i18n';
import { joinNames } from '../../lib/join-names';
import {
  MAX_OPEN_DEFAULT,
  MAX_OPEN_LIMIT,
  peopleChips,
  QUEUE_NAME_MAX,
  type Queue,
  queueBotHint,
  queueErrorText,
} from '../../lib/queues';
import { useT } from '../i18n';
import { ErrorLine, Hint, Modal, MoreMenu } from '../ui';
import { AddButton, Rows } from './parts';

const errorOf = (tr: Translate, err: unknown) =>
  queueErrorText(tr, err instanceof ApiError ? err.code : undefined);

/** Service › Queues (58-inbox-queues criterion 1, 82-settings-page criterion 14). */
export function QueuesAdmin({ workspaceId }: { workspaceId: string }) {
  const tr = useT();
  const [list, setList] = useState<Queue[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<Queue | 'new' | null>(null);

  const load = useCallback(async () => {
    try {
      setList(await api<Queue[]>(`/queues?workspaceId=${workspaceId}`));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [workspaceId]);
  useEffect(() => {
    void load();
  }, [load]);
  const saved = async () => {
    setEditing(null);
    await load();
  };

  return (
    <>
      <AddButton label={tr('queues.newQueue')} onClick={() => setEditing('new')} />
      <Rows
        label={tr('queues.workspaceQueues')}
        head={[tr('common.queue'), tr('queues.distribution')]}
        empty={tr('queues.noQueuesYet')}
        failed={failed && tr('queues.couldntLoadTheQueues')}
        onRetry={() => void load()}
        items={
          list &&
          list.map((q) => ({
            id: q.id,
            name: q.name,
            sub: (
              <>
                {q.members.map((m) => m.name).join(', ') || tr('queues.noPeople')}
                {q.bot && ` · ${tr('settings.botNamed', { bot: q.bot.name })}`}
                {q.bot && !q.bot.active && (
                  <>
                    {' '}
                    <span className="badge neutral">{tr('common.inactive')}</span>
                  </>
                )}
              </>
            ),
            state: q.autoAssign ? tr('queues.automatic') : tr('queues.manual'),
            open: { label: tr('queues.editQ', { q: q.name }), onOpen: () => setEditing(q) },
          }))
        }
      />
      {editing && (
        <QueueDialog
          queue={editing === 'new' ? null : editing}
          workspaceId={workspaceId}
          onClose={() => setEditing(null)}
          onSaved={saved}
        />
      )}
    </>
  );
}

function QueueDialog({
  queue,
  workspaceId,
  onClose,
  onSaved,
}: {
  queue: Queue | null;
  workspaceId: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const tr = useT();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [auto, setAuto] = useState(queue?.autoAssign ?? false);
  const [people, setPeople] = useState<Chip[] | null>(null);
  const [members, setMembers] = useState<Chip[]>([]);
  // the queue's own bot shows, and stays picked, before the others arrive
  const [bots, setBots] = useState<{ id: string; name: string; active: boolean }[]>(
    queue?.bot ? [queue.bot] : [],
  );
  const [botId, setBotId] = useState(queue?.bot?.id ?? '');
  const title = queue ? tr('queues.editQueue', { queue: queue.name }) : tr('queues.newQueue');

  // biome-ignore lint/correctness/useExhaustiveDependencies: the members of the queue it opened with
  useEffect(() => {
    let gone = false;
    api<{ id: string; name: string }[]>(`/queues/assignees?workspaceId=${workspaceId}`).then(
      (r) => {
        if (gone) return;
        const all = peopleChips(r);
        setPeople(all);
        setMembers(all.filter((p) => queue?.members.some((m) => m.id === p.id)));
      },
      (err) => {
        if (!gone) setError(errorOf(tr, err));
      },
    );
    api<AgentList>(`/bot-agents?workspaceId=${workspaceId}`).then(
      (r) => {
        if (!gone) setBots(r.items);
      },
      (err) => {
        if (!gone) setError(errorOf(tr, err));
      },
    );
    return () => {
      gone = true;
    };
  }, [workspaceId, tr]);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !people) return;
    const f = new FormData(e.currentTarget);
    const body = {
      name: String(f.get('name') ?? ''),
      autoAssign: auto,
      maxOpen: auto ? Number(f.get('maxOpen')) : (queue?.maxOpen ?? MAX_OPEN_DEFAULT),
      memberIds: members.flatMap((m) => (m.id ? [m.id] : [])),
      // only a choice made here: somebody else may have changed it meanwhile
      ...(botId === (queue?.bot?.id ?? '') ? {} : { botAgentId: botId || null }),
    };
    setBusy(true);
    setError(null);
    try {
      if (queue) await api(`/queues/${queue.id}`, { method: 'PATCH', body });
      else await api('/queues', { method: 'POST', body: { workspaceId, ...body } });
    } catch (err) {
      setError(errorOf(tr, err));
      setBusy(false);
      return;
    }
    await onSaved();
  }
  async function remove(id: string) {
    setError(null);
    try {
      await api(`/queues/${id}`, { method: 'DELETE' });
    } catch (err) {
      setError(errorOf(tr, err));
      return;
    }
    await onSaved();
  }

  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      actions={
        queue && (
          <MoreMenu
            name={queue.name}
            items={[
              {
                id: 'delete',
                label: tr('common.delete'),
                danger: true,
                question: queue.flows?.length
                  ? tr('queues.deleteTheQueueUsedByFlows', {
                      q: queue.name,
                      flows: joinNames(tr, queue.flows),
                    })
                  : tr('queues.deleteTheQueueQItsConversations', { q: queue.name }),
                onSelect: () => remove(queue.id),
              },
            ]}
          />
        )
      }
      footer={
        <>
          <button className="primary" type="submit" form="queue" disabled={busy || !people}>
            {tr('common.save')}
          </button>
          <button type="button" onClick={onClose}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      <form id="queue" className="stack" onSubmit={save} aria-label={title}>
        <label>
          {tr('common.name')}
          <input
            name="name"
            required
            maxLength={QUEUE_NAME_MAX}
            defaultValue={queue?.name ?? ''}
            placeholder={tr('common.eGSales')}
            autoComplete="off"
          />
        </label>
        <div className="chips-field">
          <span className="field-label">{tr('common.people')}</span>
          <ChipsInput
            label={tr('common.people')}
            placeholder={tr('queues.addPerson')}
            restricted
            suggestions={people ?? []}
            items={members}
            onChange={setMembers}
            disabled={!people}
          />
        </div>
        <label>
          {tr('common.bot')}
          <select
            value={botId}
            onChange={(e) => setBotId(e.target.value)}
            aria-describedby="queue-bot-help"
          >
            <option value="">{tr('queues.noBot')}</option>
            {bots.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          <Hint id="queue-bot-help">
            {queueBotHint(
              tr,
              bots.find((b) => b.id === botId),
              queue?.numbers ?? [],
            )}
          </Hint>
        </label>
        <Switch
          label={tr('queues.distributeAutomatically')}
          description={tr('queues.eachNewConversationGoesToOne')}
          checked={auto}
          onChange={setAuto}
        />
        {auto && (
          <label>
            {tr('queues.limitOfOpenConversationsPerPerson')}
            <input
              name="maxOpen"
              type="number"
              inputMode="numeric"
              required
              min={1}
              max={MAX_OPEN_LIMIT}
              defaultValue={queue?.maxOpen ?? MAX_OPEN_DEFAULT}
            />
          </label>
        )}
        {queue && (
          <p className="muted">
            {tr('settings.numbersOfTheQueue')}{' '}
            <a href="/numbers">
              {queue.numbers.map((n) => n.label).join(', ') || tr('queues.noNumbers')}
            </a>
            {queue.bot && (
              <>
                {' · '}
                <a href={`/bots/${queue.bot.id}`}>{tr('settings.openTheBot')}</a>
              </>
            )}
          </p>
        )}
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

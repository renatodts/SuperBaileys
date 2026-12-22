'use client';

import { type Chip, ChipsInput, Switch } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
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
import type { Me } from '../../lib/types';
import { useCompanyChoice } from '../company-choice';
import { useT } from '../i18n';
import { ConfirmButton, ErrorLine, Hint, Modal } from '../ui';
import { Icon } from '../visual';

const errorOf = (tr: Translate, err: unknown) =>
  queueErrorText(tr, err instanceof ApiError ? err.code : undefined);

/** "Filas" (58-inbox-queues criterion 1): company admins and masters. */
export function QueuesAdmin({ companies, userId }: { companies: Me['companies']; userId: string }) {
  const tr = useT();
  const [companyId, setCompanyId] = useCompanyChoice(userId, companies);
  const [list, setList] = useState<Queue[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<Queue | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);

  // an answer for the company picked before never shows under this one
  const current = useRef(companyId);
  current.current = companyId;
  const load = useCallback(async () => {
    if (!companyId) return;
    setFailed(false);
    try {
      const r = await api<Queue[]>(`/queues?companyId=${companyId}`);
      if (current.current === companyId) setList(r);
    } catch {
      if (current.current === companyId) setFailed(true);
    }
  }, [companyId]);
  useEffect(() => {
    setList(null);
    void load();
  }, [load]);

  async function remove(id: string) {
    setError(null);
    try {
      await api(`/queues/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(errorOf(tr, err));
    }
  }

  return (
    <section aria-label={tr('queues.companyQueues')}>
      <p className="muted">
        {tr('queues.separateConversationsByDepartmentChooseThe')}{' '}
        <a href="/numbers">{tr('common.numbers')}</a>.
      </p>
      <div className="contact-filters">
        {companies.length > 1 && (
          <select
            aria-label={tr('common.company')}
            value={companyId}
            onChange={(e) => setCompanyId(e.target.value)}
          >
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
        <button className="primary" type="button" onClick={() => setEditing('new')}>
          <Icon name="plus" />

          {tr('queues.newQueue')}
        </button>
      </div>
      <ErrorLine error={error} />
      {failed ? (
        <div className="empty">
          <p>{tr('queues.couldntLoadTheQueues')}</p>
          <button type="button" onClick={() => void load()}>
            {tr('common.tryAgain')}
          </button>
        </div>
      ) : list === null ? (
        <p className="muted">{tr('queues.loadingQueues')}</p>
      ) : list.length === 0 ? (
        <p className="empty">{tr('queues.noQueuesYet')}</p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">{tr('common.queue')}</th>
                <th scope="col">{tr('queues.distribution')}</th>
                <th scope="col">{tr('common.people')}</th>
                <th scope="col">{tr('common.numbers')}</th>
                <th scope="col">{tr('common.bot')}</th>
                <th scope="col">
                  <span className="sr">{tr('common.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((q) => (
                <tr key={q.id}>
                  <td>{q.name}</td>
                  <td>{q.autoAssign ? tr('queues.automatic') : tr('queues.manual')}</td>
                  <td>{q.members.map((m) => m.name).join(', ') || tr('queues.noPeople')}</td>
                  <td>{q.numbers.map((n) => n.label).join(', ') || tr('queues.noNumbers')}</td>
                  <td>
                    {q.bot ? (
                      <>
                        <a href={`/bots/${q.bot.id}`}>{q.bot.name}</a>{' '}
                        {!q.bot.active && (
                          <span className="badge neutral">{tr('common.inactive')}</span>
                        )}
                      </>
                    ) : (
                      tr('queues.noBot')
                    )}
                  </td>
                  <td>
                    <span className="row-actions">
                      <button
                        type="button"
                        aria-label={tr('queues.editQ', { q: q.name })}
                        onClick={() => setEditing(q)}
                      >
                        {tr('common.edit')}
                      </button>
                      <ConfirmButton
                        label={tr('common.delete')}
                        question={
                          q.flows?.length
                            ? tr('queues.deleteTheQueueUsedByFlows', {
                                q: q.name,
                                flows: joinNames(tr, q.flows),
                              })
                            : tr('queues.deleteTheQueueQItsConversations', { q: q.name })
                        }
                        onConfirm={() => remove(q.id)}
                      />
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <QueueDialog
          queue={editing === 'new' ? null : editing}
          companyId={companyId}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      )}
    </section>
  );
}

function QueueDialog({
  queue,
  companyId,
  onClose,
  onSaved,
}: {
  queue: Queue | null;
  companyId: string;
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
    api<{ id: string; name: string }[]>(`/queues/assignees?companyId=${companyId}`).then(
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
    api<AgentList>(`/bot-agents?companyId=${companyId}`).then(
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
  }, [companyId, tr]);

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
      else await api('/queues', { method: 'POST', body: { companyId, ...body } });
    } catch (err) {
      setError(errorOf(tr, err));
      setBusy(false);
      return;
    }
    await onSaved();
  }

  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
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
        <div>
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
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

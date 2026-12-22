'use client';

import { type Chip, ChipsInput, Switch } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import {
  MAX_OPEN_DEFAULT,
  MAX_OPEN_LIMIT,
  peopleChips,
  QUEUE_NAME_MAX,
  type Queue,
  queueErrorText,
} from '../../lib/queues';
import type { Me } from '../../lib/types';
import { useCompanyChoice } from '../company-choice';
import { ConfirmButton, ErrorLine, Modal } from '../ui';
import { Icon } from '../visual';

const errorOf = (err: unknown) => queueErrorText(err instanceof ApiError ? err.code : undefined);

/** "Filas" (58-inbox-queues criterion 1): company admins and masters. */
export function QueuesAdmin({ companies, userId }: { companies: Me['companies']; userId: string }) {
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
      setError(errorOf(err));
    }
  }

  return (
    <section aria-label="Filas da empresa">
      <p className="muted">
        Separe as conversas por setor. Escolha a fila de cada número em{' '}
        <a href="/numbers">Números</a>.
      </p>
      <div className="contact-filters">
        {companies.length > 1 && (
          <select
            aria-label="Empresa"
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
          Nova fila
        </button>
      </div>
      <ErrorLine error={error} />
      {failed ? (
        <div className="empty">
          <p>Não foi possível carregar as filas.</p>
          <button type="button" onClick={() => void load()}>
            Tentar de novo
          </button>
        </div>
      ) : list === null ? (
        <p className="muted">Carregando filas…</p>
      ) : list.length === 0 ? (
        <p className="empty">Nenhuma fila ainda.</p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Fila</th>
                <th scope="col">Distribuição</th>
                <th scope="col">Pessoas</th>
                <th scope="col">Números</th>
                <th scope="col">
                  <span className="sr">Ações</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((q) => (
                <tr key={q.id}>
                  <td>{q.name}</td>
                  <td>{q.autoAssign ? 'Automática' : 'Manual'}</td>
                  <td>{q.members.map((m) => m.name).join(', ') || 'Sem pessoas'}</td>
                  <td>{q.numbers.map((n) => n.label).join(', ') || 'Sem números'}</td>
                  <td>
                    <span className="row-actions">
                      <button
                        type="button"
                        aria-label={`Editar ${q.name}`}
                        onClick={() => setEditing(q)}
                      >
                        Editar
                      </button>
                      <ConfirmButton
                        label="Excluir"
                        question={`Excluir a fila ${q.name}? As conversas dela ficam sem fila.`}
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
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [auto, setAuto] = useState(queue?.autoAssign ?? false);
  const [people, setPeople] = useState<Chip[] | null>(null);
  const [members, setMembers] = useState<Chip[]>([]);
  const title = queue ? `Editar ${queue.name}` : 'Nova fila';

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
        if (!gone) setError(errorOf(err));
      },
    );
    return () => {
      gone = true;
    };
  }, [companyId]);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !people) return;
    const f = new FormData(e.currentTarget);
    const body = {
      name: String(f.get('name') ?? ''),
      autoAssign: auto,
      maxOpen: auto ? Number(f.get('maxOpen')) : (queue?.maxOpen ?? MAX_OPEN_DEFAULT),
      memberIds: members.flatMap((m) => (m.id ? [m.id] : [])),
    };
    setBusy(true);
    setError(null);
    try {
      if (queue) await api(`/queues/${queue.id}`, { method: 'PATCH', body });
      else await api('/queues', { method: 'POST', body: { companyId, ...body } });
    } catch (err) {
      setError(errorOf(err));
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
            Salvar
          </button>
          <button type="button" onClick={onClose}>
            Cancelar
          </button>
        </>
      }
    >
      <form id="queue" className="stack" onSubmit={save} aria-label={title}>
        <label>
          Nome
          <input
            name="name"
            required
            maxLength={QUEUE_NAME_MAX}
            defaultValue={queue?.name ?? ''}
            placeholder="Ex.: Vendas"
            autoComplete="off"
          />
        </label>
        <div>
          <span className="field-label">Pessoas</span>
          <ChipsInput
            label="Pessoas"
            placeholder="Adicionar pessoa"
            restricted
            suggestions={people ?? []}
            items={members}
            onChange={setMembers}
            disabled={!people}
          />
        </div>
        <Switch
          label="Distribuir automaticamente"
          description="Cada conversa nova vai para uma das pessoas da fila que estão com o painel em uso, em rodízio."
          checked={auto}
          onChange={setAuto}
        />
        {auto && (
          <label>
            Limite de conversas abertas por pessoa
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

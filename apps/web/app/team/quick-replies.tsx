'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import {
  QUICK_TEXT_MAX,
  type QuickReply,
  quickReplyErrorText,
  SHORTCUT_MAX,
} from '../../lib/quick-replies';
import type { Me } from '../../lib/types';
import { useCompanyChoice } from '../company-choice';
import { ConfirmButton, ErrorLine, Modal } from '../ui';
import { Icon } from '../visual';

const errorOf = (err: unknown) =>
  quickReplyErrorText(err instanceof ApiError ? err.code : undefined);

/** "Respostas rápidas" (57-inbox-replies criterion 5): company admins and masters. */
export function QuickRepliesAdmin({
  companies,
  userId,
}: {
  companies: Me['companies'];
  userId: string;
}) {
  const [companyId, setCompanyId] = useCompanyChoice(userId, companies);
  const [list, setList] = useState<QuickReply[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<QuickReply | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);

  // an answer for the company picked before never shows under this one
  const current = useRef(companyId);
  current.current = companyId;
  const load = useCallback(async () => {
    if (!companyId) return;
    setFailed(false);
    try {
      const r = await api<QuickReply[]>(`/quick-replies?companyId=${companyId}`);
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
      await api(`/quick-replies/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(errorOf(err));
    }
  }

  return (
    <section aria-label="Respostas rápidas da empresa">
      <p className="muted">
        Textos prontos para a equipe usar nas conversas, digitando / na caixa de mensagem.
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
          Nova resposta
        </button>
      </div>
      <ErrorLine error={error} />
      {failed ? (
        <div className="empty">
          <p>Não foi possível carregar as respostas rápidas.</p>
          <button type="button" onClick={() => void load()}>
            Tentar de novo
          </button>
        </div>
      ) : list === null ? (
        <p className="muted">Carregando respostas rápidas…</p>
      ) : list.length === 0 ? (
        <p className="empty">Nenhuma resposta rápida ainda.</p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Atalho</th>
                <th scope="col">Texto</th>
                <th scope="col">
                  <span className="sr">Ações</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id}>
                  <td>/{r.shortcut}</td>
                  <td className="quick-cell">{r.text}</td>
                  <td>
                    <span className="row-actions">
                      <button
                        type="button"
                        aria-label={`Editar /${r.shortcut}`}
                        onClick={() => setEditing(r)}
                      >
                        Editar
                      </button>
                      <ConfirmButton
                        label="Excluir"
                        question={`Excluir a resposta /${r.shortcut}?`}
                        onConfirm={() => remove(r.id)}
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
        <ReplyDialog
          reply={editing === 'new' ? null : editing}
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

function ReplyDialog({
  reply,
  companyId,
  onClose,
  onSaved,
}: {
  reply: QuickReply | null;
  companyId: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const title = reply ? `Editar /${reply.shortcut}` : 'Nova resposta rápida';

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const f = new FormData(e.currentTarget);
    const body = { shortcut: String(f.get('shortcut') ?? ''), text: String(f.get('text') ?? '') };
    setBusy(true);
    setError(null);
    try {
      if (reply) await api(`/quick-replies/${reply.id}`, { method: 'PATCH', body });
      else await api('/quick-replies', { method: 'POST', body: { companyId, ...body } });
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
          <button className="primary" type="submit" form="quick-reply" disabled={busy}>
            Salvar
          </button>
          <button type="button" onClick={onClose}>
            Cancelar
          </button>
        </>
      }
    >
      <form id="quick-reply" className="stack" onSubmit={save} aria-label={title}>
        <label>
          Atalho
          <input
            name="shortcut"
            required
            maxLength={SHORTCUT_MAX + 1}
            defaultValue={reply?.shortcut ?? ''}
            placeholder="Ex.: horario"
            autoCapitalize="none"
            autoComplete="off"
          />
        </label>
        <label>
          Texto
          <textarea
            name="text"
            required
            rows={6}
            maxLength={QUICK_TEXT_MAX}
            defaultValue={reply?.text ?? ''}
            placeholder="Ex.: Olá, {{nome}}! Atendemos de segunda a sexta, das 8h às 18h."
          />
        </label>
        <p className="muted">
          Use {'{{nome}}'} para o nome do cliente e {'{{atendente}}'} para o de quem atende.
        </p>
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

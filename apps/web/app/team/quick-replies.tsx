'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import type { Translate } from '../../lib/i18n';
import {
  QUICK_TEXT_MAX,
  type QuickReply,
  quickReplyErrorText,
  SHORTCUT_MAX,
} from '../../lib/quick-replies';
import type { Me } from '../../lib/types';
import { useCompanyChoice } from '../company-choice';
import { useT } from '../i18n';
import { ConfirmButton, ErrorLine, Modal } from '../ui';
import { Icon } from '../visual';

const errorOf = (tr: Translate, err: unknown) =>
  quickReplyErrorText(tr, err instanceof ApiError ? err.code : undefined);

/** "Respostas rápidas" (57-inbox-replies criterion 5): company admins and masters. */
export function QuickRepliesAdmin({
  companies,
  userId,
}: {
  companies: Me['companies'];
  userId: string;
}) {
  const tr = useT();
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
      setError(errorOf(tr, err));
    }
  }

  return (
    <section aria-label={tr('queues.companyQuickReplies')}>
      <p className="muted">{tr('queues.readyMadeTextsForTheTeam')}</p>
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

          {tr('queues.newReply')}
        </button>
      </div>
      <ErrorLine error={error} />
      {failed ? (
        <div className="empty">
          <p>{tr('queues.couldntLoadTheQuickReplies')}</p>
          <button type="button" onClick={() => void load()}>
            {tr('common.tryAgain')}
          </button>
        </div>
      ) : list === null ? (
        <p className="muted">{tr('queues.loadingQuickReplies')}</p>
      ) : list.length === 0 ? (
        <p className="empty">{tr('queues.noQuickRepliesYet')}</p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">{tr('queues.shortcut')}</th>
                <th scope="col">{tr('common.text')}</th>
                <th scope="col">
                  <span className="sr">{tr('common.actions')}</span>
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
                        aria-label={tr('queues.editShortcut', { shortcut: r.shortcut })}
                        onClick={() => setEditing(r)}
                      >
                        {tr('common.edit')}
                      </button>
                      <ConfirmButton
                        label={tr('common.delete')}
                        question={tr('queues.deleteTheReplyShortcut', { shortcut: r.shortcut })}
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
  const tr = useT();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const title = reply
    ? tr('queues.editShortcut', { shortcut: reply.shortcut })
    : tr('queues.newQuickReply');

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
          <button className="primary" type="submit" form="quick-reply" disabled={busy}>
            {tr('common.save')}
          </button>
          <button type="button" onClick={onClose}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      <form id="quick-reply" className="stack" onSubmit={save} aria-label={title}>
        <label>
          {tr('queues.shortcut')}
          <input
            name="shortcut"
            required
            maxLength={SHORTCUT_MAX + 1}
            defaultValue={reply?.shortcut ?? ''}
            placeholder={tr('queues.eGHours')}
            autoCapitalize="none"
            autoComplete="off"
          />
        </label>
        <label>
          {tr('common.text')}
          <textarea
            name="text"
            required
            rows={6}
            maxLength={QUICK_TEXT_MAX}
            defaultValue={reply?.text ?? ''}
            placeholder={tr('queues.eGHelloNomeWeAre')}
          />
        </label>
        <p className="muted">{tr('queues.useNomeForTheCustomersName')}</p>
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

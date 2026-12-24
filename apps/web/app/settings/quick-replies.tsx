'use client';

import { useToast } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import type { Translate } from '../../lib/i18n';
import {
  QUICK_TEXT_MAX,
  type QuickReply,
  quickReplyErrorText,
  replyVariables,
  SHORTCUT_MAX,
} from '../../lib/quick-replies';
import { useT } from '../i18n';
import { ErrorLine, Modal, MoreMenu } from '../ui';
import { VariableField, VariableText } from '../variable-field';
import { AddButton, Rows } from './parts';

const errorOf = (tr: Translate, err: unknown) =>
  quickReplyErrorText(tr, err instanceof ApiError ? err.code : undefined);

/** Service › Quick replies (57-inbox-replies criterion 5, 82-settings-page criterion 14). */
export function QuickRepliesAdmin({ workspaceId }: { workspaceId: string }) {
  const tr = useT();
  const [list, setList] = useState<QuickReply[] | null>(null);
  const [failed, setFailed] = useState(false);
  const variables = replyVariables(tr);
  const [editing, setEditing] = useState<QuickReply | 'new' | null>(null);

  const load = useCallback(async () => {
    try {
      setList(await api<QuickReply[]>(`/quick-replies?workspaceId=${workspaceId}`));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [workspaceId]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <AddButton label={tr('departments.newReply')} onClick={() => setEditing('new')} />
      <Rows
        label={tr('departments.workspaceQuickReplies')}
        head={[tr('settings.reply')]}
        empty={tr('departments.noQuickRepliesYet')}
        failed={failed && tr('departments.couldntLoadTheQuickReplies')}
        onRetry={() => void load()}
        items={
          list &&
          list.map((r) => ({
            id: r.id,
            name: `/${r.shortcut}`,
            sub: (
              <span className="two-lines">
                <VariableText text={r.text} known={variables.known} />
              </span>
            ),
            open: {
              label: tr('departments.editShortcut', { shortcut: r.shortcut }),
              onOpen: () => setEditing(r),
            },
          }))
        }
      />
      {editing && (
        <ReplyDialog
          reply={editing === 'new' ? null : editing}
          workspaceId={workspaceId}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      )}
    </>
  );
}

function ReplyDialog({
  reply,
  workspaceId,
  onClose,
  onSaved,
}: {
  reply: QuickReply | null;
  workspaceId: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const tr = useT();
  const [error, setError] = useState<string | null>(null);
  const say = useToast('success');
  const [text, setText] = useState(reply?.text ?? '');
  const [busy, setBusy] = useState(false);
  const title = reply
    ? tr('departments.editShortcut', { shortcut: reply.shortcut })
    : tr('departments.newQuickReply');

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const f = new FormData(e.currentTarget);
    const body = { shortcut: String(f.get('shortcut') ?? ''), text };
    setBusy(true);
    setError(null);
    try {
      if (reply) await api(`/quick-replies/${reply.id}`, { method: 'PATCH', body });
      else await api('/quick-replies', { method: 'POST', body: { workspaceId, ...body } });
      say(tr('common.saved'));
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
      await api(`/quick-replies/${id}`, { method: 'DELETE' });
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
        reply && (
          <MoreMenu
            name={reply.shortcut}
            items={[
              {
                id: 'delete',
                label: tr('common.delete'),
                danger: true,
                question: tr('departments.deleteTheReplyShortcut', { shortcut: reply.shortcut }),
                onSelect: () => remove(reply.id),
              },
            ]}
          />
        )
      }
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
          {tr('departments.shortcut')}
          <input
            name="shortcut"
            required
            maxLength={SHORTCUT_MAX + 1}
            defaultValue={reply?.shortcut ?? ''}
            placeholder={tr('departments.eGHours')}
            autoCapitalize="none"
            autoComplete="off"
          />
        </label>
        <VariableField
          label={tr('common.text')}
          required
          rows={6}
          maxLength={QUICK_TEXT_MAX}
          value={text}
          onChange={setText}
          variables={replyVariables(tr)}
          placeholder={tr('departments.eGHelloNomeWeAre')}
          hint={tr('departments.typeBracesForAVariable')}
        />
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

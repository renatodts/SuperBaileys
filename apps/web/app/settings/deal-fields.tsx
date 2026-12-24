'use client';

import { useToast } from '@superbaileys/ui';
import { useState } from 'react';
import { api } from '../../lib/client';
import { fieldTypes, hasOptions } from '../../lib/crm';
import {
  draftOf,
  FieldEditForm,
  fieldBody,
  fieldWords,
  isDirty,
  NewFieldDialog,
  useFields,
  type WorkspaceField,
} from '../contacts/fields';
import { errorOf } from '../contacts/tags';
import { DiscardDialog } from '../discard';
import { useT } from '../i18n';
import { ErrorLine, Modal, MoreMenu } from '../ui';
import { AddButton, Rows } from './parts';

/** Sales › Fields: the workspace's own deal fields (63-sales-pipelines 12-14, 92-sales-tabs criterion 12). */
export function DealFields({ workspaceId }: { workspaceId: string }) {
  const tr = useT();
  const words = fieldWords(tr).deal;
  const { fields, failed, reload } = useFields(workspaceId, 'deal');
  const setError = useToast('error');
  const say = useToast('success');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const field = fields?.find((f) => f.id === editing);
  const typeOf = (f: WorkspaceField) => fieldTypes(tr).find((t) => t.value === f.type)?.label;

  async function move(id: string, after: string | null) {
    setError(null);
    try {
      await api(`${words.path}/${id}`, { method: 'PATCH', body: { after } });
      void reload();
      say(tr('common.saved'));
      return true;
    } catch (err) {
      setError(errorOf(tr, err));
      return false;
    }
  }

  return (
    <>
      <AddButton label={tr('contacts.newField')} onClick={() => setCreating(true)} />
      <Rows
        label={words.list}
        head={[tr('contacts.field')]}
        empty={tr('contacts.noFieldsYet')}
        failed={failed && tr('common.somethingWentWrongTryAgain')}
        onRetry={() => void reload()}
        order={{ labelOf: (id) => fields?.find((f) => f.id === id)?.label ?? '', onMove: move }}
        items={
          fields &&
          fields.map((f) => ({
            id: f.id,
            name: f.label,
            sub: [typeOf(f), hasOptions(f.type) && f.options.join(', ')]
              .filter(Boolean)
              .join(' · '),
            open: {
              label: tr('contacts.editF', { f: f.label }),
              onOpen: () => setEditing(f.id),
            },
          }))
        }
      />
      {creating && (
        <NewFieldDialog
          workspaceId={workspaceId}
          owner="deal"
          onClose={() => setCreating(false)}
          onCreated={reload}
        />
      )}
      {field && (
        <FieldDialog
          key={field.id}
          field={field}
          onClose={() => setEditing(null)}
          onSaved={reload}
        />
      )}
    </>
  );
}

function FieldDialog({
  field,
  onClose,
  onSaved,
}: {
  field: WorkspaceField;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const tr = useT();
  const words = fieldWords(tr).deal;
  const [draft, setDraft] = useState(() => draftOf(field));
  const [error, setError] = useState<string | null>(null);
  const say = useToast('success');
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const leave = () => (isDirty(field, draft) ? setAsking(true) : onClose());

  async function run(fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onSaved();
      say(tr('common.saved'));
    } catch (err) {
      setError(errorOf(tr, err));
      setBusy(false);
      return;
    }
    onClose();
  }

  const title = tr('contacts.editEditingfield', { editingField: field.label });
  return (
    <Modal
      label={title}
      title={title}
      onClose={leave}
      actions={
        <MoreMenu
          name={field.label}
          items={[
            {
              id: 'delete',
              label: tr('common.delete'),
              danger: true,
              question: tr('contacts.deleteTheFieldFItsValue', {
                f: field.label,
                uses: field.uses,
                one: field.uses === 1 ? words.one : words.many,
              }),
              onSelect: () => run(() => api(`${words.path}/${field.id}`, { method: 'DELETE' })),
            },
          ]}
        />
      }
      footer={
        <>
          <button className="primary" type="submit" form="field-edit-form" disabled={busy}>
            {tr('common.save')}
          </button>
          <button type="button" onClick={leave}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      <FieldEditForm
        field={field}
        owner="deal"
        draft={draft}
        onDraft={setDraft}
        onSubmit={(e) => {
          e.preventDefault();
          void run(() =>
            api(`${words.path}/${field.id}`, {
              method: 'PATCH',
              body: fieldBody(field, 'deal', draft),
            }),
          );
        }}
      />
      <ErrorLine error={error} />
      {asking && (
        <DiscardDialog
          text={tr('dealPage.discard')}
          onDiscard={onClose}
          onKeep={() => setAsking(false)}
        />
      )}
    </Modal>
  );
}

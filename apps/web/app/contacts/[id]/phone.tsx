'use client';

import { useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { type ContactDetail, phoneLabel } from '../../../lib/crm';
import { useT } from '../../i18n';
import { Tip } from '../../keys';
import { ErrorLine } from '../../ui';
import { Icon } from '../../visual';
import { MergeDialog } from '../merge';
import { errorOf } from '../tags';

/** The contact's phone and its correction (60-contact-merge criteria 17-20). */
export function PhoneLine({
  contact,
  onChange,
}: {
  contact: ContactDetail;
  onChange: (c: ContactDetail) => void;
}) {
  const tr = useT();
  const [editing, setEditing] = useState(false);
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [holder, setHolder] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);
  const [busy, setBusy] = useState(false);

  function open(on: boolean) {
    setEditing(on);
    setPhone(contact.phone ? phoneLabel(tr, contact.phone) : '');
    setError(null);
    setHolder(null);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setHolder(null);
    try {
      onChange(
        await api<ContactDetail>(`/contacts/${contact.id}`, { method: 'PATCH', body: { phone } }),
      );
      setEditing(false);
    } catch (err) {
      setError(errorOf(tr, err));
      if (err instanceof ApiError && err.code === 'contact_exists') {
        setHolder(String(err.body.contactId ?? ''));
      }
    } finally {
      setBusy(false);
    }
  }

  if (!editing) {
    return (
      <>
        {phoneLabel(tr, contact.phone)}{' '}
        {contact.phone ? (
          <Tip label={tr('contacts.editPhone')}>
            <button
              type="button"
              className="edit-mark"
              aria-label={tr('contacts.editPhone')}
              onClick={() => open(true)}
            >
              <Icon name="edit" size={16} />
            </button>
          </Tip>
        ) : (
          <button type="button" onClick={() => open(true)}>
            {tr('contacts.addPhone')}
          </button>
        )}
      </>
    );
  }
  return (
    <>
      <form className="inline" onSubmit={save} aria-label={tr('contacts.editPhone')}>
        <label>
          {tr('contacts.phone')}
          <input
            type="tel"
            value={phone}
            maxLength={40}
            placeholder="(11) 98765-4321"
            onChange={(e) => setPhone(e.target.value)}
            // biome-ignore lint/a11y/noAutofocus: the user just asked to edit the phone
            autoFocus
          />
        </label>
        <button className="primary" type="submit" disabled={busy}>
          {tr('common.save')}
        </button>
        <button type="button" onClick={() => open(false)}>
          {tr('common.cancel')}
        </button>
      </form>
      {contact.phoneOfWhatsApp && (
        <p className="muted">{tr('contacts.thisNumberComesFromWhatsappYou')}</p>
      )}
      <ErrorLine error={error} />
      {holder && (
        <p className="row-actions">
          <a href={`/contacts/${holder}`}>{tr('contacts.openContact')}</a>
          {contact.canManage && (
            <button type="button" onClick={() => setMerging(true)}>
              {tr('contacts.mergeTheTwo')}
            </button>
          )}
        </p>
      )}
      {merging && holder && (
        <MergeDialog
          contactId={contact.id}
          otherId={holder}
          workspaceId={contact.workspace.id}
          onClose={() => setMerging(false)}
          onMerged={(kept) => {
            window.location.href = `/contacts/${kept}`;
          }}
        />
      )}
    </>
  );
}

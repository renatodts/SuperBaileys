'use client';

import { useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { type ContactDetail, phoneLabel } from '../../../lib/crm';
import { ErrorLine } from '../../ui';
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
  const [editing, setEditing] = useState(false);
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [holder, setHolder] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);
  const [busy, setBusy] = useState(false);

  function open(on: boolean) {
    setEditing(on);
    setPhone(contact.phone ? phoneLabel(contact.phone) : '');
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
      setError(errorOf(err));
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
        {phoneLabel(contact.phone)}{' '}
        <button type="button" className="link" onClick={() => open(true)}>
          {contact.phone ? 'Editar telefone' : 'Adicionar telefone'}
        </button>
      </>
    );
  }
  return (
    <>
      <form className="inline" onSubmit={save} aria-label="Editar telefone">
        <label>
          Telefone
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
          Salvar
        </button>
        <button type="button" onClick={() => open(false)}>
          Cancelar
        </button>
      </form>
      {contact.phoneOfWhatsApp && (
        <p className="muted">Este número vem do WhatsApp: você só pode pôr ou tirar o 9.</p>
      )}
      <ErrorLine error={error} />
      {holder && (
        <p className="row-actions">
          <a href={`/contacts/${holder}`}>Abrir contato</a>
          {contact.canManage && (
            <button type="button" onClick={() => setMerging(true)}>
              Mesclar os dois
            </button>
          )}
        </p>
      )}
      {merging && holder && (
        <MergeDialog
          contactId={contact.id}
          otherId={holder}
          companyId={contact.company.id}
          onClose={() => setMerging(false)}
          onMerged={(kept) => {
            window.location.href = `/contacts/${kept}`;
          }}
        />
      )}
    </>
  );
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import {
  type ContactDetail,
  contactName,
  crmErrorText,
  phoneLabel,
  statusLabel,
} from '../../../lib/crm';
import { timeLabel } from '../../../lib/format';
import type { Me } from '../../../lib/types';
import { TopBar, useRealtime } from '../../chrome';
import { ErrorLine } from '../../ui';
import { Avatar, Icon } from '../../visual';
import { FieldsEditor } from '../fields';
import { TagEditor } from '../tags';

/** The contact page (08-crm criteria 8-12, 28, 31). */
export function ContactView({ me, id }: { me: Me; id: string }) {
  const [contact, setContact] = useState<ContactDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setContact(await api<ContactDetail>(`/contacts/${id}`));
      setFailed(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setMissing(true);
      else setFailed(true);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  useRealtime(
    (e) => {
      if (e.kind === 'contact' && (!e.contactId || e.contactId === id)) void load();
      if (e.kind === 'conversation' || e.kind === 'message') void load();
    },
    () => void load(),
  );

  return (
    <div className="app">
      <TopBar me={me} current="contacts" />
      <main className="page contact-page">
        <p>
          <a href="/contacts" className="back-link">
            <Icon name="back" size={16} /> Contatos
          </a>
        </p>
        {missing && <p className="empty">Contato não encontrado.</p>}
        {failed && (
          <p className="error" role="alert">
            Não foi possível carregar o contato.{' '}
            <button type="button" onClick={() => void load()}>
              Tentar de novo
            </button>
          </p>
        )}
        {!contact && !missing && !failed && (
          <p className="muted" aria-busy="true">
            Carregando contato…
          </p>
        )}
        {contact && (
          <ContactBody contact={contact} onChange={setContact} reload={() => void load()} />
        )}
      </main>
    </div>
  );
}

function ContactBody({
  contact,
  onChange,
  reload,
}: {
  contact: ContactDetail;
  onChange: (c: ContactDetail) => void;
  reload: () => void;
}) {
  return (
    <>
      <NameHeader contact={contact} onChange={onChange} />
      <section aria-label="Etiquetas">
        <h2>Etiquetas</h2>
        <TagEditor
          contactId={contact.id}
          companyId={contact.company.id}
          tags={contact.tags}
          onChanged={reload}
        />
      </section>
      <section aria-label="Campos">
        <h2>Campos</h2>
        <FieldsEditor
          contactId={contact.id}
          definitions={contact.definitions}
          values={contact.fields}
          onSaved={reload}
        />
      </section>
      <section aria-label="Histórico">
        <h2>Conversas</h2>
        {contact.conversations.length === 0 ? (
          <p className="empty">Nenhuma conversa ainda.</p>
        ) : (
          <ul className="history-list">
            {contact.conversations.map((cv) => (
              <li key={cv.id}>
                <strong>{cv.number.label}</strong> · {statusLabel(cv)}
                <span className="muted"> · {timeLabel(cv.lastMessageAt)}</span>
                {cv.preview && <div className="muted preview">{cv.preview}</div>}
                <a href={`/?c=${cv.id}`}>Abrir na caixa de entrada</a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function NameHeader({
  contact,
  onChange,
}: {
  contact: ContactDetail;
  onChange: (c: ContactDetail) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(contact.name ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onChange(
        await api<ContactDetail>(`/contacts/${contact.id}`, { method: 'PATCH', body: { name } }),
      );
      setEditing(false);
    } catch (err) {
      setError(crmErrorText(err instanceof ApiError ? err.code : undefined));
    } finally {
      setBusy(false);
    }
  }

  return (
    <header className="contact-head">
      <Avatar name={contactName(contact.name)} />
      <div>
        {editing ? (
          <form className="inline" onSubmit={save} aria-label="Editar nome">
            <label>
              Nome
              <input
                value={name}
                maxLength={120}
                onChange={(e) => setName(e.target.value)}
                // biome-ignore lint/a11y/noAutofocus: the user just asked to edit the name
                autoFocus
              />
            </label>
            <button className="primary" type="submit" disabled={busy}>
              Salvar
            </button>
            <button
              type="button"
              onClick={() => {
                setEditing(false);
                setName(contact.name ?? '');
              }}
            >
              Cancelar
            </button>
          </form>
        ) : (
          <h1>
            {contactName(contact.name)}{' '}
            <button
              type="button"
              className="link"
              onClick={() => {
                setName(contact.name ?? '');
                setEditing(true);
              }}
            >
              Editar nome
            </button>
          </h1>
        )}
        <ErrorLine error={error} />
        <p className="muted">
          {phoneLabel(contact.phone)} · {contact.company.name} ·{' '}
          {contact.onWhatsApp ? 'No WhatsApp' : 'Ainda não conversou pelo WhatsApp'}
        </p>
      </div>
    </header>
  );
}

'use client';

import { Card } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { type ContactDetail, contactName, crmErrorText } from '../../../lib/crm';
import type { Me } from '../../../lib/types';
import { AiAutofillSwitch, BotSwitch } from '../../bots/switch';
import { TopBar, useRealtime } from '../../chrome';
import { ContactDeals } from '../../sales/deals';
import { ConfirmButton, ErrorLine } from '../../ui';
import { Icon } from '../../visual';
import { ContactAvatar } from '../avatar';
import { FieldsEditor } from '../fields';
import { MergeButton } from '../merge';
import { photoSrc, usePhotoCheck } from '../photo';
import { TagEditor } from '../tags';
import { Activity, ConversationHistory } from './history';
import { PhoneLine } from './phone';
import { StartConversation } from './start';

/** The contact page (08-crm criteria 8-12, 28, 31). */
export function ContactView({ me, id }: { me: Me; id: string }) {
  const [contact, setContact] = useState<ContactDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [failed, setFailed] = useState(false);
  // bumped on every reload, so the history and activity refetch with the contact
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => {
    try {
      setContact(await api<ContactDetail>(`/contacts/${id}`));
      setVersion((v) => v + 1);
      setFailed(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        // merged into another contact (60-contact-merge criterion 11)
        const to = err.body.movedTo;
        if (typeof to === 'string') window.location.replace(`/contacts/${to}`);
        else setMissing(true);
      } else setFailed(true);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  useRealtime(
    (e) => {
      if (e.kind === 'contact' && (!e.contactId || e.contactId === id)) void load();
      if (e.kind === 'conversation' || e.kind === 'message') void load();
      // 09-sales criterion 34: a deal of this contact turns "Excluir" off (review finding 1)
      if (e.kind === 'deal' && e.contactId === id) void load();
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
          <ContactBody
            contact={contact}
            userId={me.user.id}
            onChange={setContact}
            reload={() => void load()}
            version={version}
          />
        )}
      </main>
    </div>
  );
}

function ContactBody({
  contact,
  userId,
  onChange,
  reload,
  version,
}: {
  contact: ContactDetail;
  userId: string;
  onChange: (c: ContactDetail) => void;
  reload: () => void;
  version: number;
}) {
  return (
    <>
      <NameHeader contact={contact} onChange={onChange} />
      <div className="contact-grid">
        <FieldsEditor
          id={contact.id}
          definitions={contact.definitions}
          values={contact.fields}
          onSaved={reload}
          card
        />
        <div className="contact-side">
          <Card title="Atendimento">
            <BotSwitch contactId={contact.id} disabled={contact.botDisabled} onChanged={reload} />
            <AiAutofillSwitch
              contactId={contact.id}
              off={contact.aiAutofillOff}
              companyOn={contact.companyAiAutofill}
              onChanged={reload}
            />
          </Card>
          <Card title="Etiquetas">
            <TagEditor
              contactId={contact.id}
              companyId={contact.company.id}
              tags={contact.tags}
              onChanged={reload}
            />
          </Card>
          <ContactDeals
            userId={userId}
            contact={{
              id: contact.id,
              name: contact.name,
              phone: contact.phone,
              companyId: contact.company.id,
            }}
            onCreated={reload}
            card
          />
        </div>
      </div>
      <Card title="Conversas" label="Histórico">
        <ConversationHistory conversations={contact.conversations} version={version} />
      </Card>
      <Card title="Atividade">
        <Activity contactId={contact.id} version={version} />
      </Card>
      {contact.canDelete && <DeleteContact contact={contact} />}
    </>
  );
}

/** "Excluir contato" (criteria 50, 51): only offered for a contact that never wrote. */
function DeleteContact({ contact }: { contact: ContactDetail }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <section aria-label="Excluir contato" className="danger-zone">
      <ConfirmButton
        label="Excluir contato"
        question={`Excluir o contato ${contactName(contact.name)}? Esta ação não pode ser desfeita.`}
        confirmLabel="Excluir"
        onConfirm={async () => {
          setError(null);
          try {
            await api(`/contacts/${contact.id}`, { method: 'DELETE' });
            window.location.href = '/contacts';
          } catch (err) {
            setError(
              err instanceof ApiError ? crmErrorText(err.code, err.body) : crmErrorText(undefined),
            );
          }
        }}
      />
      <ErrorLine error={error} />
    </section>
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
  usePhotoCheck(contact.id);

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
      <ContactAvatar name={contactName(contact.name)} photo={photoSrc(contact)} />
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
        <div className="muted">
          <PhoneLine contact={contact} onChange={onChange} />
        </div>
        <p className="muted">
          {contact.company.name} ·{' '}
          {contact.onWhatsApp ? 'No WhatsApp' : 'Ainda não conversou pelo WhatsApp'}
        </p>
        <StartConversation contact={contact} />
        {contact.canManage && <MergeButton contactId={contact.id} companyId={contact.company.id} />}
      </div>
    </header>
  );
}

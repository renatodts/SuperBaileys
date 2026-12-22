'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client';
import { type ContactDetail, contactName, phoneLabel } from '../../lib/crm';
import { ConversationBot } from '../bots/conversation-bot';
import { AiAutofillSwitch, BotSwitch } from '../bots/switch';
import { useRealtime } from '../chrome';
import { useT } from '../i18n';
import { dialogOpen } from '../keys';
import { ContactDeals } from '../sales/deals';
import { Icon } from '../visual';
import { FieldsEditor } from './fields';
import { TagEditor } from './tags';

/**
 * The contact beside a conversation (08-crm S6, criteria 47-49): tags and fields without leaving
 * the inbox; a full-width drawer on narrow screens. Text only, never HTML (criterion 49a).
 */
export function ContactPanel({
  contactId,
  userId,
  conversationId,
  conversationBot,
  onClose,
}: {
  contactId: string;
  /** The person at the panel. */
  userId: string;
  conversationId?: string;
  /** The bot options of the chat's conversation (12-bot-resolve S2); absent on the contact page. */
  conversationBot?: Omit<Parameters<typeof ConversationBot>[0], 'conversationId'>;
  onClose: () => void;
}) {
  const tr = useT();
  const [contact, setContact] = useState<ContactDetail | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setContact(await api<ContactDetail>(`/contacts/${contactId}`));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [contactId]);

  useEffect(() => {
    setContact(null);
    void load();
  }, [load]);

  // Criterion 48: a change elsewhere refetches; an open field edit keeps its draft (FieldsEditor).
  useRealtime(
    (e) => {
      if (e.kind === 'contact' && (!e.contactId || e.contactId === contactId)) void load();
    },
    () => void load(),
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // a dialog opened from here (a new deal) closes itself, and may ask first (84-new-deal-form 13)
      if (e.key === 'Escape' && !dialogOpen()) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <aside className="contact-panel" aria-label={tr('common.contact')}>
      <header>
        <h2>{tr('common.contact')}</h2>
        <button type="button" className="icon-button" onClick={onClose}>
          <Icon name="close" size={18} />
          <span className="sr">{tr('common.close')}</span>
        </button>
      </header>
      {failed && (
        <p className="error" role="alert">
          {tr('contacts.couldntLoadTheContact')}{' '}
          <button type="button" onClick={() => void load()}>
            {tr('common.tryAgain')}
          </button>
        </p>
      )}
      {!contact && !failed && (
        <p className="muted" aria-busy="true">
          {tr('common.loading')}
        </p>
      )}
      {contact && (
        <>
          <div className="panel-who">
            <strong>{contactName(tr, contact.name)}</strong>
            <span className="muted">{phoneLabel(tr, contact.phone)}</span>
            <span className="muted">{contact.company.name}</span>
          </div>
          <BotSwitch
            contactId={contact.id}
            disabled={contact.botDisabled}
            onChanged={() => {
              void load();
              conversationBot?.onChanged();
            }}
          />
          <AiAutofillSwitch
            contactId={contact.id}
            off={contact.aiAutofillOff}
            companyOn={contact.companyAiAutofill}
            onChanged={() => void load()}
          />
          {conversationId && conversationBot && (
            <ConversationBot conversationId={conversationId} {...conversationBot} />
          )}
          <section aria-label={tr('contacts.contactsTags')}>
            <h3>{tr('contacts.tags')}</h3>
            <TagEditor
              contactId={contact.id}
              companyId={contact.company.id}
              tags={contact.tags}
              onChanged={() => void load()}
            />
          </section>
          <section aria-label={tr('contacts.contactsFields')}>
            <h3>{tr('contacts.fields')}</h3>
            <FieldsEditor
              id={contact.id}
              definitions={contact.definitions}
              values={contact.fields}
              onSaved={() => void load()}
            />
          </section>
          <section aria-label={tr('contacts.contactsDeals')}>
            <h3>{tr('common.deals')}</h3>
            <ContactDeals
              userId={userId}
              contact={{
                id: contact.id,
                name: contact.name,
                customerName: contact.customerName,
                phone: contact.phone,
                companyId: contact.company.id,
              }}
              {...(conversationId ? { conversationId } : {})}
            />
          </section>
          <a className="button" href={`/contacts/${contact.id}`}>
            {tr('contacts.seeContact')}
          </a>
        </>
      )}
    </aside>
  );
}

'use client';

import { Bone, Skeleton } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client';
import { type ContactDetail, contactName, phoneLabel } from '../../lib/crm';
import { ConversationBot } from '../bots/conversation-bot';
import { AiAutofillSwitch, BotSwitch } from '../bots/switch';
import { useRealtime } from '../chrome';
import { useT } from '../i18n';
import { FieldBones, SwitchBones } from '../skeletons';
import { FieldsEditor } from './fields';
import { TagEditor } from './tags';

/**
 * The Contact tab beside a conversation (08-crm S6, criteria 47-49): tags and fields without leaving
 * the inbox. Text only, never HTML (criterion 49a).
 */
export function ContactTab({
  contactId,
  conversationId,
  conversationBot,
  namesWorkspace,
}: {
  contactId: string;
  namesWorkspace: boolean;
  conversationId?: string;
  /** The bot options of the chat's conversation (12-bot-resolve S2). */
  conversationBot?: Omit<Parameters<typeof ConversationBot>[0], 'conversationId'>;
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

  return (
    <>
      {failed && (
        <p className="error" role="alert">
          {tr('contacts.couldntLoadTheContact')}{' '}
          <button type="button" onClick={() => void load()}>
            {tr('common.tryAgain')}
          </button>
        </p>
      )}
      {!contact && !failed && (
        <Skeleton>
          <div className="panel-bones">
            <div className="panel-who">
              <strong>
                <Bone w={150} />
              </strong>
              <Bone w={110} />
            </div>
            <SwitchBones n={2} />
            <Bone w={60} />
            <Bone kind="field" w="100%" />
            <FieldBones n={3} />
          </div>
        </Skeleton>
      )}
      {contact && (
        <>
          <div className="panel-who">
            <strong>{contactName(tr, contact.name)}</strong>
            <span className="muted">{phoneLabel(tr, contact.phone)}</span>
            {namesWorkspace && <span className="muted">{contact.workspace.name}</span>}
          </div>
          <section className="switch-lines" aria-label={tr('contacts.service')}>
            <h3>{tr('contacts.service')}</h3>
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
              workspaceOn={contact.workspaceAiAutofill}
              onChanged={() => void load()}
            />
            {conversationId && conversationBot && (
              <ConversationBot conversationId={conversationId} {...conversationBot} />
            )}
          </section>
          <section aria-label={tr('contacts.contactsTags')}>
            <h3>{tr('contacts.tags')}</h3>
            <TagEditor
              contactId={contact.id}
              workspaceId={contact.workspace.id}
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
          <a className="button" href={`/contacts/${contact.id}`} target="_blank" rel="noopener">
            {tr('contacts.seeContact')}
          </a>
        </>
      )}
    </>
  );
}

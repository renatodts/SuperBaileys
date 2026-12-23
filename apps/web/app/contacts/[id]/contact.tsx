'use client';

import { Bone, Bones, Card, Skeleton } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { type ContactDetail, contactName, crmErrorText } from '../../../lib/crm';
import { severalCompanies } from '../../../lib/mode';
import { storeName } from '../../../lib/orders';
import type { Me } from '../../../lib/types';
import { AiAutofillSwitch, AiOffSwitch, BotSwitch } from '../../bots/switch';
import { TopBar, useRealtime } from '../../chrome';
import { useT } from '../../i18n';
import { ContactDeals } from '../../sales/deals';
import { OrderList, useOrders } from '../../sales/orders';
import { CardBones, DealBones, FactBones } from '../../skeletons';
import { ConfirmButton, EmptyState, ErrorLine } from '../../ui';
import { Icon } from '../../visual';
import { ContactAvatar } from '../avatar';
import { FieldsEditor } from '../fields';
import { MergeButton } from '../merge';
import { photoSrc, usePhotoCheck } from '../photo';
import { TagEditor } from '../tags';
import { CopyContact } from './copy';
import { EraseContact } from './erase';
import { Activity, ConversationHistory } from './history';
import { PhoneLine } from './phone';
import { StartConversation } from './start';

/** The contact page (08-crm criteria 8-12, 28, 31). */
export function ContactView({ me, id }: { me: Me; id: string }) {
  const tr = useT();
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
      // 09-sales criterion 34: a deal of this contact turns "Delete" off (review finding 1)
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
            <Icon name="back" size={16} /> {tr('contacts.contacts')}
          </a>
        </p>
        {missing && <EmptyState icon="contacts" title={tr('contacts.contactNotFound')} />}
        {failed && (
          <p className="error" role="alert">
            {tr('contacts.couldntLoadTheContact')}{' '}
            <button type="button" onClick={() => void load()}>
              {tr('common.tryAgain')}
            </button>
          </p>
        )}
        {!contact && !missing && !failed && <ContactSkeleton />}
        {contact && (
          <ContactBody
            contact={contact}
            userId={me.user.id}
            namesCompany={severalCompanies(me)}
            onChange={setContact}
            reload={() => void load()}
            version={version}
          />
        )}
      </main>
    </div>
  );
}

function ContactSkeleton() {
  return (
    <Skeleton>
      <header className="contact-head">
        <span className="avatar">
          <Bone kind="circle" w="100%" h={36} />
        </span>
        <div>
          <h1>
            <Bone w={220} />
          </h1>
          <div className="muted">
            <Bone w={130} />
          </div>
          <p className="muted">
            <Bone w={160} />
          </p>
        </div>
        <div className="contact-head-actions">
          <Bone kind="button" w={150} />
        </div>
      </header>
      <div className="contact-grid">
        <div className="contact-main">
          <CardBones action={110}>
            <FactBones n={6} />
          </CardBones>
          <CardBones action={120}>
            <ul className="deal-list">
              <DealBones n={2} />
            </ul>
          </CardBones>
        </div>
        <div className="contact-side">
          <CardBones>
            <Bones n={3}>{() => <Bone kind="block" w="100%" h={28} />}</Bones>
          </CardBones>
          <CardBones>
            <Bone kind="field" w="100%" />
          </CardBones>
        </div>
      </div>
      <CardBones>
        <Bone kind="block" w="100%" h={240} />
      </CardBones>
    </Skeleton>
  );
}

function ContactBody({
  contact,
  userId,
  namesCompany,
  onChange,
  reload,
  version,
}: {
  contact: ContactDetail;
  userId: string;
  namesCompany: boolean;
  onChange: (c: ContactDetail) => void;
  reload: () => void;
  version: number;
}) {
  const tr = useT();
  const orders = useOrders({ contactId: contact.id });
  return (
    <>
      <NameHeader contact={contact} namesCompany={namesCompany} onChange={onChange} />
      <div className="contact-grid">
        <div className="contact-main">
          <FieldsEditor
            id={contact.id}
            definitions={contact.definitions}
            values={contact.fields}
            onSaved={reload}
            card
          />
          <ContactDeals
            userId={userId}
            contact={{
              id: contact.id,
              name: contact.name,
              customerName: contact.customerName,
              phone: contact.phone,
              companyId: contact.company.id,
            }}
            onCreated={reload}
          />
        </div>
        <div className="contact-side">
          <Card title={tr('contacts.service')}>
            <BotSwitch contactId={contact.id} disabled={contact.botDisabled} onChanged={reload} />
            <AiAutofillSwitch
              contactId={contact.id}
              off={contact.aiAutofillOff}
              companyOn={contact.companyAiAutofill}
              onChanged={reload}
            />
            <AiOffSwitch contactId={contact.id} off={contact.aiOff} onChanged={reload} />
          </Card>
          <Card title={tr('contacts.tags')}>
            <TagEditor
              contactId={contact.id}
              companyId={contact.company.id}
              tags={contact.tags}
              onChanged={reload}
            />
          </Card>
        </div>
      </div>
      {(orders.failed || (orders.page && orders.page.total > 0)) && (
        <Card title={storeName(tr, orders.page)}>
          <OrderList orders={orders} companyId={contact.company.id} empty={tr('orders.noOrders')} />
        </Card>
      )}
      <Card title={tr('common.conversations')} label={tr('contacts.history')}>
        <ConversationHistory conversations={contact.conversations} version={version} />
      </Card>
      <Card title={tr('contacts.activity')}>
        <Activity contactId={contact.id} version={version} />
      </Card>
      {contact.canManage && (
        <section aria-label={tr('privacy.personData')} className="danger-zone row-actions">
          <CopyContact contactId={contact.id} />
          {contact.canErase ? (
            <EraseContact contactId={contact.id} />
          ) : (
            contact.canDelete && <DeleteContact contact={contact} />
          )}
        </section>
      )}
    </>
  );
}

/** "Delete contact" (criteria 50, 51): only offered for a contact that never wrote. */
function DeleteContact({ contact }: { contact: ContactDetail }) {
  const tr = useT();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <ConfirmButton
        label={tr('contacts.deleteContact')}
        question={tr('contacts.deleteTheContactContactnameThisCant', {
          contactName: contactName(tr, contact.name),
        })}
        confirmLabel={tr('common.delete')}
        onConfirm={async () => {
          setError(null);
          try {
            await api(`/contacts/${contact.id}`, { method: 'DELETE' });
            window.location.href = '/contacts';
          } catch (err) {
            setError(
              err instanceof ApiError
                ? crmErrorText(tr, err.code, err.body)
                : crmErrorText(tr, undefined),
            );
          }
        }}
      />
      <ErrorLine error={error} />
    </>
  );
}

function NameHeader({
  contact,
  namesCompany,
  onChange,
}: {
  contact: ContactDetail;
  namesCompany: boolean;
  onChange: (c: ContactDetail) => void;
}) {
  const tr = useT();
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
      setError(crmErrorText(tr, err instanceof ApiError ? err.code : undefined));
    } finally {
      setBusy(false);
    }
  }

  return (
    <header className="contact-head">
      <ContactAvatar name={contactName(tr, contact.name)} photo={photoSrc(contact)} />
      <div>
        {editing ? (
          <form className="inline" onSubmit={save} aria-label={tr('contacts.editName')}>
            <label>
              {tr('common.name')}
              <input
                value={name}
                maxLength={120}
                onChange={(e) => setName(e.target.value)}
                // biome-ignore lint/a11y/noAutofocus: the user just asked to edit the name
                autoFocus
              />
            </label>
            <button className="primary" type="submit" disabled={busy}>
              {tr('common.save')}
            </button>
            <button
              type="button"
              onClick={() => {
                setEditing(false);
                setName(contact.name ?? '');
              }}
            >
              {tr('common.cancel')}
            </button>
          </form>
        ) : (
          <h1>
            {contactName(tr, contact.name)}{' '}
            <button
              type="button"
              className="link"
              onClick={() => {
                setName(contact.name ?? '');
                setEditing(true);
              }}
            >
              {tr('contacts.editName')}
            </button>
          </h1>
        )}
        <ErrorLine error={error} />
        <div className="muted">
          <PhoneLine contact={contact} onChange={onChange} />
        </div>
        <p className="muted">
          {namesCompany && `${contact.company.name} · `}
          {contact.onWhatsApp ? tr('contacts.onWhatsapp') : tr('contacts.hasntTalkedOnWhatsappYet')}
        </p>
        {contact.source === 'store' && (
          <p>
            <span className="chip">{tr('orders.cameFromStore')}</span>
          </p>
        )}
      </div>
      <div className="contact-head-actions">
        <StartConversation contact={contact} />
        {contact.canManage && <MergeButton contactId={contact.id} companyId={contact.company.id} />}
      </div>
    </header>
  );
}

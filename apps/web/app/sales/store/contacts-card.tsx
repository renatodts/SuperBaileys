'use client';

import { Card } from '@superbaileys/ui';
import { useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { contactName } from '../../../lib/crm';
import { type StoreView, storeErrorText } from '../../../lib/store';
import {
  contactLines,
  readingText,
  refusedContactsText,
  type StoreContacts,
} from '../../../lib/store-contacts';
import { useT } from '../../i18n';
import { ErrorLine } from '../../ui';
import { StoreAddress } from './address';

/** Who the store knows, and how it reads what changed (72-store-contacts criteria 12, 19). */
export function ContactsCard({
  store,
  contacts,
  reload,
}: {
  store: StoreView;
  contacts: StoreContacts | null;
  reload: () => Promise<void>;
}) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lines = contacts ? contactLines(tr, store, contacts) : [];
  const refused = contacts ? refusedContactsText(tr, contacts) : '';
  const reading = readingText(tr, store, contacts?.readAt ?? null);
  const stuck = contacts && (contacts.hold || contacts.givenUp > 0);

  async function retry() {
    setBusy(true);
    setError(null);
    try {
      await api(`/stores/${store.id}/retry`, { method: 'POST', body: {} });
    } catch (err) {
      setError(
        err instanceof ApiError
          ? storeErrorText(tr, err.code, err.body)
          : storeErrorText(tr, undefined),
      );
    }
    await reload();
    setBusy(false);
  }

  return (
    <Card title={tr('storeContacts.title')}>
      <div role="status">
        {lines.map((l) => (
          <p key={l.key} className={l.tone && `sale-${l.tone}`}>
            {l.text}
          </p>
        ))}
        {refused && <p className="sale-alert">{refused}</p>}
      </div>
      {contacts && contacts.refusedContacts.length > 0 && (
        <ul>
          {contacts.refusedContacts.map((c) => (
            <li key={c.id}>
              <a href={`/contacts/${c.id}`}>{contactName(tr, c.name)}</a>
            </li>
          ))}
        </ul>
      )}
      {stuck && store.active && store.sales.sending && (
        <div className="row-actions">
          <button type="button" disabled={busy} onClick={() => void retry()}>
            {tr('sale.tryAgain')}
          </button>
        </div>
      )}
      <ErrorLine error={error} />
      <p className={reading.ok ? 'sale-muted' : 'sale-alert'}>{reading.text}</p>
      <StoreAddress
        id="changes-address-help"
        path={`/api/stores/${store.id}/changes`}
        label={tr('storeContacts.address')}
        hint={tr('storeContacts.addressHint')}
      />
    </Card>
  );
}

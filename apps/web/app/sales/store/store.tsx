'use client';

import { Card, Switch } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import type { PickableCompany } from '../../../lib/company-choice';
import type { OrdersStatus } from '../../../lib/orders';
import type { StoreQueue } from '../../../lib/sale';
import {
  checkText,
  STORE_SECRETS,
  type StoreSecret,
  type StoreTest,
  type StoreView,
  secretHint,
  secretLabels,
  storeErrorText,
} from '../../../lib/store';
import type { StoreContacts } from '../../../lib/store-contacts';
import type { CheckStatus } from '../../../lib/store-events';
import { useRealtime } from '../../chrome';
import { useCompanyChoice } from '../../company-choice';
import { useT } from '../../i18n';
import { ErrorLine, Hint } from '../../ui';
import { ContactsCard } from './contacts-card';
import { EventsCard } from './events-card';
import { MessagesCard } from './messages-card';
import { OrdersCard } from './orders-card';
import { SalesCard } from './sales-card';

interface Company extends PickableCompany {
  name: string;
}

/** The store page (69-store-products S2): the data of the connection, its test, on and off. */
export function StoreSettings({
  companies,
  userId,
  wanted,
}: {
  companies: Company[];
  userId: string;
  wanted: string | undefined;
}) {
  const tr = useT();
  const [companyId, setCompanyId] = useCompanyChoice(userId, companies, wanted);
  const [store, setStore] = useState<StoreView | null | undefined>(undefined);
  const [queue, setQueue] = useState<StoreQueue | null>(null);
  const [orders, setOrders] = useState<OrdersStatus | null>(null);
  const [contacts, setContacts] = useState<StoreContacts | null>(null);
  const [check, setCheck] = useState<CheckStatus | null>(null);
  const [test, setTest] = useState(false);
  const [failed, setFailed] = useState(false);
  const shown = useRef(companyId);
  shown.current = companyId;

  const latest = useRef(0);
  const load = useCallback(async () => {
    if (!companyId) return;
    const ticket = ++latest.current;
    try {
      const r = await api<{
        store: StoreView | null;
        mode: 'test' | 'production';
        queue: StoreQueue | null;
        contacts: StoreContacts | null;
        orders: OrdersStatus | null;
        check: CheckStatus | null;
      }>(`/stores?companyId=${companyId}`);
      if (ticket !== latest.current) return;
      setStore(r.store);
      setTest(r.mode === 'test');
      setQueue(r.queue);
      setOrders(r.orders);
      setCheck(r.check);
      setContacts(r.contacts);
      setFailed(false);
    } catch {
      if (ticket === latest.current) setFailed(true);
    }
  }, [companyId]);

  useEffect(() => {
    setStore(undefined);
    void load();
  }, [load]);

  // an order just arrived (71-store-orders criterion 22), or the store as a whole changed: contacts
  // were sent, or the sending waits (72-store-contacts criterion 12)
  useRealtime(
    (e) => {
      const news = e.kind === 'order' || (e.kind === 'deal' && !e.dealId);
      if (news && e.companyId === companyId) void load();
    },
    () => void load(),
  );

  return (
    <>
      {companies.length > 1 && (
        <label className="company-pick">
          {tr('common.company')}
          <select value={companyId} onChange={(e) => setCompanyId(e.target.value)}>
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {failed && store === undefined && (
        <p className="error" role="alert">
          {tr('store.couldntLoad')}{' '}
          <button type="button" onClick={() => void load()}>
            {tr('common.tryAgain')}
          </button>
        </p>
      )}
      {!failed && store === undefined && (
        <p className="muted" aria-busy="true">
          {tr('common.loading')}
        </p>
      )}
      {/* a later read that fails keeps what is being typed */}
      {store !== undefined && (
        <Connection
          key={companyId}
          companyId={companyId}
          store={store}
          test={test}
          queue={queue}
          orders={orders}
          contacts={contacts}
          check={check}
          onStore={(id, s) => {
            // an answer that arrives after the company was changed belongs to the other one
            if (shown.current === id) setStore(s);
          }}
          reload={load}
        />
      )}
    </>
  );
}

const NO_SECRETS: Record<StoreSecret, string> = {
  readKey: '',
  sendSecret: '',
  receiveSecret: '',
  feedKey: '',
};

function Connection({
  companyId,
  store,
  test: testInstall,
  queue,
  orders,
  contacts,
  check,
  onStore,
  reload,
}: {
  companyId: string;
  store: StoreView | null;
  test: boolean;
  queue: StoreQueue | null;
  orders: OrdersStatus | null;
  contacts: StoreContacts | null;
  check: CheckStatus | null;
  onStore: (companyId: string, s: StoreView) => void;
  reload: () => Promise<void>;
}) {
  const tr = useT();
  // null until typed: the page then shows, and never sends, the address there is now
  const [typed, setTyped] = useState<string | null>(null);
  const address = typed ?? store?.baseUrl ?? '';
  const [secrets, setSecrets] = useState(NO_SECRETS);
  const [busy, setBusy] = useState<'save' | 'test' | 'active' | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [stateError, setStateError] = useState<string | null>(null);
  const [tested, setTested] = useState<StoreTest | null>(null);
  const dirty =
    address.trim() !== (store?.baseUrl ?? '') || STORE_SECRETS.some((k) => secrets[k] !== '');

  const errorOf = (err: unknown) =>
    err instanceof ApiError
      ? storeErrorText(tr, err.code, err.body)
      : storeErrorText(tr, undefined);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy('save');
    setSaveError(null);
    setStateError(null);
    setSaved(false);
    try {
      const body = { ...(typed === null ? {} : { baseUrl: address }), secrets };
      const view = store
        ? await api<StoreView>(`/stores/${store.id}`, { method: 'PATCH', body })
        : await api<StoreView>('/stores', { method: 'POST', body: { companyId, ...body } });
      onStore(companyId, view);
      setTyped(null);
      setSecrets(NO_SECRETS);
      setTested(null);
      setSaved(true);
      // a new address or key may stop or free what waits to be sent
      await reload();
    } catch (err) {
      setSaveError(errorOf(err));
    } finally {
      setBusy(null);
    }
  }

  async function test(id: string) {
    setBusy('test');
    setStateError(null);
    try {
      const r = await api<StoreTest>(`/stores/${id}/test`, { method: 'POST', body: {} });
      setTested(r);
      onStore(companyId, r.view);
    } catch (err) {
      setStateError(errorOf(err));
    } finally {
      setBusy(null);
    }
  }

  async function turn(current: StoreView, active: boolean) {
    setBusy('active');
    setStateError(null);
    setTested(null);
    try {
      onStore(
        companyId,
        await api<StoreView>(`/stores/${current.id}/active`, { method: 'POST', body: { active } }),
      );
      // off also stops the sales, and drops those that never left
      await reload();
    } catch (err) {
      setStateError(errorOf(err));
      // the api kept the failed check, or somebody changed the connection
      if (err instanceof ApiError && err.status === 409) await reload();
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <Card title={tr('store.connectionData')}>
        <form className="store-form" onSubmit={save} aria-label={tr('store.connectionData')}>
          <label>
            {tr('store.address')}
            <input
              aria-describedby="store-address-help"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://"
              value={address}
              maxLength={400}
              required
              onChange={(e) => setTyped(e.target.value)}
            />
            <Hint id="store-address-help">{tr('store.addressHint')}</Hint>
          </label>
          {STORE_SECRETS.map((key) => (
            <label key={key}>
              {secretLabels(tr)[key]}
              <input
                type="password"
                autoComplete="new-password"
                aria-describedby={`store-${key}-help`}
                value={secrets[key]}
                maxLength={600}
                required={key === 'readKey' && !store}
                onChange={(e) => setSecrets((s) => ({ ...s, [key]: e.target.value }))}
              />
              <Hint id={`store-${key}-help`}>{secretHint(tr, key, store, address)}</Hint>
            </label>
          ))}
          <ErrorLine error={saveError} />
          <div className="row-actions">
            <button type="submit" className="primary" disabled={busy !== null || !dirty}>
              {busy === 'save' ? tr('common.saving') : tr('common.save')}
            </button>
            {saved && !dirty && (
              <span className="muted" role="status">
                {tr('common.saved')}
              </span>
            )}
          </div>
        </form>
      </Card>
      {store && (
        <Card
          title={tr('store.connection')}
          actions={
            <button
              type="button"
              disabled={busy !== null || dirty}
              onClick={() => void test(store.id)}
            >
              {busy === 'test' ? tr('store.testing') : tr('store.test')}
            </button>
          }
        >
          <p
            role="status"
            className={
              (tested ? !tested.ok : store.check?.code)
                ? 'store-check store-check-failed'
                : 'store-check'
            }
          >
            {dirty ? tr('store.saveBeforeTesting') : checkText(tr, store.check, tested)}
          </p>
          <Switch
            label={tr('store.storeOn')}
            description={tr('store.storeOnHint')}
            checked={store.active}
            busy={busy === 'active'}
            disabled={(busy !== null && busy !== 'active') || (dirty && !store.active)}
            onChange={(active) => void turn(store, active)}
          />
          <ErrorLine error={stateError} />
        </Card>
      )}
      {store && (
        <SalesCard
          companyId={companyId}
          store={store}
          queue={queue}
          onStore={(s) => onStore(companyId, s)}
          reload={reload}
        />
      )}
      {store && (
        <MessagesCard
          companyId={companyId}
          store={store}
          test={testInstall}
          onStore={(s) => onStore(companyId, s)}
        />
      )}
      {store && <ContactsCard store={store} contacts={contacts} reload={reload} />}
      {store && (
        <OrdersCard
          companyId={companyId}
          store={store}
          orders={orders}
          check={check}
          reload={reload}
        />
      )}
      {store && <EventsCard companyId={companyId} />}
    </>
  );
}

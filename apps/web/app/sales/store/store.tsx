'use client';

import { Card, Switch, useToast } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import type { Translate } from '../../../lib/i18n';
import type { OrdersStatus } from '../../../lib/orders';
import type { StoreQueue } from '../../../lib/sale';
import {
  checkText,
  STORE_SECRETS,
  type StoreSecret,
  type StoreTest,
  type StoreView,
  secretLabels,
  secretState,
  secretUses,
  storeErrorText,
} from '../../../lib/store';
import type { StoreContacts } from '../../../lib/store-contacts';
import type { CheckStatus } from '../../../lib/store-events';
import { numberChoices } from '../../../lib/store-messages';
import { type StorePart, storeParts } from '../../../lib/store-parts';
import { peopleLine, type StorePeople, waitingOf } from '../../../lib/store-people';
import { useNumbers, useRealtime } from '../../chrome';
import { DiscardDialog } from '../../discard';
import { useT } from '../../i18n';
import { Rows } from '../../settings/parts';
import { RowsSkeleton } from '../../skeletons';
import { ErrorLine, Hint, Modal } from '../../ui';
import { useStorePeople } from '../use-store-people';
import { ContactsCard } from './contacts-card';
import { WorkspaceEvents } from './events';
import { MessagesCard } from './messages-card';
import { OrdersCard } from './orders-card';
import { PeopleCard } from './people-card';
import { SalesCard } from './sales-card';

/** Sales › Store (69-store-products S2, 92-sales-tabs criterion 12): the connection, then what goes and comes. */
export function StoreSettings({ workspaceId }: { workspaceId: string }) {
  const tr = useT();
  const [store, setStore] = useState<StoreView | null | undefined>(undefined);
  const [queue, setQueue] = useState<StoreQueue | null>(null);
  const [orders, setOrders] = useState<OrdersStatus | null>(null);
  const [contacts, setContacts] = useState<StoreContacts | null>(null);
  const [check, setCheck] = useState<CheckStatus | null>(null);
  const [test, setTest] = useState(false);
  const [failed, setFailed] = useState(false);
  // the alert of Sales opens a part; the page then takes it out of the address
  const [opened, setOpened] = useState<StorePart | null>(() =>
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('part') === 'people'
      ? 'people'
      : null,
  );

  const latest = useRef(0);
  /** False when it could not be read. */
  const load = useCallback(async () => {
    const ticket = ++latest.current;
    try {
      const r = await api<{
        store: StoreView | null;
        mode: 'test' | 'production';
        queue: StoreQueue | null;
        contacts: StoreContacts | null;
        orders: OrdersStatus | null;
        check: CheckStatus | null;
      }>(`/stores?workspaceId=${workspaceId}`);
      if (ticket !== latest.current) return true;
      setStore(r.store);
      setTest(r.mode === 'test');
      setQueue(r.queue);
      setOrders(r.orders);
      setCheck(r.check);
      setContacts(r.contacts);
      setFailed(false);
      return true;
    } catch {
      if (ticket === latest.current) setFailed(true);
      return false;
    }
  }, [workspaceId]);

  useEffect(() => {
    setStore(undefined);
    void load();
  }, [load]);

  // an order just arrived (71-store-orders criterion 22), or the store as a whole changed: contacts
  // were sent, or the sending waits (72-store-contacts criterion 12)
  useRealtime(
    (e) => {
      const news = e.kind === 'order' || (e.kind === 'deal' && !e.dealId);
      if (news && e.workspaceId === workspaceId) void load();
    },
    () => void load(),
  );

  return (
    <>
      {failed && store === undefined && (
        <p className="error" role="alert">
          {tr('store.couldntLoad')}{' '}
          <button type="button" onClick={() => void load()}>
            {tr('common.tryAgain')}
          </button>
        </p>
      )}
      {!failed && store === undefined && <RowsSkeleton n={6} state={false} />}
      {store === null && (
        <Card title={tr('store.connectionData')}>
          <p className="sale-muted">{tr('store.intro')}</p>
          <ConnectionForm
            workspaceId={workspaceId}
            store={null}
            onSaved={(s) => {
              setStore(s);
              // what comes next is to test it and turn it on
              setOpened('connection');
              void load();
            }}
          />
        </Card>
      )}
      {store && (
        <StoreParts
          {...{ workspaceId, store, queue, orders, contacts, check, test, opened }}
          onOpen={setOpened}
          onStore={setStore}
          reload={load}
        />
      )}
    </>
  );
}

function StoreParts({
  workspaceId,
  store,
  test,
  queue,
  orders,
  contacts,
  check,
  opened,
  onOpen,
  onStore,
  reload,
}: {
  workspaceId: string;
  store: StoreView;
  /** Nothing is real in this install. */
  test: boolean;
  queue: StoreQueue | null;
  orders: OrdersStatus | null;
  contacts: StoreContacts | null;
  check: CheckStatus | null;
  opened: StorePart | null;
  onOpen: (p: StorePart | null) => void;
  onStore: (s: StoreView) => void;
  reload: () => Promise<boolean>;
}) {
  const tr = useT();
  const { numbers } = useNumbers();
  const team = useStorePeople(workspaceId, true);
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState(false);
  const number = numberChoices(tr, numbers, workspaceId, store.messages.defaultNumberId).find(
    (o) => o.value === (store.messages.defaultNumberId ?? ''),
  );
  const parts = storeParts(tr, {
    store,
    queue,
    orders,
    contacts,
    check,
    people: team.people,
    number: number?.label,
  });
  const title = parts.find((p) => p.id === opened)?.name ?? '';
  const close = () => {
    setAsking(false);
    setDirty(false);
    onOpen(null);
  };
  const of = { store, onStore, reload, onDirty: setDirty };
  return (
    <>
      <Rows
        label={tr('store.store')}
        head={[tr('store.store')]}
        empty=""
        items={parts.map((p) => ({
          id: p.id,
          name: p.name,
          sub: p.text && <span className={p.alert ? 'sale-alert' : undefined}>{p.text}</span>,
          open: {
            label: tr('store.openPart', { part: p.name }),
            onOpen: () => onOpen(p.id),
          },
        }))}
      />
      {opened && (
        <Modal
          label={title}
          title={title}
          size="wide"
          onClose={() => (dirty ? setAsking(true) : close())}
        >
          <div className="store-part">
            {opened === 'connection' && (
              <Connection
                workspaceId={workspaceId}
                people={team.people}
                onPeople={() => onOpen('people')}
                {...of}
              />
            )}
            {opened === 'people' && <PeopleCard store={store} {...team} />}
            {opened === 'sales' && (
              <SalesCard
                workspaceId={workspaceId}
                queue={queue}
                onConnection={() => onOpen('connection')}
                {...of}
              />
            )}
            {opened === 'messages' && (
              <MessagesCard workspaceId={workspaceId} numbers={numbers} test={test} {...of} />
            )}
            {opened === 'contacts' && (
              <ContactsCard store={store} contacts={contacts} reload={reload} />
            )}
            {opened === 'orders' && (
              <OrdersCard
                workspaceId={workspaceId}
                store={store}
                orders={orders}
                check={check}
                reload={reload}
              />
            )}
            {opened === 'events' && <WorkspaceEvents workspaceId={workspaceId} />}
          </div>
          {asking && (
            <DiscardDialog
              text={tr('dealPage.discard')}
              onDiscard={close}
              onKeep={() => setAsking(false)}
            />
          )}
        </Modal>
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

function errorOf(tr: Translate, err: unknown) {
  return err instanceof ApiError
    ? storeErrorText(tr, err.code, err.body)
    : storeErrorText(tr, undefined);
}

function ConnectionForm({
  workspaceId,
  store,
  onSaved,
  onDirty,
  onCancel,
}: {
  workspaceId: string;
  store: StoreView | null;
  onSaved: (s: StoreView) => void;
  onDirty?: (dirty: boolean) => void;
  onCancel?: () => void;
}) {
  const tr = useT();
  // null until typed: the page then shows, and never sends, the address there is now
  const [typed, setTyped] = useState<string | null>(null);
  const address = typed ?? store?.baseUrl ?? '';
  const [secrets, setSecrets] = useState(NO_SECRETS);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const say = useToast('success');
  const dirty =
    address.trim() !== (store?.baseUrl ?? '') || STORE_SECRETS.some((k) => secrets[k] !== '');
  useEffect(() => onDirty?.(dirty), [dirty, onDirty]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setSaveError(null);
    say(null);
    try {
      const body = { ...(typed === null ? {} : { baseUrl: address }), secrets };
      const view = store
        ? await api<StoreView>(`/stores/${store.id}`, { method: 'PATCH', body })
        : await api<StoreView>('/stores', { method: 'POST', body: { workspaceId, ...body } });
      setTyped(null);
      setSecrets(NO_SECRETS);
      say(tr('common.saved'));
      onSaved(view);
    } catch (err) {
      setSaveError(errorOf(tr, err));
    } finally {
      setBusy(false);
    }
  }

  return (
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
            placeholder={secretState(tr, key, store, address)}
            value={secrets[key]}
            maxLength={600}
            required={key === 'readKey' && !store}
            onChange={(e) => setSecrets((s) => ({ ...s, [key]: e.target.value }))}
          />
          <Hint id={`store-${key}-help`}>{tr(secretUses[key])}</Hint>
        </label>
      ))}
      <ErrorLine error={saveError} />
      <div className="row-actions">
        <button type="submit" className="primary" disabled={busy || !dirty}>
          {busy ? tr('common.saving') : tr('common.save')}
        </button>
        {onCancel && (
          <button type="button" disabled={busy} onClick={onCancel}>
            {tr('common.cancel')}
          </button>
        )}
      </div>
    </form>
  );
}

function Connection({
  workspaceId,
  store,
  people,
  onPeople,
  onStore,
  reload,
  onDirty,
}: {
  workspaceId: string;
  store: StoreView;
  people: StorePeople | undefined;
  onPeople: () => void;
  onStore: (s: StoreView) => void;
  reload: () => Promise<boolean>;
  onDirty: (dirty: boolean) => void;
}) {
  const tr = useT();
  const [busy, setBusy] = useState<'test' | 'active' | null>(null);
  const [editing, setEditing] = useState(false);
  const setStateError = useToast('error');
  const waiting = waitingOf(people).length;
  const [tested, setTested] = useState<StoreTest | null>(null);
  const stopEditing = () => {
    setEditing(false);
    onDirty(false);
  };

  async function test() {
    setBusy('test');
    setStateError(null);
    try {
      const r = await api<StoreTest>(`/stores/${store.id}/test`, { method: 'POST', body: {} });
      setTested(r);
      onStore(r.view);
    } catch (err) {
      setStateError(errorOf(tr, err));
    } finally {
      setBusy(null);
    }
  }

  async function turn(active: boolean) {
    setBusy('active');
    setStateError(null);
    setTested(null);
    try {
      onStore(
        await api<StoreView>(`/stores/${store.id}/active`, { method: 'POST', body: { active } }),
      );
      // off also stops the sales, and drops those that never left
      await reload();
    } catch (err) {
      // the api kept the failed check, or somebody changed the connection
      const read = err instanceof ApiError && err.status === 409 && (await reload());
      // a failed check is then said by its own line, above
      if (!read || !(err instanceof ApiError && err.code === 'store_check_failed'))
        setStateError(errorOf(tr, err));
    } finally {
      setBusy(null);
    }
  }

  if (editing) {
    return (
      <ConnectionForm
        workspaceId={workspaceId}
        store={store}
        onDirty={onDirty}
        onCancel={stopEditing}
        onSaved={(s) => {
          stopEditing();
          onStore(s);
          setTested(null);
          setStateError(null);
          // a new address or key may stop or free what waits to be sent
          void reload();
        }}
      />
    );
  }
  return (
    <>
      <p
        role="status"
        className={
          (tested ? !tested.ok : store.check?.code)
            ? 'store-check store-check-failed'
            : 'store-check'
        }
      >
        {checkText(tr, store.check, tested)}
      </p>
      <Switch
        label={tr('store.storeOn')}
        description={tr(store.sales.paused ? 'store.storeOnPausedHint' : 'store.storeOnHint')}
        checked={store.active}
        busy={busy === 'active'}
        disabled={busy !== null && busy !== 'active'}
        onChange={(active) => void turn(active)}
      />
      {store.active && people && waiting > 0 && (
        <div className="store-people-next">
          <span className="sale-alert">{peopleLine(tr, people).text}</span>
          <button type="button" onClick={onPeople}>
            {tr('storePeople.link')}
          </button>
        </div>
      )}
      <dl className="store-data">
        <div>
          <dt>{tr('store.address')}</dt>
          <dd>{store.baseUrl}</dd>
        </div>
        {STORE_SECRETS.map((key) => (
          <div key={key}>
            <dt>{secretLabels(tr)[key]}</dt>
            <dd className={store.secrets[key] ? undefined : 'sale-alert'}>
              {tr(store.secrets[key] ? 'store.isFilled' : 'store.isMissing')}
            </dd>
          </div>
        ))}
      </dl>
      <div className="row-actions">
        <button type="button" disabled={busy !== null} onClick={() => void test()}>
          {busy === 'test' ? tr('store.testing') : tr('store.test')}
        </button>
        <button type="button" disabled={busy !== null} onClick={() => setEditing(true)}>
          {tr('store.editData')}
        </button>
      </div>
    </>
  );
}

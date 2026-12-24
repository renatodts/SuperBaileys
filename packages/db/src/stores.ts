import { randomUUID } from 'node:crypto';
import { AiError, normalizeBaseUrl } from '@superbaileys/ai/rules';
import type { Currency } from '@superbaileys/bot-engine';
import type { StoreLimits } from '@superbaileys/store/contract';
import { and, asc, eq, isNull, lt, sql } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import { audit } from './accounts.js';
import type { AiActor } from './ai.js';
import type { Tx } from './client.js';
import { getCurrency, holdCurrency } from './currency.js';
import { InboxError } from './inbox.js';
import { normalizePhone } from './phone.js';
import {
  customFields,
  dealSales,
  storeContacts,
  storePanelUsers,
  stores,
  waNumbers,
  workspaces,
} from './schema.js';
import { CHECK_NOW, NEW_ADDRESS } from './store-check.js';
import { mayLeave, retellContacts } from './store-contacts.js';
import { CONTACTS, TRY_NOW, unsettled } from './store-outbox.js';
import { lockContacts } from './store-people.js';
import { isKept } from './wa.js';
import { type AuthCipher, AuthKeyUnreadableError } from './wa-crypto.js';

// The online store of a workspace (69-store-products S2, AD-088): its address and four secrets.
// A secret goes in and never comes out: no view, audit row or error carries one. Only
// `storeToRead`, called right before a read of the store, opens the store API key.

export const STORE_CIPHER_INFO = 'stores/v1';

/** The secrets of a connection, in the order of the screen. */
export const STORE_SECRETS = ['sendSecret', 'receiveSecret', 'readKey', 'feedKey'] as const;
export type StoreSecret = (typeof STORE_SECRETS)[number];

const COLUMNS: Record<StoreSecret, string> = {
  sendSecret: 'send_secret',
  receiveSecret: 'receive_secret',
  readKey: 'read_key',
  feedKey: 'feed_key',
};

export interface StoreInput {
  /** Left out on an edit: keep the stored one, so an old page never brings back an old address. */
  baseUrl?: string | undefined;
  /** Left out or blank: keep the stored one. */
  secrets?: { [K in StoreSecret]?: string | undefined } | undefined;
}

export interface StoreView {
  id: string;
  baseUrl: string;
  active: boolean;
  /** Which secrets are filled in, never what they are. */
  secrets: Record<StoreSecret, boolean>;
  /** Null until this address and key are tested; `code` null when the store answered well. */
  check: { at: string; code: string | null; name: string | null } | null;
  /** Won deals in the store, and who may do what (70-store-sale-link S1). */
  sales: StoreRules & {
    sending: boolean;
    /** An admin chose not to send; otherwise it goes whenever the store is on (AD-131). */
    paused: boolean;
    /** The store's own limit; null until a good read says it. */
    maxDiscountPercent: number | null;
  };
  messages: StoreMessageRules;
}

/** What the store's panel may ask (78-store-messages). */
export interface StoreMessageRules {
  /** Sends to a contact without a conversation. */
  defaultNumberId: string | null;
  /** With a test store, the only numbers that receive. */
  testNumbers: string[];
  /** The store is told what became of each message; only when it says that it takes that. */
  tellMessages: boolean;
}

export interface StoreRules {
  agentDiscountPercent: number;
  agentsMarkReceived: boolean;
  /** Key of the contact field sent as the e-mail; null sends none. */
  emailField: string | null;
}

/** What a read of the store needs; `readKey` null when it can no longer be opened. */
export interface StoreToRead {
  id: string;
  workspaceId: string;
  revision: number;
  baseUrl: string;
  readKey: string | null;
  /** The platform's at that moment, which the store has to sell in (AD-149). */
  currency: Currency;
}

/** The end of a read of the store, as a check records it. */
export type StoreCheck =
  { ok: true; name: string; limits?: StoreLimits | undefined } | { ok: false; code: string };

type Row = typeof stores.$inferSelect;
type Secrets = Partial<Record<StoreSecret, string>>;

const bad = (field: string) => new InboxError(400, 'invalid_store', { field });
const aadOf = (id: string, key: StoreSecret) => `stores:${id}:${COLUMNS[key]}`;

function requireAdminOf(a: AiActor, workspaceId: string): void {
  const role = a.roleIn(workspaceId);
  if (!role) throw new InboxError(404, 'not_found');
  if (role !== 'admin') throw new InboxError(403, 'forbidden');
}

// ------------------------------------------------------------------ values

/** Criterion 4: `https`, or `http` for a simulated store named by the operator. */
export function cleanStoreAddress(raw: string, simHosts: readonly string[]): string {
  try {
    return normalizeBaseUrl(raw, simHosts);
  } catch (err) {
    if (err instanceof AiError) throw bad('baseUrl');
    throw err;
  }
}

/** Criterion 3: the form of each secret; a signing secret in its canonical base64. */
export function cleanStoreSecret(key: StoreSecret, raw: string): string {
  const value = raw.trim();
  if (key === 'readKey' || key === 'feedKey') {
    if (!/^[\x21-\x7e]{16,500}$/.test(value)) throw bad(key);
    return value;
  }
  const body = /^whsec_([A-Za-z0-9+/]+)={0,2}$/.exec(value)?.[1];
  const bytes = Buffer.from(body ?? '', 'base64');
  const canonical = bytes.toString('base64');
  if (canonical.replace(/=+$/, '') !== body || bytes.length < 24 || bytes.length > 64) {
    throw bad(key);
  }
  return `whsec_${canonical}`;
}

function cleanSecrets(input: StoreInput): Secrets {
  const out: Secrets = {};
  for (const key of STORE_SECRETS) {
    const raw = input.secrets?.[key];
    if (raw?.trim()) out[key] = cleanStoreSecret(key, raw);
  }
  return out;
}

/** No two of the four may be the same: a leaked one would open another door (criterion 3). */
function refuseEqual(typed: Secrets, all: Secrets): void {
  for (const key of STORE_SECRETS) {
    const value = typed[key];
    if (value && STORE_SECRETS.some((k) => k !== key && all[k] === value)) {
      throw new InboxError(400, 'invalid_store', { field: key, reason: 'repeated' });
    }
  }
}

const seal = (cipher: AuthCipher, id: string, key: StoreSecret, value: string) =>
  cipher.encrypt(Buffer.from(value, 'utf8'), aadOf(id, key));

/** A stored secret, or null when there is none or it can no longer be opened. */
function open(cipher: AuthCipher, row: Row, key: StoreSecret): string | null {
  const sealed = row[key];
  if (!sealed) return null;
  try {
    return cipher.decrypt(sealed, aadOf(row.id, key)).toString('utf8');
  } catch (err) {
    if (err instanceof AuthKeyUnreadableError) return null;
    throw err;
  }
}

/** Who may read our changes; a key that cannot be read counts as missing (72-store-contacts 16). */
export async function storeToFeed(
  tx: Tx,
  cipher: AuthCipher,
  id: string,
): Promise<{ active: boolean; feedKey: string | null; panelHeard: string | null } | null> {
  const [row] = await tx.select().from(stores).where(eq(stores.id, id));
  if (!row) return null;
  return { active: row.active, feedKey: open(cipher, row, 'feedKey'), panelHeard: row.panelHeard };
}

/** What a message of the store is checked with (71-store-orders criterion 1). */
export const openReceiveSecret = (cipher: AuthCipher, row: Row) =>
  open(cipher, row, 'receiveSecret');

const view = (r: Row): StoreView => ({
  id: r.id,
  baseUrl: r.baseUrl,
  active: r.active,
  secrets: {
    sendSecret: r.sendSecret !== null,
    receiveSecret: r.receiveSecret !== null,
    readKey: true,
    feedKey: r.feedKey !== null,
  },
  check: r.checkedAt
    ? { at: r.checkedAt.toISOString(), code: r.checkCode, name: r.storeName }
    : null,
  sales: {
    sending: r.sending,
    // it sends, whatever a version from before the column left in it
    paused: r.sendingPaused && !r.sending,
    agentDiscountPercent: r.agentDiscountPercent,
    agentsMarkReceived: r.agentsMarkReceived,
    emailField: r.emailField,
    maxDiscountPercent: limitsOf(r)?.maxDiscountPercent ?? null,
  },
  messages: messageRulesOf(r),
});

const messageRulesOf = (r: Row): StoreMessageRules => ({
  defaultNumberId: r.defaultNumberId,
  testNumbers: r.testNumbers,
  tellMessages: r.tellMessagesSince !== null,
});

/** The limits of the last good read of the store. */
export const limitsOf = (r: Pick<Row, 'limits'>) => r.limits as StoreLimits | null;

/** A store that failed is tried at once again: somebody changed something, or it answered. */
export const NO_HOLD = {
  holdUntil: null,
  holdCount: 0,
  holdCode: null,
  contactsHoldUntil: null,
  contactsHoldCount: 0,
  contactsHoldCode: null,
} as const;

/** Won deals from this moment on go to the store. */
const STARTED = { sending: true, sendingSince: sql`clock_timestamp()`, ...NO_HOLD } as const;

/** Nothing is sent, so nothing waits for the store either (criterion 28). */
const STOPPED = { sending: false, ...NO_HOLD } as const;

/**
 * No won deal is sent from now on. A sale of which no request ever left is forgotten; one the store
 * may know stays, to catch up if sending is turned on again (70-store-sale-link criterion 2).
 */
async function stopSending(tx: Tx, storeId: string): Promise<typeof STOPPED> {
  await tx.delete(dealSales).where(and(eq(dealSales.storeId, storeId), isNull(dealSales.triedAt)));
  return STOPPED;
}

/** What waited is tried at once: the time it was off is not time failing (criterion 14). */
async function resumeWaiting(tx: Tx, a: AiActor, row: Row): Promise<void> {
  await tx
    .update(dealSales)
    .set(TRY_NOW)
    .where(and(eq(dealSales.storeId, row.id), lt(dealSales.settledVersion, dealSales.version)));
  const { table } = CONTACTS;
  await tx
    .update(table)
    .set(TRY_NOW)
    .where(and(eq(table.storeId, row.id), unsettled(table)));
  await auditSending(tx, a, row, 'store.sending_on');
}

// ------------------------------------------------------------------ the connection

/** `GET /stores` (criterion 2). */
export async function getStore(tx: Tx, a: AiActor, workspaceId: string): Promise<StoreView | null> {
  requireAdminOf(a, workspaceId);
  const [row] = await tx.select().from(stores).where(eq(stores.workspaceId, workspaceId));
  return row ? view(row) : null;
}

/** `POST /stores` (criteria 3, 4, 6, 10): a new store starts off. */
export async function createStore(
  tx: Tx,
  a: AiActor,
  o: { cipher: AuthCipher; simHosts: readonly string[] },
  workspaceId: string,
  input: StoreInput,
): Promise<StoreView> {
  requireAdminOf(a, workspaceId);
  const baseUrl = cleanStoreAddress(input.baseUrl ?? '', o.simHosts);
  const secrets = cleanSecrets(input);
  if (!secrets.readKey) throw new InboxError(400, 'store_key_required');
  refuseEqual(secrets, secrets);
  // serialises two first saves of the workspace (criterion 6)
  const [co] = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for('no key update');
  if (!co) throw new InboxError(404, 'not_found');
  const [taken] = await tx
    .select({ id: stores.id })
    .from(stores)
    .where(eq(stores.workspaceId, workspaceId));
  if (taken) throw new InboxError(409, 'store_exists');
  const id = randomUUID();
  const sealed = (key: StoreSecret) => {
    const value = secrets[key];
    return value ? seal(o.cipher, id, key, value) : null;
  };
  const [row] = await tx
    .insert(stores)
    .values({
      id,
      workspaceId,
      baseUrl,
      sendSecret: sealed('sendSecret'),
      receiveSecret: sealed('receiveSecret'),
      readKey: seal(o.cipher, id, 'readKey', secrets.readKey),
      feedKey: sealed('feedKey'),
    })
    .returning();
  await audit(tx, a, {
    workspaceId,
    action: 'store.create',
    targetType: 'store',
    targetId: id,
    detail: { address: baseUrl },
  });
  return view(row as Row);
}

async function lockStore(
  tx: Tx,
  a: AiActor,
  id: string,
  strength: 'update' | 'share' = 'update',
): Promise<Row> {
  const [row] = await tx.select().from(stores).where(eq(stores.id, id)).for(strength);
  if (!row) throw new InboxError(404, 'not_found');
  requireAdminOf(a, row.workspaceId);
  return row;
}

/** `PATCH /stores/:id` (criteria 3-5): another origin never gets the old one's secrets. */
export async function updateStore(
  tx: Tx,
  a: AiActor,
  o: { cipher: AuthCipher; simHosts: readonly string[] },
  id: string,
  input: StoreInput,
): Promise<StoreView> {
  const row = await lockStore(tx, a, id);
  const baseUrl =
    input.baseUrl === undefined ? row.baseUrl : cleanStoreAddress(input.baseUrl, o.simHosts);
  const typed = cleanSecrets(input);
  const moved = new URL(baseUrl).origin !== new URL(row.baseUrl).origin;
  if (moved && !typed.readKey) throw new InboxError(400, 'store_key_required');
  const all: Secrets = { ...typed };
  const cleared: StoreSecret[] = [];
  for (const key of STORE_SECRETS) {
    if (typed[key] || !row[key]) continue;
    if (moved) cleared.push(key);
    else {
      const kept = open(o.cipher, row, key);
      if (kept) all[key] = kept;
    }
  }
  refuseEqual(typed, all);
  const addressChanged = baseUrl !== row.baseUrl;
  const changed = [
    ...(addressChanged ? ['baseUrl'] : []),
    ...STORE_SECRETS.filter((key) => typed[key]),
  ];
  if (changed.length === 0) return view(row);
  const turnedOff = addressChanged && row.active;
  // the secret was all that was missing (AD-131)
  const starts =
    row.active && !addressChanged && !row.sending && !row.sendingPaused && !!typed.sendSecret;
  const [after] = await tx
    .update(stores)
    .set({
      baseUrl,
      ...Object.fromEntries(
        STORE_SECRETS.flatMap((key) => {
          const value = typed[key];
          return value ? [[key, seal(o.cipher, id, key, value)]] : [];
        }),
      ),
      ...Object.fromEntries(cleared.map((key) => [key, null])),
      ...(addressChanged ? { active: false, ...(await stopSending(tx, id)) } : {}),
      // after the lock: a sale that began in the other store is always older than this
      ...(moved
        ? {
            siteSince: sql`clock_timestamp()`,
            limits: null,
            panelHeard: null,
            panelOrigin: null,
            tellMessagesSince: null,
          }
        : {}),
      ...NO_HOLD,
      ...(starts ? STARTED : {}),
      ...(addressChanged ? NEW_ADDRESS : {}),
      ...(addressChanged || typed.readKey ? CHECK_NOW : {}),
      ...(addressChanged ? { heardAt: null } : {}),
      ...(addressChanged || typed.receiveSecret ? { refusedAt: null, refusedCode: null } : {}),
      ...(addressChanged || typed.readKey
        ? { checkedAt: null, checkCode: null, storeName: null }
        : {}),
      revision: row.revision + 1,
      updatedAt: new Date(),
    })
    .where(eq(stores.id, id))
    .returning();
  await audit(tx, a, {
    workspaceId: row.workspaceId,
    action: 'store.update',
    targetType: 'store',
    targetId: id,
    detail: {
      changed,
      ...(cleared.length ? { cleared } : {}),
      ...(addressChanged ? { address: baseUrl } : {}),
      ...(turnedOff ? { turnedOff } : {}),
    },
  });
  if (starts) await resumeWaiting(tx, a, row);
  return view(after as Row);
}

export const toRead = async (tx: Tx, cipher: AuthCipher, row: Row): Promise<StoreToRead> => ({
  id: row.id,
  workspaceId: row.workspaceId,
  revision: row.revision,
  baseUrl: row.baseUrl,
  readKey: open(cipher, row, 'readKey'),
  currency: await getCurrency(tx),
});

/** What "Test connection" and turning on read the store with. */
export async function storeToTest(
  tx: Tx,
  a: AiActor,
  cipher: AuthCipher,
  id: string,
): Promise<StoreToRead> {
  const [row] = await tx.select().from(stores).where(eq(stores.id, id));
  if (!row) throw new InboxError(404, 'not_found');
  requireAdminOf(a, row.workspaceId);
  return toRead(tx, cipher, row);
}

/** The workspace's store when it is on, for whoever already reached the workspace (criterion 12). */
export async function activeStore(
  tx: Tx,
  cipher: AuthCipher,
  workspaceId: string,
): Promise<StoreToRead | null> {
  const [row] = await tx
    .select()
    .from(stores)
    .where(and(eq(stores.workspaceId, workspaceId), eq(stores.active, true)));
  return row ? toRead(tx, cipher, row) : null;
}

/** Whether the tool of its products may be offered (119-store-product-search criterion 2). */
export async function storeIsOn(tx: Tx, workspaceId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: stores.id })
    .from(stores)
    .where(and(eq(stores.workspaceId, workspaceId), eq(stores.active, true)));
  return rows.length > 0;
}

const checkSet = (c: StoreCheck) => ({
  checkedAt: new Date(),
  checkCode: c.ok ? null : c.code,
  storeName: c.ok ? c.name : null,
  ...(c.ok && c.limits ? { limits: c.limits } : {}),
});

/** Keeps the result of a test, unless the connection changed since it began (criteria 5, 8). */
export async function recordStoreCheck(
  tx: Tx,
  a: AiActor,
  read: StoreToRead,
  check: StoreCheck,
): Promise<StoreView> {
  const row = await lockStore(tx, a, read.id);
  if (row.revision !== read.revision) return view(row);
  const [after] = await tx
    .update(stores)
    .set(checkSet(check))
    .where(eq(stores.id, read.id))
    .returning();
  return view(after as Row);
}

/**
 * Turns a store on with the good read just made of it (criteria 5, 10). It also sends, unless an
 * admin chose not to or the secret that signs is missing (AD-131).
 */
export async function turnStoreOn(
  tx: Tx,
  a: AiActor,
  read: StoreToRead,
  name: string,
  limits?: StoreLimits,
): Promise<StoreView> {
  const currency = await holdCurrency(tx);
  const row = await lockStore(tx, a, read.id);
  if (row.revision !== read.revision || currency !== read.currency) {
    throw new InboxError(409, 'store_changed');
  }
  if (currency !== row.currency) await startOver(tx, row, currency);
  const starts = !row.sending && !row.sendingPaused && row.sendSecret !== null;
  const after = await setActive(tx, a, row, true, {
    ...checkSet({ ok: true, name, limits }),
    ...(starts ? STARTED : {}),
  });
  if (starts) await resumeWaiting(tx, a, row);
  return after;
}

/**
 * The same store in another currency (AD-149): the amounts of its sales and the prices of its products were
 * in the one before, so none of them counts any more. Who bought and who works there are the same people.
 */
async function startOver(tx: Tx, row: Row, currency: Currency): Promise<void> {
  // joining and importing contacts change several of these rows at once, in the order of retellContacts
  await lockContacts(tx, row.workspaceId);
  await tx
    .select({ id: storeContacts.contactId })
    .from(storeContacts)
    .where(eq(storeContacts.storeId, row.id))
    .orderBy(asc(storeContacts.contactId))
    .for('update');
  // as text, and compared in the database: a date here loses the microseconds
  const [t] = await tx.execute<{ now: string }>(sql`select clock_timestamp()::text as now`);
  const now = sql`${t?.now}::timestamptz`;
  const before = sql`(select s.site_since from stores s where s.id = ${row.id})`;
  await tx
    .update(storeContacts)
    .set({
      startedAt: now,
      // who waits to be told bought before this moment: told all the same
      triedAt: sql`case when ${mayLeave} then coalesce(${storeContacts.triedAt}, ${now}) end`,
    })
    .where(and(eq(storeContacts.storeId, row.id), sql`${storeContacts.startedAt} >= ${before}`));
  await tx
    .update(storePanelUsers)
    .set({ seenAt: now })
    .where(and(eq(storePanelUsers.storeId, row.id), sql`${storePanelUsers.seenAt} >= ${before}`));
  await tx
    .update(stores)
    .set({ siteSince: now, currencySince: now, currency })
    .where(eq(stores.id, row.id));
}

/** Turning off always works (criterion 10). */
export async function turnStoreOff(tx: Tx, a: AiActor, id: string): Promise<StoreView> {
  return setActive(tx, a, await lockStore(tx, a, id), false, {});
}

async function setActive(
  tx: Tx,
  a: AiActor,
  row: Row,
  active: boolean,
  set: PgUpdateSetSource<typeof stores>,
): Promise<StoreView> {
  const changes = row.active !== active;
  if (!changes && Object.keys(set).length === 0) return view(row);
  const [after] = await tx
    .update(stores)
    .set({
      ...set,
      ...(changes ? { active, revision: row.revision + 1, updatedAt: new Date() } : {}),
      ...(changes && active ? CHECK_NOW : {}),
      ...(changes && !active ? await stopSending(tx, row.id) : {}),
    })
    .where(eq(stores.id, row.id))
    .returning();
  if (changes) {
    await audit(tx, a, {
      workspaceId: row.workspaceId,
      action: active ? 'store.on' : 'store.off',
      targetType: 'store',
      targetId: row.id,
      detail: { address: row.baseUrl },
    });
  }
  return view(after as Row);
}

// ------------------------------------------------------------------ won deals (70-store-sale-link S1)

/** `PATCH /stores/:id/sales` (criterion 4). */
export async function updateStoreRules(
  tx: Tx,
  a: AiActor,
  id: string,
  input: { [K in keyof StoreRules]?: StoreRules[K] | undefined },
): Promise<StoreView> {
  const row = await lockStore(tx, a, id);
  const percent = input.agentDiscountPercent;
  if (percent !== undefined && !(Number.isInteger(percent) && percent >= 0 && percent <= 100)) {
    throw bad('agentDiscountPercent');
  }
  if (input.emailField) {
    const [field] = await tx
      .select({ type: customFields.type })
      .from(customFields)
      .where(
        and(eq(customFields.workspaceId, row.workspaceId), eq(customFields.key, input.emailField)),
      );
    if (field?.type !== 'email') throw bad('emailField');
  }
  const now: StoreRules = {
    agentDiscountPercent: row.agentDiscountPercent,
    agentsMarkReceived: row.agentsMarkReceived,
    emailField: row.emailField,
  };
  const next: StoreRules = {
    agentDiscountPercent: percent ?? now.agentDiscountPercent,
    agentsMarkReceived: input.agentsMarkReceived ?? now.agentsMarkReceived,
    emailField: input.emailField === undefined ? now.emailField : input.emailField,
  };
  const changes = Object.fromEntries(
    (Object.keys(next) as (keyof StoreRules)[])
      .filter((k) => next[k] !== now[k])
      .map((k) => [k, { from: now[k], to: next[k] }]),
  );
  if (Object.keys(changes).length === 0) return view(row);
  const [after] = await tx
    .update(stores)
    .set({ ...next, updatedAt: new Date() })
    .where(eq(stores.id, id))
    .returning();
  if (next.emailField !== now.emailField) await retellContacts(tx, id, row.workspaceId);
  await audit(tx, a, {
    workspaceId: row.workspaceId,
    action: 'store.rules',
    targetType: 'store',
    targetId: id,
    detail: { changes },
  });
  return view(after as Row);
}

// ------------------------------------------------------------------ messages the store asks for (AD-098)

/** Numbers one list holds: it is for the people who test. */
export const TEST_NUMBERS_MAX = 50;

/** `PATCH /stores/:id/messages` (78-store-messages criteria 6-8). */
export async function updateStoreMessageRules(
  tx: Tx,
  a: AiActor,
  cipher: AuthCipher,
  id: string,
  input: { [K in keyof StoreMessageRules]?: StoreMessageRules[K] | undefined },
): Promise<StoreView> {
  const row = await lockStore(tx, a, id);
  const now = messageRulesOf(row);
  if (input.defaultNumberId) {
    const [n] = await tx
      .select({ workspaceId: waNumbers.workspaceId })
      .from(waNumbers)
      .where(and(eq(waNumbers.id, input.defaultNumberId), isKept));
    if (n?.workspaceId !== row.workspaceId) throw bad('defaultNumberId');
  }
  let testNumbers = now.testNumbers;
  if (input.testNumbers) {
    const read = input.testNumbers.map((n) => normalizePhone(n));
    if (read.some((n) => n === null) || read.length > TEST_NUMBERS_MAX) throw bad('testNumbers');
    testNumbers = [...new Set(read as string[])];
  }
  const next: StoreMessageRules = {
    defaultNumberId:
      input.defaultNumberId === undefined ? now.defaultNumberId : input.defaultNumberId,
    testNumbers,
    tellMessages: input.tellMessages ?? now.tellMessages,
  };
  // a result nobody could sign would hold everything else that goes to the store
  if (next.tellMessages && !now.tellMessages && !open(cipher, row, 'sendSecret')) {
    throw new InboxError(409, 'store_secret_required');
  }
  const changed = (Object.keys(next) as (keyof StoreMessageRules)[]).filter(
    (k) => JSON.stringify(next[k]) !== JSON.stringify(now[k]),
  );
  if (changed.length === 0) return view(row);
  const [after] = await tx
    .update(stores)
    .set({
      defaultNumberId: next.defaultNumberId,
      testNumbers: next.testNumbers,
      // only what is asked from now on is told
      ...(changed.includes('tellMessages')
        ? { tellMessagesSince: next.tellMessages ? sql`clock_timestamp()` : null }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(stores.id, id))
    .returning();
  // which settings, never the numbers of people
  await audit(tx, a, {
    workspaceId: row.workspaceId,
    action: 'store.messages',
    targetType: 'store',
    targetId: id,
    detail: { changed, tellMessages: next.tellMessages },
  });
  return view(after as Row);
}

/** Refuses early what `startSending` would, before the store is read. */
function assertCanSend(row: Row): void {
  if (!row.active) throw new InboxError(409, 'store_off');
  if (!row.sendSecret) throw new InboxError(409, 'store_secret_required');
}

/** What turning sending on reads the store with (criterion 1). */
export async function storeToStart(
  tx: Tx,
  a: AiActor,
  cipher: AuthCipher,
  id: string,
): Promise<StoreToRead> {
  const row = await lockStore(tx, a, id);
  assertCanSend(row);
  if (!open(cipher, row, 'sendSecret')) throw new InboxError(409, 'store_secret_required');
  return toRead(tx, cipher, row);
}

/** With the store off, or without the secret, only the choice is kept: it starts when both are there. */
export async function allowSending(tx: Tx, a: AiActor, id: string): Promise<StoreView | null> {
  const row = await lockStore(tx, a, id);
  if (row.active && row.sendSecret) return null;
  if (!row.sendingPaused) return view(row);
  const [after] = await tx
    .update(stores)
    .set({ sendingPaused: false, updatedAt: new Date() })
    .where(eq(stores.id, id))
    .returning();
  await auditSending(tx, a, row, 'store.sending_on');
  return view(after as Row);
}

/** Deals won from this moment on are sent (criteria 1, 2). */
export async function startSending(
  tx: Tx,
  a: AiActor,
  read: StoreToRead,
  info: { name: string; limits: StoreLimits },
): Promise<StoreView> {
  const row = await lockStore(tx, a, read.id);
  if (row.revision !== read.revision) throw new InboxError(409, 'store_changed');
  assertCanSend(row);
  const [after] = await tx
    .update(stores)
    .set({
      ...checkSet({ ok: true, ...info }),
      ...NO_HOLD,
      ...(row.sending ? {} : { ...STARTED, updatedAt: new Date() }),
      sendingPaused: false,
    })
    .where(eq(stores.id, row.id))
    .returning();
  if (!row.sending) await resumeWaiting(tx, a, row);
  return view(after as Row);
}

/** Nothing goes until an admin turns it on again, also after the store is off and on (AD-131). */
export async function endSending(tx: Tx, a: AiActor, id: string): Promise<StoreView> {
  const row = await lockStore(tx, a, id);
  if (row.sendingPaused && !row.sending) return view(row);
  const [after] = await tx
    .update(stores)
    .set({ ...(await stopSending(tx, id)), sendingPaused: true, updatedAt: new Date() })
    .where(eq(stores.id, id))
    .returning();
  await auditSending(tx, a, row, 'store.sending_off');
  return view(after as Row);
}

const auditSending = (tx: Tx, a: AiActor, row: Row, action: string) =>
  audit(tx, a, {
    workspaceId: row.workspaceId,
    action,
    targetType: 'store',
    targetId: row.id,
    detail: { address: row.baseUrl },
  });

/** The admin's lock on a store of theirs, for `retryStoreSales`. */
export const lockOwnStore = lockStore;

/** What a message to the store needs; a secret is null when it can no longer be opened. */
export interface StoreToSend extends StoreToRead {
  sendSecret: string | null;
  /** The store calls another domain now: its contacts are to be told again (AD-097). */
  panelMoved: boolean;
}

export const toSend = async (tx: Tx, cipher: AuthCipher, row: Row): Promise<StoreToSend> => ({
  ...(await toRead(tx, cipher, row)),
  panelMoved: row.panelHeard !== row.panelOrigin,
  sendSecret: open(cipher, row, 'sendSecret'),
});

export const sealLink = (cipher: AuthCipher, dealId: string, link: string) =>
  cipher.encrypt(Buffer.from(link, 'utf8'), `deal_sales:${dealId}:link`);

export function openLink(cipher: AuthCipher, dealId: string, sealed: Buffer): string | null {
  try {
    return cipher.decrypt(sealed, `deal_sales:${dealId}:link`).toString('utf8');
  } catch (err) {
    if (err instanceof AuthKeyUnreadableError) return null;
    throw err;
  }
}

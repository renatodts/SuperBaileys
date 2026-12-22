import { randomUUID } from 'node:crypto';
import { AiError, normalizeBaseUrl } from '@superbaileys/ai/rules';
import { and, eq } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { AiActor } from './ai.js';
import type { Tx } from './client.js';
import { InboxError } from './inbox.js';
import { companies, stores } from './schema.js';
import { type AuthCipher, AuthKeyUnreadableError } from './wa-crypto.js';

// The online store of a company (69-store-products S2, AD-088): its address and four secrets.
// A secret goes in and never comes out: no view, audit row or error carries one. Only
// `storeToRead`, called right before a read of the store, opens the store's read key.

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
}

/** What a read of the store needs; `readKey` null when it can no longer be opened. */
export interface StoreToRead {
  id: string;
  companyId: string;
  revision: number;
  baseUrl: string;
  readKey: string | null;
}

/** The end of a read of the store, as a check records it. */
export type StoreCheck = { ok: true; name: string } | { ok: false; code: string };

type Row = typeof stores.$inferSelect;
type Secrets = Partial<Record<StoreSecret, string>>;

const bad = (field: string) => new InboxError(400, 'invalid_store', { field });
const aadOf = (id: string, key: StoreSecret) => `stores:${id}:${COLUMNS[key]}`;

function requireAdminOf(a: AiActor, companyId: string): void {
  const role = a.roleIn(companyId);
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
});

// ------------------------------------------------------------------ the connection

/** `GET /stores` (criterion 2). */
export async function getStore(tx: Tx, a: AiActor, companyId: string): Promise<StoreView | null> {
  requireAdminOf(a, companyId);
  const [row] = await tx.select().from(stores).where(eq(stores.companyId, companyId));
  return row ? view(row) : null;
}

/** `POST /stores` (criteria 3, 4, 6, 10): a new store starts off. */
export async function createStore(
  tx: Tx,
  a: AiActor,
  o: { cipher: AuthCipher; simHosts: readonly string[] },
  companyId: string,
  input: StoreInput,
): Promise<StoreView> {
  requireAdminOf(a, companyId);
  const baseUrl = cleanStoreAddress(input.baseUrl ?? '', o.simHosts);
  const secrets = cleanSecrets(input);
  if (!secrets.readKey) throw new InboxError(400, 'store_key_required');
  refuseEqual(secrets, secrets);
  // serialises two first saves of the company (criterion 6)
  const [co] = await tx
    .select({ agencyId: companies.agencyId })
    .from(companies)
    .where(eq(companies.id, companyId))
    .for('no key update');
  if (!co) throw new InboxError(404, 'not_found');
  const [taken] = await tx
    .select({ id: stores.id })
    .from(stores)
    .where(eq(stores.companyId, companyId));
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
      agencyId: co.agencyId,
      companyId,
      baseUrl,
      sendSecret: sealed('sendSecret'),
      receiveSecret: sealed('receiveSecret'),
      readKey: seal(o.cipher, id, 'readKey', secrets.readKey),
      feedKey: sealed('feedKey'),
    })
    .returning();
  await audit(tx, a, {
    agencyId: co.agencyId,
    companyId,
    action: 'store.create',
    targetType: 'store',
    targetId: id,
    detail: { address: baseUrl },
  });
  return view(row as Row);
}

async function lockStore(tx: Tx, a: AiActor, id: string): Promise<Row> {
  const [row] = await tx.select().from(stores).where(eq(stores.id, id)).for('update');
  if (!row) throw new InboxError(404, 'not_found');
  requireAdminOf(a, row.companyId);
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
      ...(addressChanged ? { active: false } : {}),
      ...(addressChanged || typed.readKey
        ? { checkedAt: null, checkCode: null, storeName: null }
        : {}),
      revision: row.revision + 1,
      updatedAt: new Date(),
    })
    .where(eq(stores.id, id))
    .returning();
  await audit(tx, a, {
    agencyId: row.agencyId,
    companyId: row.companyId,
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
  return view(after as Row);
}

const toRead = (cipher: AuthCipher, row: Row): StoreToRead => ({
  id: row.id,
  companyId: row.companyId,
  revision: row.revision,
  baseUrl: row.baseUrl,
  readKey: open(cipher, row, 'readKey'),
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
  requireAdminOf(a, row.companyId);
  return toRead(cipher, row);
}

/** The company's store when it is on, for whoever already reached the company (criterion 12). */
export async function activeStore(
  tx: Tx,
  cipher: AuthCipher,
  companyId: string,
): Promise<StoreToRead | null> {
  const [row] = await tx
    .select()
    .from(stores)
    .where(and(eq(stores.companyId, companyId), eq(stores.active, true)));
  return row ? toRead(cipher, row) : null;
}

const checkSet = (c: StoreCheck) => ({
  checkedAt: new Date(),
  checkCode: c.ok ? null : c.code,
  storeName: c.ok ? c.name : null,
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

/** Turns a store on with the good read just made of it (criteria 5, 10). */
export async function turnStoreOn(
  tx: Tx,
  a: AiActor,
  read: StoreToRead,
  name: string,
): Promise<StoreView> {
  const row = await lockStore(tx, a, read.id);
  if (row.revision !== read.revision) throw new InboxError(409, 'store_changed');
  return setActive(tx, a, row, true, checkSet({ ok: true, name }));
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
  set: Partial<typeof stores.$inferInsert>,
): Promise<StoreView> {
  const changes = row.active !== active;
  if (!changes && Object.keys(set).length === 0) return view(row);
  const [after] = await tx
    .update(stores)
    .set({
      ...set,
      ...(changes ? { active, revision: row.revision + 1, updatedAt: new Date() } : {}),
    })
    .where(eq(stores.id, row.id))
    .returning();
  if (changes) {
    await audit(tx, a, {
      agencyId: row.agencyId,
      companyId: row.companyId,
      action: active ? 'store.on' : 'store.off',
      targetType: 'store',
      targetId: row.id,
      detail: { address: row.baseUrl },
    });
  }
  return view(after as Row);
}

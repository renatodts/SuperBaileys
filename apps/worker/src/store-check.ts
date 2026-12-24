import {
  type AuthCipher,
  claimCheck,
  claimTeam,
  type Db,
  endCheck,
  failCheck,
  InboxError,
  keepListed,
  keepStoreTeam,
  type OrderChanged,
  type PersonKeys,
  pauseCheck,
  purgeStoreEvents,
  type StoreRef,
  savePage,
  startOver,
  storesToCheck,
  storesToReadTeam,
  type Tx,
  withTenant,
} from '@superbaileys/db';
import { STORE_CHECK_QUEUE, scheduleStoreCheck, storeCheckSchema } from '@superbaileys/shared';
import { readOrders, readStoreInfo, readTeam, type StoreClientOptions } from '@superbaileys/store';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { RealtimeSink } from './wa.js';

// The daily check of the orders of the workspaces' stores (73-store-check S1, AD-093). The database says
// which store is due and from where; the store is read outside every transaction. Logs store ids, codes
// and counts: never an order.

/** Stores checked at the same time (criterion 7). */
const STORES_AT_ONCE = 5;
/** Teams read in one sweep, so stores that do not answer never hold the orders for long. */
const TEAMS_A_SWEEP = 25;
/** What one store may take of a sweep; the request under way ends. */
const TURN_MS = 30_000;
/** Above this many in one page, a screen is told once instead of once for each (criterion 8). */
const TOLD_ONE_BY_ONE = 10;
/** Every way the contacts of the workspace could not be waited for. */
const BUSY = ['55P03', '40P01', '40001'];

export interface StoreCheckOptions {
  redis: Redis;
  realtime: RealtimeSink;
  /** HKDF info `stores/v1`. */
  cipher: AuthCipher;
  /** Knows who was erased (93-privacy, AD-113). */
  personKeys?: PersonKeys;
  store: StoreClientOptions;
  prefix?: string | undefined;
  everyMs?: number;
  turnMs?: number;
  onFailed?: ((storeId: string, code: string) => void) | undefined;
  onError?: ((storeId: string, err: unknown) => void) | undefined;
}

export interface StoreCheckResult {
  /** Checks that ended well. */
  ended: number;
  failed: number;
  /** Orders that were missing or old here. */
  corrected: number;
}

const databaseCode = (err: unknown) => {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.cause?.code ?? e?.code ?? '';
};

async function checkStore(
  db: Db,
  ref: StoreRef,
  o: StoreCheckOptions,
  total: StoreCheckResult,
): Promise<void> {
  const of = { workspaceId: ref.workspaceId };
  const inTenant = <T>(fn: (tx: Tx) => Promise<T>) =>
    withTenant(db, { workspaceIds: [ref.workspaceId] }, fn);
  // stored already: a lost event only delays what the screen shows
  const publish = (e: Parameters<RealtimeSink>[0]) => o.realtime(e).catch(() => undefined);
  const tell = async (changed: OrderChanged[]) => {
    if (changed.length > TOLD_ONE_BY_ONE) {
      await publish({ ...of, kind: 'contact' });
      await publish({ ...of, kind: 'order' });
      return;
    }
    for (const { contactId, dealId, created } of changed) {
      if (created && contactId) await publish({ ...of, kind: 'contact', contactId });
      await publish({
        ...of,
        kind: 'order',
        ...(dealId ? { dealId } : {}),
        ...(contactId ? { contactId } : {}),
      });
    }
  };

  const c = await inTenant((tx) => claimCheck(tx, o.cipher, ref.storeId));
  if (!c) return;
  // the store page says that it is running, and later how it ended
  await publish({ ...of, kind: 'deal' });
  const fail = async (code: string) => {
    total.failed += 1;
    await inTenant((tx) => failCheck(tx, c, code));
    o.onFailed?.(c.storeId, code);
    await publish({ ...of, kind: 'deal' });
  };
  if (c.endless) return fail('endless');
  const { baseUrl, readKey, currency } = c.store;
  if (readKey === null) return fail('key_unreadable');
  const access = { baseUrl, readKey, currency };
  // which store this is comes before any order of it (criterion 1)
  const info = await readStoreInfo(access, o.store);
  if (!info.ok) return fail(info.code);
  const until = Date.now() + (o.turnMs ?? TURN_MS);
  for (;;) {
    const page = await readOrders(access, c.point, o.store);
    if (!page.ok) {
      if (page.code !== 'refused' || c.point === null) return fail(page.code);
      if (!(await inTenant((tx) => startOver(tx, c)))) return;
      continue;
    }
    const changed: OrderChanged[] = [];
    let stop: string | null = null;
    for (const listed of page.orders) {
      try {
        const ch = await inTenant((tx) =>
          keepListed(tx, c, listed, o.store.mode === 'test', o.personKeys),
        );
        if (ch) changed.push(ch);
      } catch (err) {
        if (err instanceof InboxError) stop = err.code;
        else {
          stop = BUSY.includes(databaseCode(err)) ? 'contacts_busy' : 'not_saved';
          if (stop === 'not_saved') o.onError?.(c.storeId, err);
        }
        break;
      }
    }
    total.corrected += changed.length;
    // what was kept before the stop is told and counted; the point stays, so the page comes again
    const next = stop === null ? (page.next ?? c.point) : c.point;
    const advanced = next !== c.point;
    const kept = await inTenant((tx) => savePage(tx, c, next, changed.length));
    await tell(changed);
    // edited or turned off meanwhile: this check is of a connection that is over
    if (!kept || stop === 'store_changed') return;
    if (stop) return fail(stop);
    if (page.orders.length === 0 || !advanced) break;
    if (Date.now() >= until) return inTenant((tx) => pauseCheck(tx, c));
  }
  const found = await inTenant((tx) => endCheck(tx, c));
  if (found === null) return;
  total.ended += 1;
  await publish({ ...of, kind: 'deal' });
}

/** Who the people of a store are here, every hour and when it says so (122-store-people criteria 15, 16). */
async function readPeople(db: Db, ref: StoreRef, o: StoreCheckOptions): Promise<void> {
  const inTenant = <T>(fn: (tx: Tx) => Promise<T>) =>
    withTenant(db, { workspaceIds: [ref.workspaceId] }, fn);
  try {
    const store = await inTenant((tx) => claimTeam(tx, o.cipher, ref.storeId));
    if (!store || store.readKey === null) return;
    const { baseUrl, readKey, currency } = store;
    const team = await readTeam({ baseUrl, readKey, currency }, o.store);
    const people = team.ok ? team.people : null;
    if (await inTenant((tx) => keepStoreTeam(tx, store, people))) {
      await o.realtime({ workspaceId: ref.workspaceId, kind: 'deal' }).catch(() => undefined);
    }
  } catch {
    // a code alone: what the database says of a failure has the names
    o.onFailed?.(ref.storeId, 'team_not_saved');
  }
}

async function eachStore(refs: StoreRef[], serve: (ref: StoreRef) => Promise<void>): Promise<void> {
  const queue = [...refs];
  const next = async () => {
    for (let ref = queue.shift(); ref; ref = queue.shift()) await serve(ref);
  };
  await Promise.all(Array.from({ length: STORES_AT_ONCE }, next));
}

/** One sweep over every store that is due, and the events that are too old. */
export async function processStoreCheck(
  db: Db,
  data: unknown,
  o: StoreCheckOptions,
): Promise<StoreCheckResult> {
  if (!storeCheckSchema.safeParse(data).success) {
    throw new UnrecoverableError('invalid store.check payload');
  }
  const total: StoreCheckResult = { ended: 0, failed: 0, corrected: 0 };
  // one after the other: both hold the store and the contacts, and a check leaves a store that is held
  const teams = (await storesToReadTeam(db)).slice(0, TEAMS_A_SWEEP);
  await eachStore(teams, (ref) => readPeople(db, ref, o));
  await eachStore(await storesToCheck(db), async (ref) => {
    try {
      await checkStore(db, ref, o, total);
    } catch (err) {
      // the lease ends and a later sweep goes on from the same point; the other stores go on
      total.failed += 1;
      o.onError?.(ref.storeId, err);
    }
  });
  await purgeStoreEvents(db);
  return total;
}

export async function startStoreCheckWorker(
  db: Db,
  o: StoreCheckOptions,
): Promise<Worker<unknown, StoreCheckResult>> {
  await scheduleStoreCheck(o.redis, o);
  return new Worker<unknown, StoreCheckResult>(
    STORE_CHECK_QUEUE,
    (job: Job) => processStoreCheck(db, job.data, o),
    { connection: o.redis.duplicate(), prefix: o.prefix, concurrency: 1 },
  );
}

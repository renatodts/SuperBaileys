import {
  type AuthCipher,
  applyPanel,
  applySaleAnswer,
  CONTACTS_A_SWEEP,
  type ContactTicket,
  claimContact,
  claimSale,
  claimStoreMessage,
  type Db,
  type DealChanged,
  expireStoreMessages,
  failContact,
  failSale,
  failStoreMessage,
  holdContacts,
  holdStore,
  type MessageTicket,
  noteSent,
  releaseContacts,
  releaseStore,
  type SaleTicket,
  type SentMessage,
  type StoreRef,
  type StoreToSend,
  saveStoreLimits,
  settleContact,
  settleStoreMessage,
  storeForSweep,
  storesToSend,
  type Tx,
  withTenant,
} from '@superbaileys/db';
import { STORE_SEND_QUEUE, scheduleStoreSend, storeSendSchema } from '@superbaileys/shared';
import {
  readStoreInfo,
  type SendFailed,
  type StoreClientOptions,
  sendContactEvent,
  sendSaleEvent,
} from '@superbaileys/store';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { RealtimeSink } from './wa.js';

// Won deals, the contacts who bought and what became of the messages a store asked for, on their way to the
// companies' stores (70-store-sale-link S3, 72-store-contacts S3, 78-store-messages S2). The database says what is due; each message is taken, sent and settled in its own transactions, with the request to the store
// outside all of them. Logs store ids, codes and counts: never a sale, a contact or a link.

/** Stores served at the same time (criterion 14a). */
const STORES_AT_ONCE = 5;
/** What one store may take of a sweep; the request under way ends. */
const STORE_TURN_MS = 30_000;
/** Results of messages of one store in a sweep: after the sales, before the contacts. */
const MESSAGES_A_SWEEP = 20;
/** What the contacts of one store may take of it: a sale of anyone is worth more. */
const CONTACTS_TURN_MS = 10_000;

export interface StoreSendOptions {
  redis: Redis;
  realtime: RealtimeSink;
  /** HKDF info `stores/v1`. */
  cipher: AuthCipher;
  store: StoreClientOptions;
  prefix?: string | undefined;
  everyMs?: number;
  turnMs?: number;
  /** A store that has to wait, by code. */
  onHold?: ((storeId: string, code: string) => void) | undefined;
  onError?: ((storeId: string, err: unknown) => void) | undefined;
}

export interface StoreSendResult {
  sent: number;
  refused: number;
  failed: number;
}

async function serveStore(
  db: Db,
  ref: StoreRef,
  o: StoreSendOptions,
  total: StoreSendResult,
): Promise<void> {
  const inTenant = <T>(fn: (tx: Tx) => Promise<T>) =>
    withTenant(db, { agencyId: ref.agencyId, companyIds: [ref.companyId] }, fn);
  const tell = (ch: DealChanged) =>
    // stored already: a lost event only delays what the screen shows
    o
      .realtime({
        agencyId: ch.agencyId,
        companyId: ch.companyId,
        kind: 'deal',
        ...(ch.dealId ? { dealId: ch.dealId } : {}),
        ...(ch.contactId ? { contactId: ch.contactId } : {}),
      })
      .catch(() => undefined);
  const changed = (dealId?: string) =>
    tell({
      agencyId: ref.agencyId,
      companyId: ref.companyId,
      ...(dealId ? { dealId } : {}),
    });

  const store = await inTenant((tx) => storeForSweep(tx, o.cipher, ref.storeId));
  if (!store) return;
  const hold = async (code: string, t?: SaleTicket | ContactTicket | MessageTicket) => {
    await inTenant((tx) => holdStore(tx, store, code, t));
    o.onHold?.(store.id, code);
    await changed();
  };
  if (store.panelMoved) {
    // busy contacts only delay it to the next sweep: the sales go on
    await inTenant((tx) => applyPanel(tx, store.id, store.companyId)).catch((err) =>
      o.onError?.(store.id, err),
    );
  }
  const access = secretsOf(store);
  if (!access) return hold('key_unreadable');
  // which store this is comes before anything is told to it (criterion 13)
  const info = await readStoreInfo(access, o.store);
  if (!info.ok) return hold(info.code);
  await inTenant((tx) => saveStoreLimits(tx, store, info.info));

  const until = Date.now() + (o.turnMs ?? STORE_TURN_MS);
  let failures = 0;
  let answered = false;
  let contacts = 0;
  let contactsUntil = 0;
  let contactFailures = 0;
  let contactsAnswered = false;
  let somethingTold = false;
  const waitContacts = async (code: string) => {
    await inTenant((tx) => holdContacts(tx, store, code));
    o.onHold?.(store.id, code);
    return false;
  };
  // what happened to a message is written with its result (73-store-check criterion 12)
  const contactFailed = (t: ContactTicket, r: SendFailed) =>
    inTenant(async (tx) => {
      await failContact(tx, t, r);
      await noteSent(tx, ref, sentContact(t), r);
    });
  const saleFailed = (t: SaleTicket, r: SendFailed) =>
    inTenant(async (tx) => {
      await failSale(tx, t, r);
      await noteSent(tx, ref, sentSale(t), r);
    });
  /** One contact; false when the contacts of this store are over for this sweep. */
  const oneContact = async (): Promise<boolean> => {
    const t = await inTenant((tx) => claimContact(tx, store));
    if (!t) return false;
    if (t === 'busy') return true;
    somethingTold = true;
    const r = await sendContactEvent(access, t.messageId, t.event, o.store);
    if (r.ok) {
      total.sent += 1;
      contactFailures = 0;
      // apart: who changes the store locks it before its contacts
      await inTenant(async (tx) => {
        await settleContact(tx, t);
        await noteSent(tx, ref, sentContact(t), r);
      });
      if (!contactsAnswered) await inTenant((tx) => releaseContacts(tx, store.id));
      if (!answered) await inTenant((tx) => releaseStore(tx, store.id));
      contactsAnswered = true;
      answered = true;
      return true;
    }
    if (r.refused) {
      total.refused += 1;
      contactFailures = 0;
      await contactFailed(t, r);
      return true;
    }
    total.failed += 1;
    // too many at once is a matter of the contacts, a wrong secret is one of the whole store
    const tooMany = r.code === 'rate_limited';
    if (r.store && !tooMany) {
      await hold(r.code, t);
      return false;
    }
    await contactFailed(t, r);
    contactFailures += 1;
    return tooMany || contactFailures === 2 ? waitContacts(r.code) : true;
  };
  let results = 0;
  let resultFailures = 0;
  /** What became of one message; `over` when no other is due, `held` when the store itself failed. */
  const oneMessage = async (): Promise<'next' | 'over' | 'held'> => {
    const t = await inTenant((tx) => claimStoreMessage(tx, store));
    if (!t) return 'over';
    somethingTold = true;
    const r = await sendContactEvent(access, t.messageId, t.event, o.store);
    if (r.ok) {
      total.sent += 1;
      await inTenant(async (tx) => {
        await settleStoreMessage(tx, t);
        await noteSent(tx, ref, sentMessage(t), r);
      });
      if (!answered) await inTenant((tx) => releaseStore(tx, store.id));
      answered = true;
      resultFailures = 0;
      return 'next';
    }
    // too many at once is a matter of these: the sales go on
    const tooMany = !r.refused && r.code === 'rate_limited';
    if (!r.refused && r.store && !tooMany) {
      total.failed += 1;
      await hold(r.code, t);
      return 'held';
    }
    total[r.refused ? 'refused' : 'failed'] += 1;
    await inTenant(async (tx) => {
      await failStoreMessage(tx, t, r);
      await noteSent(tx, ref, sentMessage(t), r);
    });
    // one that fails waits alone; two in a row are no matter of them, and the rest waits for the next look
    resultFailures = r.refused ? 0 : resultFailures + 1;
    return tooMany || resultFailures === 2 ? 'over' : 'next';
  };
  while (Date.now() < until) {
    const t = await inTenant((tx) => claimSale(tx, store));
    if (!t) {
      if (results < MESSAGES_A_SWEEP) {
        const r = await oneMessage();
        if (r === 'held') return;
        results = r === 'over' ? MESSAGES_A_SWEEP : results + 1;
        continue;
      }
      // sales first, also one won while the contacts of a first batch go (72 criterion 11)
      contactsUntil ||= Date.now() + CONTACTS_TURN_MS;
      if (contacts === CONTACTS_A_SWEEP || Date.now() >= contactsUntil) break;
      contacts += 1;
      if (await oneContact()) continue;
      break;
    }
    const askedAt = new Date();
    const r = await sendSaleEvent(access, t.messageId, t.event, o.store);
    if (r.ok) {
      total.sent += 1;
      const ch = await inTenant(async (tx) => {
        const answer = { dealId: t.dealId, sent: t, sale: r.sale, askedAt };
        const applied = await applySaleAnswer(tx, o.cipher, answer);
        await noteSent(tx, ref, sentSale(t), r);
        return applied;
      });
      if (ch) await tell(ch);
    } else if (r.refused) {
      total.refused += 1;
      await saleFailed(t, r);
      await changed(t.dealId);
    } else {
      total.failed += 1;
      if (r.store) return hold(r.code, t);
      failures += 1;
      await saleFailed(t, r);
      await changed(t.dealId);
      // one bad sale waits alone; two in a row of a sweep are the store's problem (criterion 14)
      if (failures === 2) return hold(r.code);
      continue;
    }
    if (!answered) await inTenant((tx) => releaseStore(tx, store.id));
    answered = true;
  }
  if (somethingTold) await changed();
}

const sentSale = ({ dealId, version, messageId, event }: SaleTicket): SentMessage => ({
  type: event.type,
  recordId: dealId,
  version,
  messageId,
});
const sentContact = ({ contactId, version, messageId, event }: ContactTicket): SentMessage => ({
  type: event.type,
  recordId: contactId,
  version,
  messageId,
});

const sentMessage = ({ id, version, messageId, event }: MessageTicket): SentMessage => ({
  type: event.type,
  recordId: id,
  version,
  messageId,
});

function secretsOf(s: StoreToSend) {
  const { baseUrl, readKey, sendSecret } = s;
  return readKey !== null && sendSecret !== null ? { baseUrl, readKey, sendSecret } : null;
}

/** One sweep over every store with something due (criteria 11-16). */
export async function processStoreSend(
  db: Db,
  data: unknown,
  o: StoreSendOptions,
): Promise<StoreSendResult> {
  if (!storeSendSchema.safeParse(data).success) {
    throw new UnrecoverableError('invalid store.send payload');
  }
  const total: StoreSendResult = { sent: 0, refused: 0, failed: 0 };
  // a message whose send was lost: it is told as any other end, in a later sweep
  const expired = await expireStoreMessages(db).catch((err) => {
    o.onError?.('', err);
    return [];
  });
  for (const ch of expired) await o.realtime({ ...ch, kind: 'message' }).catch(() => undefined);
  const queue = await storesToSend(db);
  const serve = async () => {
    for (let ref = queue.shift(); ref; ref = queue.shift()) {
      try {
        await serveStore(db, ref, o, total);
      } catch (err) {
        // the lease ends and the next sweep tries again; the other stores go on
        total.failed += 1;
        o.onError?.(ref.storeId, err);
      }
    }
  };
  await Promise.all(Array.from({ length: STORES_AT_ONCE }, serve));
  return total;
}

export async function startStoreSendWorker(
  db: Db,
  o: StoreSendOptions,
): Promise<Worker<unknown, StoreSendResult>> {
  await scheduleStoreSend(o.redis, o);
  return new Worker<unknown, StoreSendResult>(
    STORE_SEND_QUEUE,
    (job: Job) => processStoreSend(db, job.data, o),
    { connection: o.redis.duplicate(), prefix: o.prefix, concurrency: 1 },
  );
}

import { createHmac, timingSafeEqual } from 'node:crypto';
import { type HttpAnswer, sendHttp } from '@superbaileys/ai';
import {
  failureOf,
  read,
  readStoreInfo,
  STORE_ANSWER_MAX,
  type StoreAccess,
  type StoreClientOptions,
  type StoreFailure,
} from './client.js';
import {
  type ContactEvent,
  contactEventAnswerSchema,
  isLink,
  type MessageEvent,
  refusalSchema,
  type SaleEvent,
  type StoreSale,
  saleEventAnswerSchema,
  storeSaleSchema,
} from './contract.js';

// Telling a store about a sale (70-store-sale-link, docs/store-contract.md): one signed message, and
// what its answer means for the queue. Nothing here logs; the link leaves only in the result.

/** `v1,<base64>` of Standard Webhooks 1.0.0: HMAC-SHA256 of `id.timestamp.body`. */
export function signMessage(
  secret: string,
  id: string,
  timestamp: number,
  body: string | Buffer,
): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const mac = createHmac('sha256', key).update(`${id}.${timestamp}.`).update(body);
  return `v1,${mac.digest('base64')}`;
}

/** How far the clock of a message may be, both ways. */
export const SIGNATURE_TOLERANCE_S = 5 * 60;

export interface MessageHeaders {
  id: string;
  /** Seconds, as sent. */
  timestamp: string;
  /** One or more, separated by spaces: the secret may be changing. */
  signature: string;
}

/** Whether whoever has the secret signed these exact bytes, now (71-store-orders criterion 1). */
export function verifyMessage(
  secret: string,
  h: MessageHeaders,
  body: Buffer | string,
  nowMs: number,
): boolean {
  if (!h.id || !/^\d{1,12}$/.test(h.timestamp)) return false;
  if (Math.abs(nowMs / 1000 - Number(h.timestamp)) > SIGNATURE_TOLERANCE_S) return false;
  const want = Buffer.from(signMessage(secret, h.id, Number(h.timestamp), body));
  return h.signature.split(' ').some((s) => {
    const got = Buffer.from(s);
    return got.length === want.length && timingSafeEqual(got, want);
  });
}

export type SaleSendFailure = StoreFailure | 'bad_signature' | 'rate_limited';

/** A message the store did not take. */
export type SendFailed =
  /** Never repeated: a change makes a new version (criterion 15). */
  | { ok: false; refused: true; code: 'invalid' | 'message_too_large'; field: string | null }
  /** Repeated later; `store` when it is no matter of this message (criterion 14). */
  | { ok: false; refused: false; code: SaleSendFailure; store: boolean };
export type SaleSent = { ok: true; applied: boolean; sale: StoreSale | null } | SendFailed;
export type ContactSent = { ok: true; applied: boolean } | SendFailed;

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** A sale of the store that is the one asked for, with a link that may be shown. */
function saleOf(sale: StoreSale, id: string, o: StoreClientOptions): StoreSale | null {
  if (sale.id !== id) return null;
  return sale.link !== null && !isLink(sale.link, o.simHosts ?? []) ? null : sale;
}

function failed(a: HttpAnswer): SendFailed {
  const again = (code: SaleSendFailure, store = false): SendFailed => ({
    ok: false,
    refused: false,
    code,
    store,
  });
  if (a.code) return again(failureOf(a));
  if (a.status === 400) {
    const parsed = refusalSchema.safeParse(parseJson(a.text));
    const field = (parsed.success && parsed.data.field) || null;
    return { ok: false, refused: true, code: 'invalid', field };
  }
  if (a.status === 413) {
    return { ok: false, refused: true, code: 'message_too_large', field: null };
  }
  if (a.status === 401 || a.status === 403) return again('bad_signature', true);
  if (a.status === 429) return again('rate_limited', true);
  return again(failureOf(a));
}

/** One signed message, its timestamp and signature of this attempt. Never throws for what the store does. */
function post(
  store: { baseUrl: string; sendSecret: string },
  messageId: string,
  event: SaleEvent | ContactEvent | MessageEvent,
  o: StoreClientOptions,
  now: Date,
): Promise<HttpAnswer> {
  const body = JSON.stringify({ type: event.type, timestamp: now.toISOString(), data: event.data });
  const timestamp = Math.floor(now.getTime() / 1000);
  return sendHttp(
    {
      method: 'POST',
      url: `${store.baseUrl}/events`,
      headers: [
        { name: 'webhook-id', value: messageId },
        { name: 'webhook-timestamp', value: String(timestamp) },
        {
          name: 'webhook-signature',
          value: signMessage(store.sendSecret, messageId, timestamp, body),
        },
      ],
      body,
    },
    null,
    {
      privateHosts: [],
      testHosts: o.simHosts ?? [],
      maxBytes: STORE_ANSWER_MAX,
      ...(o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}),
    },
  );
}

const INVALID: SendFailed = { ok: false, refused: false, code: 'invalid_answer', store: false };

/** Sends one event (criteria 11-15). */
export async function sendSaleEvent(
  store: { baseUrl: string; sendSecret: string },
  messageId: string,
  event: SaleEvent,
  o: StoreClientOptions,
  now = new Date(),
): Promise<SaleSent> {
  const answer = await post(store, messageId, event, o, now);
  if (!answer.ok) return failed(answer);
  const parsed = saleEventAnswerSchema.safeParse(parseJson(answer.text));
  if (!parsed.success) return INVALID;
  const { applied, sale } = parsed.data;
  // a store that never heard of a lost sale has nothing to say of it
  if (!sale) return event.type === 'sale.lost' ? { ok: true, applied, sale: null } : INVALID;
  const good = saleOf(sale, event.data.id, o);
  // an older version is an answer only while the new one waits for a payment
  if (!good || (good.version < event.data.version && !good.pending)) return INVALID;
  return { ok: true, applied, sale: good };
}

/**
 * Tells the store about somebody who bought (72-store-contacts S3), or what became of a message it asked
 * for (78-store-messages).
 */
export async function sendContactEvent(
  store: { baseUrl: string; sendSecret: string },
  messageId: string,
  event: ContactEvent | MessageEvent,
  o: StoreClientOptions,
  now = new Date(),
): Promise<ContactSent> {
  const answer = await post(store, messageId, event, o, now);
  if (!answer.ok) return failed(answer);
  const parsed = contactEventAnswerSchema.safeParse(parseJson(answer.text));
  return parsed.success ? { ok: true, applied: parsed.data.applied } : INVALID;
}

/** The sale as the store has it now (criterion 21). */
export async function readSale(
  store: StoreAccess,
  id: string,
  o: StoreClientOptions,
): Promise<{ ok: true; sale: StoreSale } | { ok: false; code: StoreFailure }> {
  const [info, got] = await Promise.all([
    readStoreInfo(store, o),
    read(store, `/sales/${encodeURIComponent(id)}`, storeSaleSchema, o),
  ]);
  // its prices may change the deal's value: only of a store this install may talk to
  if (!info.ok) return info;
  if (!got.ok) return got;
  const sale = saleOf(got.data, id, o);
  return sale ? { ok: true, sale } : { ok: false, code: 'invalid_answer' };
}

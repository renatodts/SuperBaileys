import { createHmac } from 'node:crypto';
import { type HttpAnswer, sendHttp } from '@superbaileys/ai';
import {
  failureOf,
  read,
  STORE_ANSWER_MAX,
  type StoreAccess,
  type StoreClientOptions,
  type StoreFailure,
} from './client.js';
import {
  refusalSchema,
  type SaleEvent,
  type StoreSale,
  saleEventAnswerSchema,
  storeSaleSchema,
} from './contract.js';

// Telling a store about a sale (70-store-sale-link, docs/store-contract.md): one signed message, and
// what its answer means for the queue. Nothing here logs; the link leaves only in the result.

/** `v1,<base64>` of Standard Webhooks 1.0.0: HMAC-SHA256 of `id.timestamp.body`. */
export function signMessage(secret: string, id: string, timestamp: number, body: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const mac = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`);
  return `v1,${mac.digest('base64')}`;
}

export type SaleSendFailure = StoreFailure | 'bad_signature' | 'rate_limited';

export type SaleSent =
  | { ok: true; applied: boolean; sale: StoreSale | null }
  /** Never repeated: a change of the sale makes a new version (criterion 15). */
  | { ok: false; refused: true; code: 'invalid' | 'message_too_large'; field: string | null }
  /** Repeated later; `store` when it is no matter of this sale (criterion 14). */
  | { ok: false; refused: false; code: SaleSendFailure; store: boolean };

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** `https`, or `http` of a simulated store: the panel opens it and a customer receives it. */
function isLink(link: string, simHosts: readonly string[]): boolean {
  if (/[\s\p{C}]/u.test(link) || !URL.canParse(link)) return false;
  const url = new URL(link);
  if (url.username || url.password) return false;
  return url.protocol === 'https:' || (url.protocol === 'http:' && simHosts.includes(url.hostname));
}

/** A sale of the store that is the one asked for, with a link that may be shown. */
function saleOf(sale: StoreSale, id: string, o: StoreClientOptions): StoreSale | null {
  if (sale.id !== id) return null;
  return sale.link !== null && !isLink(sale.link, o.simHosts ?? []) ? null : sale;
}

function failed(a: HttpAnswer): SaleSent {
  const again = (code: SaleSendFailure, store = false): SaleSent => ({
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

/** Sends one event (criteria 11-15). Never throws for what the store does. */
export async function sendSaleEvent(
  store: { baseUrl: string; sendSecret: string },
  messageId: string,
  event: SaleEvent,
  o: StoreClientOptions,
  now = new Date(),
): Promise<SaleSent> {
  const body = JSON.stringify({ type: event.type, timestamp: now.toISOString(), data: event.data });
  const timestamp = Math.floor(now.getTime() / 1000);
  const answer = await sendHttp(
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
  if (!answer.ok) return failed(answer);
  const invalid: SaleSent = { ok: false, refused: false, code: 'invalid_answer', store: false };
  const parsed = saleEventAnswerSchema.safeParse(parseJson(answer.text));
  if (!parsed.success) return invalid;
  const { applied, sale } = parsed.data;
  // a store that never heard of a lost sale has nothing to say of it
  if (!sale) return event.type === 'sale.lost' ? { ok: true, applied, sale: null } : invalid;
  const good = saleOf(sale, event.data.id, o);
  // an older version is an answer only while the new one waits for a payment
  if (!good || (good.version < event.data.version && !good.pending)) return invalid;
  return { ok: true, applied, sale: good };
}

/** The sale as the store has it now (criterion 21). */
export async function readSale(
  store: StoreAccess,
  id: string,
  o: StoreClientOptions,
): Promise<{ ok: true; sale: StoreSale } | { ok: false; code: StoreFailure }> {
  const got = await read(store, `/sales/${encodeURIComponent(id)}`, storeSaleSchema, o);
  if (!got.ok) return got;
  const sale = saleOf(got.data, id, o);
  return sale ? { ok: true, sale } : { ok: false, code: 'invalid_answer' };
}

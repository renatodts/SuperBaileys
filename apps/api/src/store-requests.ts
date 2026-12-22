import { randomUUID } from 'node:crypto';
import {
  answeredMessage,
  InboxError,
  phoneKey,
  type RequestedMessage,
  requestMessage,
  type StoreMessage,
  type StoreMessageSend,
  type StoreToReceive,
  storeMessageState,
  type Tx,
} from '@superbaileys/db';
import { askLookup, enqueueSend, takeQuestion } from '@superbaileys/shared';
import type { MessageState, StoreRequest } from '@superbaileys/store';
import type { Redis } from 'ioredis';

// What the store's panel asks (78-store-messages, AD-098): the time a request has, WhatsApp's part and the
// words of a refusal. Rules live in `@superbaileys/db`. A text, a link or a phone is never logged.

/** The store waits 15 seconds: every step gets what is left of these. */
const ANSWER_BY_MS = 10_500;
/** Nothing is written after this, so that what is written can still be answered. */
const WRITE_BY_MS = 8_000;
const LOOKUP_MS = 6_000;
const LOCK_MS = 1_500;
const POLL_MS = 250;
/** Redis may be gone: the message is stored, and the answer does not wait for it. */
const ENQUEUE_MS = 1_500;

/** What whoever clicked in the store reads: it is a Brazilian panel, by the contract. */
export const REQUEST_MESSAGES: Record<string, string> = {
  invalid: 'O pedido veio com um campo inválido.',
  no_whatsapp: 'Este contato não tem um número de WhatsApp.',
  not_on_whatsapp: 'Este número não está no WhatsApp.',
  lookup_limit:
    'O limite de números novos consultados hoje no WhatsApp acabou. Tente de novo amanhã.',
  test_number_only: 'Na loja de testes, só os números da lista de teste recebem mensagens.',
  expired:
    'O pedido passou de 10 minutos e a mensagem não foi enviada. Clique de novo para enviar.',
};

export interface StoreRequestContext {
  redis: Redis;
  queuePrefix?: string | undefined;
  test: boolean;
  inTenant: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  store: StoreToReceive;
  companyId: string;
  agencyId: string;
  /** When the request arrived, by `Date.now()`. */
  arrivedAt: number;
  /** Tests only: a shorter wait for WhatsApp. */
  answerByMs?: number | undefined;
  onError: (code: string) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Writes the message, or finds it; everything that refuses it comes from here (criteria 1-6). */
export async function writeRequested(
  c: StoreRequestContext,
  request: StoreRequest,
): Promise<Extract<RequestedMessage, { kind: 'done' }>> {
  const left = () => c.arrivedAt + WRITE_BY_MS - Date.now();
  const attempt = (answer?: Parameters<typeof requestMessage>[3]['answer']) => {
    if (left() <= 0) throw new InboxError(503, 'busy');
    const lockMs = Math.max(50, Math.min(LOCK_MS, left()));
    return c.inTenant((tx) =>
      requestMessage(tx, c.store, request, { test: c.test, lockMs, answer }),
    );
  };
  const first = await attempt();
  if (first.kind === 'done') return first;
  const { numberId, phone } = first;
  if (!(await takeQuestion(c.redis, 'lookup', numberId, phoneKey(phone)))) {
    throw new InboxError(422, 'lookup_limit');
  }
  const { agencyId, companyId } = c;
  const waitMs = Math.min(LOOKUP_MS, Math.max(0, left() - LOCK_MS));
  const found = await askLookup(
    c.redis,
    { numberId, agencyId, companyId, askId: randomUUID(), phone },
    { prefix: c.queuePrefix, waitMs },
  );
  if (!found || 'failed' in found) throw new InboxError(503, 'lookup_failed');
  const second = await attempt({ numberId, phone, found });
  // another number took the conversation meanwhile
  if (second.kind !== 'done') throw new InboxError(503, 'busy');
  return second;
}

/**
 * Sends what was written and waits for what became of it. It never throws: the message exists, and the
 * store must not hear that it does not.
 */
export async function sendRequested(
  c: StoreRequestContext,
  message: StoreMessage,
  send: StoreMessageSend | null,
): Promise<MessageState> {
  let state: MessageState & { version: number } = message;
  try {
    if (send) {
      // a job of the same message that still waits is kept, and this one dropped (AD-011)
      const queued = enqueueSend(c.redis, send, c.queuePrefix ? { prefix: c.queuePrefix } : {});
      queued.catch(() => c.onError('send_not_queued'));
      await Promise.race([queued, sleep(ENQUEUE_MS)]);
    }
    const until = c.arrivedAt + (c.answerByMs ?? ANSWER_BY_MS);
    while (state.status === 'queued' && send && Date.now() < until) {
      await sleep(POLL_MS);
      state = (await c.inTenant((tx) => storeMessageState(tx, message.id))) ?? state;
    }
    if (state.status !== 'queued') {
      await c.inTenant((tx) => answeredMessage(tx, message.id, state.version));
    }
  } catch {
    c.onError('state_not_read');
  }
  return { status: state.status, error: state.error };
}

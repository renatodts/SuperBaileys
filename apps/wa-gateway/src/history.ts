import {
  isGroupJid,
  WA_HISTORY_KEYS,
  WA_HISTORY_PAGE,
  type WaHistoryAnchor,
  type WaHistoryBatch,
  type WaHistoryFetch,
  type WaInbound,
} from '@superbaileys/shared';
import type { WAMessage } from 'baileys';
import type { Redis } from 'ioredis';
import { bareJid, type NumberContext, type SelfIds, toInbound } from './normalize.js';

/**
 * History sync on the gateway side (26-history-sync, AD-045): how a `messaging-history.set` is
 * split into batches, how an on-demand answer is matched, and the per-number pacing in Redis.
 */

export interface HistoryOptions {
  /** Messages kept per chat from a pushed history set (criterion 1). */
  perChat: number;
  /** Least time between two requests of one number (criterion 12). */
  intervalMs: number;
  /** Most requests of one number in a rolling hour (criterion 13). */
  perHour: number;
  /** How long a request waits for its answer (criterion 15). */
  timeoutMs: number;
  /** Delay before a request cut by a teardown runs again (47-history-teardown). */
  handBackMs: number;
}

export const DEFAULT_HISTORY_OPTIONS: HistoryOptions = {
  perChat: 30,
  intervalMs: 15_000,
  perHour: 40,
  timeoutMs: 45_000,
  handBackMs: 5_000,
};

/** The chat record Baileys sends beside the messages (only the fields used here). */
export interface HistoryChat {
  id?: string | null;
  pnJid?: string | null;
  lidJid?: string | null;
}

export interface ChatHistory {
  chatJid: string;
  /** Every raw item of the chat in the set, storable or not, newest first. */
  raw: WAMessage[];
  /** What `toInbound` accepts, newest first, with the chat's other form as `chatJidAlt`. */
  events: WaInbound[];
  /** Newest message time (s), for the order of chats. */
  newest: number;
}

const tsOf = (m: WAMessage): number => {
  const t = m.messageTimestamp;
  if (typeof t === 'number') return t;
  if (t && typeof (t as { toNumber?: () => number }).toNumber === 'function')
    return (t as { toNumber: () => number }).toNumber();
  return Number(t ?? 0);
};

/**
 * The other form of a one-to-one chat from its history record (criterion 4), else the phone
 * Baileys knows for its LID (68-contact-names criterion 5).
 */
function altOf(
  chatJid: string,
  chat: HistoryChat | undefined,
  phones: Map<string, string>,
): string | undefined {
  if (chatJid.endsWith('@g.us')) return undefined;
  const pn = bareJid(chat?.pnJid ?? undefined) ?? phones.get(chatJid);
  const lid = bareJid(chat?.lidJid ?? undefined);
  if (chatJid.endsWith('@lid')) return pn ?? undefined;
  return lid ?? undefined;
}

/**
 * Groups a history set by chat, whatever its `syncType` (criterion 1, break C1): Baileys may merge
 * a whole first sync into one set labelled with its last chunk's type. Chats come newest first.
 */
export function chatsOf(
  ctx: NumberContext,
  messages: WAMessage[],
  chats: HistoryChat[],
  now: Date,
  self?: SelfIds,
  phones: Map<string, string> = new Map(),
): ChatHistory[] {
  const records = new Map<string, HistoryChat>();
  for (const c of chats) if (c.id) records.set(c.id, c);
  const by = new Map<string, WAMessage[]>();
  for (const m of messages) {
    const jid = m.key?.remoteJid;
    if (!jid) continue;
    const list = by.get(jid) ?? [];
    list.push(m);
    by.set(jid, list);
  }
  const out: ChatHistory[] = [];
  for (const [chatJid, list] of by) {
    const raw = [...list].sort((a, b) => tsOf(b) - tsOf(a));
    const alt = altOf(chatJid, records.get(chatJid), phones);
    const events: WaInbound[] = [];
    for (const m of raw) {
      const e = toInbound(ctx, m, 'append', now, self);
      if (!e) continue;
      if (alt && !e.chatJidAlt) e.chatJidAlt = alt;
      events.push(e);
    }
    out.push({ chatJid, raw, events, newest: raw[0] ? tsOf(raw[0]) : 0 });
  }
  return out.sort((a, b) => b.newest - a.newest);
}

/** Splits a chat's events into batches of at most one page, oldest batch first. */
export function batchesOf(
  ctx: NumberContext,
  chatJid: string,
  events: WaInbound[],
  now: Date,
  answer?: Pick<WaHistoryBatch, 'conversationId' | 'outcome' | 'oldest'>,
): WaHistoryBatch[] {
  const oldestFirst = [...events].reverse();
  const out: WaHistoryBatch[] = [];
  for (let i = 0; i < oldestFirst.length; i += WA_HISTORY_PAGE) {
    out.push({
      type: 'wa.history.batch',
      ...ctx,
      at: now.toISOString(),
      chatJid,
      messages: oldestFirst.slice(i, i + WA_HISTORY_PAGE),
    });
  }
  // The answer travels on the last batch, after every message of it is stored (criterion 18).
  if (answer) {
    const last = out[out.length - 1];
    if (last) Object.assign(last, answer);
    else
      out.push({
        type: 'wa.history.batch',
        ...ctx,
        at: now.toISOString(),
        chatJid,
        messages: [],
        ...answer,
      });
  }
  return out;
}

/**
 * What an on-demand answer means for its request (criterion 18): the raw items older than the
 * anchor (none -> `empty`), the oldest of them as the next anchor, and the storable ones.
 */
export function answerOf(
  chat: ChatHistory,
  anchor: WaHistoryAnchor,
): { outcome: 'received' | 'empty'; oldest?: WaHistoryAnchor; events: WaInbound[] } {
  const anchorS = Math.floor(anchor.timestampMs / 1000);
  const older = chat.raw.filter((m) => m.key?.id !== anchor.waMessageId && tsOf(m) <= anchorS);
  const last = older[older.length - 1];
  if (!last?.key?.id) return { outcome: 'empty', events: [] };
  const ids = new Set(older.map((m) => m.key?.id));
  return {
    outcome: 'received',
    oldest: { waMessageId: last.key.id, fromMe: !!last.key.fromMe, timestampMs: tsOf(last) * 1000 },
    events: chat.events.filter((e) => ids.has(e.waMessageId)),
  };
}

/** The jids an answer for this request may come under (criterion 18). */
export const requestJids = (f: Pick<WaHistoryFetch, 'chatJid' | 'chatJidAlt'>): string[] =>
  f.chatJidAlt ? [f.chatJid, f.chatJidAlt] : [f.chatJid];

/** Forms of a request already asked before a cut handed its job back (47-history-teardown). */
export function askedOf(data: unknown): 0 | 1 | 2 {
  const n = (data as { asked?: unknown } | null)?.asked;
  return n === 1 || n === 2 ? n : 0;
}

/** Waiting on-demand requests of one session, by every jid their answer may come under. */
export class PendingAnswers {
  private readonly waiting = new Map<string, (chat: ChatHistory | null) => void>();

  /** Resolves with the answer, or null after `timeoutMs` or a `cancel` (criterion 15). */
  wait(jids: string[], timeoutMs: number): Promise<ChatHistory | null> {
    return new Promise((resolve) => {
      const done = (chat: ChatHistory | null) => {
        clearTimeout(timer);
        for (const j of jids) if (this.waiting.get(j) === done) this.waiting.delete(j);
        resolve(chat);
      };
      const timer = setTimeout(() => done(null), Math.max(0, timeoutMs));
      timer.unref?.();
      for (const j of jids) this.waiting.set(j, done);
    });
  }

  /** Hands a chat of a history set to its waiting request; false when none waits. */
  take(chat: ChatHistory): boolean {
    const done = this.waiting.get(chat.chatJid);
    if (!done) return false;
    done(chat);
    return true;
  }

  /** Ends the waits on these jids with no answer. */
  cancel(jids: string[]): void {
    for (const j of jids) this.waiting.get(j)?.(null);
  }

  /** Ends every wait with no answer (session teardown). */
  clear(): void {
    for (const done of [...this.waiting.values()]) done(null);
    this.waiting.clear();
  }
}

/**
 * The per-number request budget in Redis (criteria 12, 13), so a restart or a lock move keeps it.
 * `waitMs` says how long the next request must wait; `record` spends one.
 */
export class HistoryPacer {
  constructor(
    private readonly redis: Redis,
    private readonly options: Pick<HistoryOptions, 'intervalMs' | 'perHour'>,
  ) {}

  /** Milliseconds until a request of `source` may go out (0 = now). */
  async waitMs(
    numberId: string,
    source: WaHistoryFetch['source'],
    now = Date.now(),
  ): Promise<number> {
    return (await this.wait(numberId, source, now)).ms;
  }

  /**
   * The same wait as `waitMs`, and why (28-history-progress criterion 9): `capped` when the hourly
   * cap of `source` set it, with that `cap`; otherwise the interval between requests.
   */
  async wait(
    numberId: string,
    source: WaHistoryFetch['source'],
    now = Date.now(),
  ): Promise<{ ms: number; capped: boolean; cap: number }> {
    const key = WA_HISTORY_KEYS.requests(numberId);
    const hour = 3_600_000;
    await this.redis.zremrangebyscore(key, 0, now - hour);
    const times = (await this.redis.zrange(key, 0, -1, 'WITHSCORES'))
      .filter((_, i) => i % 2 === 1)
      .map(Number)
      .sort((a, b) => a - b);
    // The admin button may spend at most half the hourly budget (criterion 13).
    const cap = source === 'admin' ? Math.floor(this.options.perHour / 2) : this.options.perHour;
    let capWait = 0;
    if (times.length >= cap) {
      const freeing = times[times.length - cap];
      capWait = Math.max(0, (freeing ?? now) + hour - now);
    }
    const last = times[times.length - 1];
    const intervalWait = last !== undefined ? Math.max(0, last + this.options.intervalMs - now) : 0;
    const ms = Math.max(capWait, intervalWait);
    return { ms, capped: capWait > 0 && capWait >= intervalWait, cap };
  }

  async record(numberId: string, now = Date.now()): Promise<void> {
    const key = WA_HISTORY_KEYS.requests(numberId);
    await this.redis.zadd(key, now, `${now}-${Math.random().toString(36).slice(2, 8)}`);
    await this.redis.pexpire(key, 3_600_000 + this.options.intervalMs);
  }
}

/**
 * What a history request log line may say (AD-006): ids, the jid form and the anchor's age,
 * never a phone number or a jid.
 */
export function historyRequestLog(
  f: Pick<WaHistoryFetch, 'conversationId' | 'source' | 'chatJidAlt' | 'anchor'>,
  jid: string,
  now = Date.now(),
): Record<string, unknown> {
  return {
    conversationId: f.conversationId,
    source: f.source,
    form: jid.endsWith('@g.us') ? 'group' : jid.endsWith('@lid') ? 'lid' : 'pn',
    hasAlt: !!f.chatJidAlt,
    anchorFromMe: f.anchor.fromMe,
    anchorAgeDays: Math.floor((now - f.anchor.timestampMs) / 86_400_000),
  };
}

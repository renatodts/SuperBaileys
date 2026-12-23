import type { WaHistoryAnchor, WaHistoryBatch, WaHistoryFetch } from '@superbaileys/shared';
import { and, asc, desc, eq, gte, inArray, isNotNull, or, sql } from 'drizzle-orm';
import type { Db, Tx } from './client.js';
import { type Changed, InboxError, ingestInboundTx } from './inbox.js';
import type { PersonKeys } from './person-keys.js';
import { keptSince } from './retention.js';
import { contacts, conversations, messages, waGroups, waNumbers } from './schema.js';
import { withTenant } from './tenant.js';

/**
 * Gradual WhatsApp history sync (26-history-sync, AD-045): the state of a conversation's
 * older-history request, the anchor it asks from, and how a batch from the gateway is stored.
 */

export type HistoryState = 'idle' | 'requested' | 'failed' | 'exhausted';

/** A request older than this reads as failed: it may still be waiting for the hourly cap (criterion 20). */
export const HISTORY_REQUEST_STALE_MS = 60 * 60 * 1000;
/** "Nothing older" is believed this long, then a new request may try again (criterion 20). */
export const HISTORY_EXHAUSTED_MS = 24 * 3600 * 1000;
/** The admin button's choices (criteria 23-25). */
export const HISTORY_SYNC_DAYS = [7, 30, 90] as const;
export const HISTORY_SYNC_MAX_CONVERSATIONS = 20;

export interface HistoryView {
  state: HistoryState;
  at: string | null;
}

/** The state a reader sees: a stale request is failed, an old "nothing older" is idle (criterion 20). */
export function historyStateOf(
  row: { historyState: string; historyAt: Date | null },
  now: Date,
): HistoryState {
  const state = row.historyState as HistoryState;
  const age = row.historyAt ? now.getTime() - row.historyAt.getTime() : Number.POSITIVE_INFINITY;
  if (state === 'requested' && age > HISTORY_REQUEST_STALE_MS) return 'failed';
  if (state === 'exhausted' && age > HISTORY_EXHAUSTED_MS) return 'idle';
  return state;
}

export function historyView(
  row: { historyState: string; historyAt: Date | null },
  now: Date,
): HistoryView {
  return { state: historyStateOf(row, now), at: row.historyAt?.toISOString() ?? null };
}

type Source = WaHistoryFetch['source'];
export type HistoryFetchInput = Omit<WaHistoryFetch, 'type' | 'at' | 'count'>;

export interface HistoryRequest {
  /** The job to queue after the commit; null when one is already waiting (criterion 14). */
  fetch: HistoryFetchInput | null;
  history: HistoryView;
}

const anchorOf = (v: unknown): WaHistoryAnchor | null => {
  const a = v as Partial<WaHistoryAnchor> | null;
  return a && typeof a.waMessageId === 'string' && typeof a.timestampMs === 'number'
    ? { waMessageId: a.waMessageId, fromMe: !!a.fromMe, timestampMs: a.timestampMs }
    : null;
};

/** The older of the oldest stored WhatsApp message and the oldest raw item seen (criterion 19). */
async function anchorFor(
  tx: Tx,
  conversationId: string,
  stored: unknown,
): Promise<WaHistoryAnchor | null> {
  const [oldest] = await tx
    .select({
      waMessageId: messages.waMessageId,
      direction: messages.direction,
      waTimestamp: messages.waTimestamp,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), isNotNull(messages.waMessageId)))
    .orderBy(asc(messages.createdAt), asc(messages.id))
    .limit(1);
  const fromRow: WaHistoryAnchor | null = oldest?.waMessageId
    ? {
        waMessageId: oldest.waMessageId,
        fromMe: oldest.direction === 'out',
        timestampMs: (oldest.waTimestamp ?? oldest.createdAt).getTime(),
      }
    : null;
  const fromRaw = anchorOf(stored);
  if (!fromRow) return fromRaw;
  if (!fromRaw) return fromRow;
  return fromRaw.timestampMs < fromRow.timestampMs ? fromRaw : fromRow;
}

/** The chat a request goes to, and its other form (criterion 18). */
async function chatOf(
  tx: Tx,
  c: { contactId: string | null; groupId: string | null },
): Promise<{ chatJid: string; chatJidAlt?: string } | null> {
  if (c.groupId) {
    const [g] = await tx
      .select({ jid: waGroups.jid })
      .from(waGroups)
      .where(eq(waGroups.id, c.groupId));
    return g ? { chatJid: g.jid } : null;
  }
  if (!c.contactId) return null;
  const [p] = await tx
    .select({ jid: contacts.jid, lid: contacts.lid })
    .from(contacts)
    .where(eq(contacts.id, c.contactId));
  const chatJid = p?.jid ?? p?.lid;
  if (!chatJid) return null;
  const alt = p?.jid && p.lid ? p.lid : undefined;
  return alt ? { chatJid, chatJidAlt: alt } : { chatJid };
}

/**
 * "Buscar mensagens anteriores" (criteria 14, 19): marks the conversation `requested` and returns
 * the job to queue. 404 when invisible, 409 `history_exhausted`, 409 `history_unavailable` (no
 * anchor, no chat, or the number is not connected). A fresh request already waiting is returned
 * as is, with no job.
 */
export async function requestHistory(
  tx: Tx,
  conversationId: string,
  source: Source,
  now = new Date(),
): Promise<HistoryRequest> {
  const [c] = await tx
    .select({
      id: conversations.id,
      agencyId: conversations.agencyId,
      companyId: conversations.companyId,
      numberId: conversations.waNumberId,
      contactId: conversations.contactId,
      groupId: conversations.groupId,
      historyState: conversations.historyState,
      historyAt: conversations.historyAt,
      historyAnchor: conversations.historyAnchor,
      numberStatus: waNumbers.status,
    })
    .from(conversations)
    .innerJoin(waNumbers, eq(waNumbers.id, conversations.waNumberId))
    .where(eq(conversations.id, conversationId))
    .for('update', { of: conversations });
  if (!c) throw new InboxError(404, 'not_found');
  const state = historyStateOf(c, now);
  if (state === 'exhausted') throw new InboxError(409, 'history_exhausted');
  if (state === 'requested') return { fetch: null, history: historyView(c, now) };
  if (c.numberStatus !== 'connected') throw new InboxError(409, 'history_unavailable');
  const anchor = await anchorFor(tx, c.id, c.historyAnchor);
  const chat = anchor ? await chatOf(tx, c) : null;
  if (!anchor || !chat) throw new InboxError(409, 'history_unavailable');
  await tx
    .update(conversations)
    .set({ historyState: 'requested', historyAt: now })
    .where(eq(conversations.id, c.id));
  return {
    fetch: {
      agencyId: c.agencyId,
      companyId: c.companyId,
      numberId: c.numberId,
      conversationId: c.id,
      ...chat,
      anchor,
      source,
    },
    history: { state: 'requested', at: now.toISOString() },
  };
}

/**
 * "Sincronizar histórico recente" (criterion 24): the number's conversations active within
 * `days`, newest first, up to `limit`, that still have something to ask, each requested as an
 * admin job. Skips fresh `exhausted` / `requested`, no anchor, and an anchor already older than
 * the period start.
 */
export async function pickHistoryConversations(
  tx: Tx,
  numberId: string,
  days: number,
  limit: number,
  now = new Date(),
): Promise<HistoryFetchInput[]> {
  const since = new Date(now.getTime() - days * 86_400_000);
  const rows = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.waNumberId, numberId), gte(conversations.lastMessageAt, since)))
    .orderBy(desc(conversations.lastMessageAt), desc(conversations.id))
    .limit(500);
  const out: HistoryFetchInput[] = [];
  for (const r of rows) {
    if (out.length >= limit) break;
    const [c] = await tx
      .select({
        historyState: conversations.historyState,
        historyAt: conversations.historyAt,
        historyAnchor: conversations.historyAnchor,
      })
      .from(conversations)
      .where(eq(conversations.id, r.id));
    if (!c) continue;
    const state = historyStateOf(c, now);
    if (state === 'exhausted' || state === 'requested') continue;
    const anchor = await anchorFor(tx, r.id, c.historyAnchor);
    if (!anchor || anchor.timestampMs < since.getTime()) continue;
    try {
      const req = await requestHistory(tx, r.id, 'admin', now);
      if (req.fetch) out.push(req.fetch);
    } catch (err) {
      if (err instanceof InboxError && err.status === 409) continue;
      throw err;
    }
  }
  return out;
}

/**
 * Stores one `wa.history.batch` (criteria 5-9, 15, 16, 18): every message in history mode, oldest
 * first; only customer messages after the business's last one in the batch may wake the
 * conversation. Then, for an on-demand answer, the request state and the anchor. Returns the
 * conversations it changed, for one realtime event each.
 */
export async function ingestHistoryBatch(
  appDb: Db,
  batch: WaHistoryBatch,
  options: { mediaMaxBytes?: number; now?: Date; personKeys?: PersonKeys | undefined } = {},
): Promise<Changed[]> {
  const now = options.now ?? new Date();
  const sorted = [...batch.messages].sort((a, b) => a.timestamp - b.timestamp);
  let lastMine = -1;
  sorted.forEach((m, i) => {
    if (m.fromMe) lastMine = i;
  });
  return withTenant(
    appDb,
    { agencyId: batch.agencyId, companyIds: [batch.companyId] },
    async (tx) => {
      const changed = new Map<string, Changed>();
      // Rows inserted per conversation: a repeat returns null (28-history-progress criteria 1, 2).
      const inserted = new Map<string, number>();
      // older than the company keeps (93-privacy criterion 25): it would be deleted tomorrow
      const since = await keptSince(tx, batch.companyId, now);
      const tooOld = (m: { timestamp: number }) => !!since && m.timestamp * 1000 < since.getTime();
      for (const [i, m] of sorted.entries()) {
        if (tooOld(m)) continue;
        const c = await ingestInboundTx(tx, m, {
          ...(options.mediaMaxBytes ? { mediaMaxBytes: options.mediaMaxBytes } : {}),
          personKeys: options.personKeys,
          history: { mayWake: i > lastMine, now },
        });
        if (c) {
          changed.set(c.conversationId, c);
          inserted.set(c.conversationId, (inserted.get(c.conversationId) ?? 0) + 1);
        }
      }
      await countHistory(tx, batch.numberId, inserted, now);
      if (batch.conversationId && batch.outcome) {
        const [c] = await tx
          .select({
            id: conversations.id,
            historyState: conversations.historyState,
            historyAnchor: conversations.historyAnchor,
          })
          .from(conversations)
          .where(eq(conversations.id, batch.conversationId))
          .for('update');
        if (c) {
          const next: HistoryState | null =
            batch.outcome === 'received'
              ? // there is only older after this
                sorted.some(tooOld)
                ? 'exhausted'
                : 'idle'
              : batch.outcome === 'empty'
                ? 'exhausted'
                : c.historyState === 'requested'
                  ? 'failed'
                  : null;
          const prev = anchorOf(c.historyAnchor);
          const anchor =
            // what was left out is asked again if the company keeps more later
            batch.oldest &&
            !sorted.some(tooOld) &&
            (!prev || batch.oldest.timestampMs < prev.timestampMs)
              ? batch.oldest
              : null;
          if (next || anchor) {
            await tx
              .update(conversations)
              .set({
                ...(next ? { historyState: next, historyAt: now } : {}),
                ...(anchor ? { historyAnchor: anchor } : {}),
                updatedAt: now,
              })
              .where(eq(conversations.id, c.id));
            changed.set(c.id, {
              agencyId: batch.agencyId,
              companyId: batch.companyId,
              conversationId: c.id,
            });
          }
        }
      }
      return [...changed.values()];
    },
  );
}

/**
 * Adds what one batch inserted to the number's counters (28-history-progress criteria 1, 2): every
 * new row to `history_messages`, and 1 to `history_conversations` for a conversation whose only
 * history rows are the ones this batch inserted. The conversation row is locked first, so two
 * batches of one chat never both count it.
 */
async function countHistory(
  tx: Tx,
  numberId: string,
  inserted: Map<string, number>,
  now: Date,
): Promise<void> {
  if (inserted.size === 0) return;
  let messagesAdded = 0;
  let conversationsAdded = 0;
  for (const [conversationId, n] of inserted) {
    messagesAdded += n;
    await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .for('update');
    const rows = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.conversationId, conversationId), sql`${messages.payload} ? 'history'`))
      .limit(n + 1);
    if (rows.length <= n) conversationsAdded += 1;
  }
  await tx
    .update(waNumbers)
    .set({
      historyMessages: sql`${waNumbers.historyMessages} + ${messagesAdded}`,
      historyConversations: sql`${waNumbers.historyConversations} + ${conversationsAdded}`,
      historyLastAt: now,
    })
    .where(eq(waNumbers.id, numberId));
}

// ---------------------------------------------------------------------------------------------
// Progress of a number's sync (28-history-progress, AD-047).

export type HistoryProgressState = 'none' | 'running' | 'waiting' | 'paused' | 'done' | 'error';

/** A batch this recent means pushed history is still coming in (criterion 4). */
export const HISTORY_RECEIVING_MS = 2 * 60 * 1000;
/** Failures this recent make a finished sync read "with failures" (criteria 4, 5). */
export const HISTORY_FAILED_WINDOW_MS = 24 * 3600 * 1000;

/** The gateway's pacing wait of a number, as it wrote it in Redis (criterion 9). */
export interface HistoryWait {
  until: number;
  capped: boolean;
  cap: number;
}

export interface HistoryProgressInput {
  numberStatus: string;
  messages: number;
  conversations: number;
  lastBatchAt: Date | null;
  pending: number;
  failed: number;
  /** Request times (ms) of the number in Redis; any age, only the last hour counts. */
  requestTimes: number[];
  perHour: number;
  wait: HistoryWait | null;
}

export interface HistoryProgress {
  state: HistoryProgressState;
  conversations: number;
  messages: number;
  lastBatchAt: string | null;
  pending: number;
  failed: number;
  requestsUsed: number;
  requestsPerHour: number;
  adminPerHour: number;
  /** The cap the waiting request is held to; null unless `waiting`. */
  waitCap: number | null;
  nextWindowAt: string | null;
}

/** The state and numbers the Numbers page shows for one number (criteria 4, 11). */
export function historyProgressOf(input: HistoryProgressInput, now: Date): HistoryProgress {
  const t = now.getTime();
  const requestsUsed = input.requestTimes.filter((x) => x > t - 3_600_000).length;
  const wait = input.wait && input.wait.until > t ? input.wait : null;
  const pending = input.pending;
  const receiving = !!input.lastBatchAt && t - input.lastBatchAt.getTime() <= HISTORY_RECEIVING_MS;
  let state: HistoryProgressState;
  if (pending > 0 && input.numberStatus !== 'connected') state = 'paused';
  else if (pending > 0 && wait?.capped) state = 'waiting';
  else if (pending > 0 || receiving) state = 'running';
  else if (input.failed > 0) state = 'error';
  else if (input.messages > 0) state = 'done';
  else state = 'none';
  const waiting = state === 'waiting' && wait;
  return {
    state,
    conversations: input.conversations,
    messages: input.messages,
    lastBatchAt: input.lastBatchAt?.toISOString() ?? null,
    pending,
    failed: input.failed,
    requestsUsed,
    requestsPerHour: input.perHour,
    adminPerHour: Math.floor(input.perHour / 2),
    waitCap: waiting ? wait.cap : null,
    nextWindowAt: waiting ? new Date(wait.until).toISOString() : null,
  };
}

export interface NumberHistoryRow {
  numberId: string;
  numberStatus: string;
  messages: number;
  conversations: number;
  lastBatchAt: Date | null;
  /** Requested under 60 min ago. */
  pendingFresh: number;
  /** Requested 60 min to 24 h ago: pending while its job is still queued, else failed (criterion 5). */
  staleRequested: string[];
  /** Requested over 24 h ago: pending while its job is still queued, else neither (review F1). */
  oldRequested: string[];
  /** Stored failed in the last 24 h. */
  failed: number;
}

/**
 * The stored half of each visible number's progress (criteria 3, 5, 6): its counters and its
 * conversations' request states. RLS limits it to the numbers the caller sees.
 */
export async function numbersHistory(tx: Tx, now = new Date()): Promise<NumberHistoryRow[]> {
  const numbers = await tx
    .select({
      id: waNumbers.id,
      status: waNumbers.status,
      messages: waNumbers.historyMessages,
      conversations: waNumbers.historyConversations,
      lastAt: waNumbers.historyLastAt,
    })
    .from(waNumbers)
    .orderBy(asc(waNumbers.createdAt), asc(waNumbers.id));
  if (numbers.length === 0) return [];
  const staleBefore = new Date(now.getTime() - HISTORY_REQUEST_STALE_MS);
  const failedSince = new Date(now.getTime() - HISTORY_FAILED_WINDOW_MS);
  const rows = await tx
    .select({
      id: conversations.id,
      numberId: conversations.waNumberId,
      state: conversations.historyState,
      at: conversations.historyAt,
    })
    .from(conversations)
    .where(
      and(
        inArray(
          conversations.waNumberId,
          numbers.map((n) => n.id),
        ),
        or(
          eq(conversations.historyState, 'requested'),
          and(eq(conversations.historyState, 'failed'), gte(conversations.historyAt, failedSince)),
        ),
      ),
    );
  const out = new Map<string, NumberHistoryRow>(
    numbers.map((n) => [
      n.id,
      {
        numberId: n.id,
        numberStatus: n.status,
        messages: n.messages,
        conversations: n.conversations,
        lastBatchAt: n.lastAt,
        pendingFresh: 0,
        staleRequested: [],
        oldRequested: [],
        failed: 0,
      },
    ]),
  );
  for (const r of rows) {
    const o = out.get(r.numberId);
    if (!o || !r.at) continue;
    if (r.state === 'failed') o.failed += 1;
    else if (r.at.getTime() >= staleBefore.getTime()) o.pendingFresh += 1;
    else if (r.at.getTime() >= failedSince.getTime()) o.staleRequested.push(r.id);
    else o.oldRequested.push(r.id);
  }
  return [...out.values()];
}

/** A conversation's history view for its detail (criteria 20, 22); null when invisible. */
export async function conversationHistory(
  tx: Tx,
  conversationId: string,
  now = new Date(),
): Promise<HistoryView | null> {
  const [c] = await tx
    .select({ historyState: conversations.historyState, historyAt: conversations.historyAt })
    .from(conversations)
    .where(eq(conversations.id, conversationId));
  return c ? historyView(c, now) : null;
}

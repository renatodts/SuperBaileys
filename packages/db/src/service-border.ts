import { and, asc, eq, gte, inArray, or, sql } from 'drizzle-orm';
import { isAutomatic } from './automatic.js';
import type { Tx } from './client.js';
import { type botRuns, messages } from './schema.js';

// Where the current service of a conversation begins (115-service-border, AD-134), read from its own
// history lines. Two borders: a resolve, by a person or by a flow, closes everything before it; a
// person who lets the bot back in without resolving leaves behind only what was already answered.

/**
 * `closed`: of a resolved service; `paused`: of one the bot closed for silence or the limit, which may
 * have stopped halfway (AD-153); `open`: answered before a person let the bot back in.
 */
export type Earlier = 'closed' | 'paused' | 'open';

type Row = Pick<
  typeof messages.$inferSelect,
  'id' | 'direction' | 'status' | 'payload' | 'createdAt' | 'botTurnAt'
>;

/** A border is looked for from a little before the oldest message: a goodbye is stored after its line. */
const SLACK_MS = 60_000;
/** A service the limit closed this shortly before the next one is still the same talk (AD-153). */
export const SAME_TALK_MS = 30 * 60_000;

/**
 * When a message got here. What the customer sends carries WhatsApp's whole second and may arrive
 * late, so the time the bot looked at it counts; without one, its second counts to the end.
 */
const arrivedAt = (m: Pick<Row, 'direction' | 'createdAt' | 'botTurnAt'>): number =>
  m.direction === 'in'
    ? (m.botTurnAt?.getTime() ?? m.createdAt.getTime() + 999)
    : m.createdAt.getTime();

interface Border {
  closes: boolean;
  at: number;
  /** The run whose goodbye belongs to the service it closed. */
  runId?: string;
  paused: boolean;
  limit: boolean;
}

async function bordersSince(tx: Tx, conversationId: string, since: Date): Promise<Border[]> {
  const rows = await tx
    .select({ createdAt: messages.createdAt, payload: messages.payload })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        eq(messages.direction, 'internal'),
        eq(messages.kind, 'event'),
        gte(messages.createdAt, new Date(since.getTime() - SLACK_MS)),
        or(
          inArray(sql`${messages.payload}->>'event'`, ['resolve', 'release', 'bot_on']),
          // a flow that ended without resolving hands the same service over
          sql`${messages.payload}->>'resolvedAt' is not null`,
        ),
      ),
    )
    .orderBy(asc(messages.createdAt));
  return rows.map((r) => {
    const p = r.payload as {
      event: string;
      reason?: string;
      resolvedAt?: string;
      botRunId?: string;
      paused?: true;
    };
    return {
      paused: p.paused === true,
      limit: p.paused === true && p.reason === 'limit',
      closes: p.event === 'resolve' || p.resolvedAt !== undefined,
      at: p.resolvedAt ? new Date(p.resolvedAt).getTime() : r.createdAt.getTime(),
      ...(p.botRunId ? { runId: p.botRunId } : {}),
    };
  });
}

/**
 * Which of the rows were said before the service `run` is in; one that is absent belongs to it. Only a
 * run that `goesOn` ("Continuous service") takes up what stopped halfway; to any other it is closed.
 */
export async function earlierOf(
  tx: Tx,
  conversationId: string,
  run: Pick<typeof botRuns.$inferSelect, 'startedAt'>,
  rows: readonly Row[],
  goesOn: boolean,
): Promise<Map<string, Earlier>> {
  const out = new Map<string, Earlier>();
  if (rows.length === 0) return out;
  const oldest = new Date(Math.min(...rows.map((m) => m.createdAt.getTime())));
  const borders = (await bordersSince(tx, conversationId, oldest)).filter(
    (b) => !goesOn || !b.limit || run.startedAt.getTime() - b.at >= SAME_TALK_MS,
  );
  // newest first: a message ends with the kind of the service it was in
  for (const closed of borders.filter((b) => b.closes).reverse()) {
    for (const m of rows) {
      const itsGoodbye =
        closed.runId !== undefined &&
        (m.payload as { botRunId?: string } | null)?.botRunId === closed.runId;
      if (arrivedAt(m) <= closed.at || itsGoodbye)
        out.set(m.id, goesOn && closed.paused ? 'paused' : 'closed');
    }
  }
  // switching on a bot that is already serving starts nothing
  const back = borders.filter((b) => !b.closes && b.at < run.startedAt.getTime()).at(-1);
  if (back) {
    // what nobody answered yet is still being asked
    const answered = Math.max(
      ...rows
        .filter(
          (m) =>
            m.direction === 'out' &&
            m.status !== 'failed' &&
            !isAutomatic(m.payload) &&
            arrivedAt(m) <= back.at,
        )
        .map(arrivedAt),
    );
    for (const m of rows) {
      if (!out.has(m.id) && arrivedAt(m) <= answered) out.set(m.id, 'open');
    }
  }
  return out;
}

/** True when the conversation was resolved after this message arrived. */
export async function fromClosedService(
  tx: Tx,
  m: Pick<typeof messages.$inferSelect, 'conversationId' | 'direction' | 'createdAt' | 'botTurnAt'>,
): Promise<boolean> {
  const borders = await bordersSince(tx, m.conversationId, m.createdAt);
  return borders.some((b) => b.closes && b.at >= arrivedAt(m));
}

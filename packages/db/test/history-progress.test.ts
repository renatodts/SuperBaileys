import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { WaHistoryBatch, WaInbound } from '@superbaileys/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type DbHandle } from '../src/client.js';
import {
  type HistoryProgressInput,
  historyProgressOf,
  ingestHistoryBatch,
  numbersHistory,
} from '../src/history.js';
import { agencies, companies, conversations, waNumbers } from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 28-history-progress: the number's history counters and the progress state (AD-047).

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { agency: '', x: '', y: '', nx: '', ny: '' };
const NOW = new Date('2026-12-21T12:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    if (!a) throw new Error('seed');
    const [x] = await tx.insert(companies).values({ agencyId: a.id, name: 'X' }).returning();
    const [y] = await tx.insert(companies).values({ agencyId: a.id, name: 'Y' }).returning();
    if (!x || !y) throw new Error('seed');
    const [nx] = await tx
      .insert(waNumbers)
      .values({ agencyId: a.id, companyId: x.id, label: 'X1', status: 'connected' })
      .returning();
    const [ny] = await tx
      .insert(waNumbers)
      .values({ agencyId: a.id, companyId: y.id, label: 'Y1', status: 'connected' })
      .returning();
    if (!nx || !ny) throw new Error('seed');
    Object.assign(id, { agency: a.id, x: x.id, y: y.id, nx: nx.id, ny: ny.id });
  });
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

let seq = 0;
const jidSeq = () =>
  `55119${String(10_000_000 + Math.floor(Math.random() * 89_999_999))}@s.whatsapp.net`;

function m(chatJid: string, over: Partial<WaInbound> = {}): WaInbound {
  seq += 1;
  return {
    type: 'wa.message.inbound',
    agencyId: id.agency,
    companyId: id.x,
    numberId: id.nx,
    at: NOW.toISOString(),
    waMessageId: `P${seq}-${randomUUID().slice(0, 8)}`,
    chatJid,
    fromMe: false,
    timestamp: Math.floor((NOW.getTime() - 10 * DAY) / 1000) + seq,
    kind: 'text',
    text: `oi ${seq}`,
    offline: true,
    ...over,
  };
}

const batch = (chatJid: string, msgs: WaInbound[]): WaHistoryBatch => ({
  type: 'wa.history.batch',
  agencyId: id.agency,
  companyId: id.x,
  numberId: id.nx,
  at: NOW.toISOString(),
  chatJid,
  messages: msgs,
});

async function counters(numberId = id.nx) {
  const [n] = await withSystem(owner.db, (tx) =>
    tx.select().from(waNumbers).where(eq(waNumbers.id, numberId)),
  );
  if (!n) throw new Error('no number');
  return n;
}

describe('the number counters (criteria 1, 2)', () => {
  it('adds inserted rows and newly reached conversations, and nothing for a repeat', async () => {
    const before = await counters();
    const jid = jidSeq();
    const first = [m(jid), m(jid), m(jid)];
    await ingestHistoryBatch(app.db, batch(jid, first), { now: NOW });
    let n = await counters();
    expect(n.historyMessages - before.historyMessages).toBe(3);
    expect(n.historyConversations - before.historyConversations).toBe(1);
    expect(n.historyLastAt?.getTime()).toBe(NOW.getTime());

    // the same batch again: nothing inserted, nothing counted, last time unchanged
    const later = new Date(NOW.getTime() + MIN);
    await ingestHistoryBatch(app.db, batch(jid, first), { now: later });
    n = await counters();
    expect(n.historyMessages - before.historyMessages).toBe(3);
    expect(n.historyConversations - before.historyConversations).toBe(1);
    expect(n.historyLastAt?.getTime()).toBe(NOW.getTime());

    // a second batch of the same chat: messages only, never a second conversation
    await ingestHistoryBatch(app.db, batch(jid, [m(jid), m(jid)]), { now: later });
    n = await counters();
    expect(n.historyMessages - before.historyMessages).toBe(5);
    expect(n.historyConversations - before.historyConversations).toBe(1);
    expect(n.historyLastAt?.getTime()).toBe(later.getTime());

    // a repeat mixed with one new message counts only the new one
    await ingestHistoryBatch(app.db, batch(jid, [...first, m(jid)]), { now: later });
    expect((await counters()).historyMessages - before.historyMessages).toBe(6);
  });

  it('counts each chat of a batch set once', async () => {
    const before = await counters();
    const a = jidSeq();
    const b = jidSeq();
    await ingestHistoryBatch(app.db, batch(a, [m(a)]), { now: NOW });
    await ingestHistoryBatch(app.db, batch(b, [m(b), m(b)]), { now: NOW });
    const n = await counters();
    expect(n.historyConversations - before.historyConversations).toBe(2);
    expect(n.historyMessages - before.historyMessages).toBe(3);
  });
});

describe('the migration backfill (criterion 3)', () => {
  it('sets the counters from the stored history messages, per number', async () => {
    const a = jidSeq();
    const b = jidSeq();
    await ingestHistoryBatch(app.db, batch(a, [m(a), m(a)]), { now: NOW });
    await ingestHistoryBatch(app.db, batch(b, [m(b)]), { now: NOW });
    const expected = await counters();
    const file = readFileSync(
      new URL('../migrations/0030_history_progress.sql', import.meta.url),
      'utf8',
    );
    const backfill = file.split('--> statement-breakpoint').pop() ?? '';
    expect(backfill).toContain('UPDATE "wa_numbers"');
    await withSystem(owner.db, async (tx) => {
      await tx.update(waNumbers).set({ historyMessages: 0, historyConversations: 0 });
      await tx.execute(sql.raw(backfill));
    });
    const n = await counters();
    expect(n.historyMessages).toBe(expected.historyMessages);
    expect(n.historyConversations).toBe(expected.historyConversations);
    expect((await counters(id.ny)).historyMessages).toBe(0);
  });
});

describe('the stored request states of each number (criteria 5, 6)', () => {
  it('splits fresh, stale and failed requests, ignores old ones, and sees only visible numbers', async () => {
    const mk = async (state: string, at: Date) => {
      const jid = jidSeq();
      const [c] = await ingestHistoryBatch(app.db, batch(jid, [m(jid)]), { now: NOW });
      if (!c) throw new Error('seed');
      await withSystem(owner.db, (tx) =>
        tx
          .update(conversations)
          .set({ historyState: state, historyAt: at })
          .where(eq(conversations.id, c.conversationId)),
      );
      return c.conversationId;
    };
    await mk('requested', new Date(NOW.getTime() - 10 * MIN));
    const stale = await mk('requested', new Date(NOW.getTime() - 61 * MIN));
    await mk('failed', new Date(NOW.getTime() - 2 * HOUR));
    await mk('failed', new Date(NOW.getTime() - 25 * HOUR));
    await mk('exhausted', new Date(NOW.getTime() - MIN));
    const old = await mk('requested', new Date(NOW.getTime() - 25 * HOUR));

    const onlyX = await withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, (tx) =>
      numbersHistory(tx, NOW),
    );
    expect(onlyX.map((r) => r.numberId)).toEqual([id.nx]);
    const r = onlyX[0];
    expect(r?.pendingFresh).toBe(1);
    expect(r?.staleRequested).toEqual([stale]);
    // a request held over 24 h is still read, so its queued job keeps it pending (review F1)
    expect(r?.oldRequested).toEqual([old]);
    expect(r?.failed).toBe(1);
    expect(r?.numberStatus).toBe('connected');

    const both = await withTenant(app.db, { agencyId: id.agency, companyIds: [id.x, id.y] }, (tx) =>
      numbersHistory(tx, NOW),
    );
    expect(both.map((x) => x.numberId).sort()).toEqual([id.nx, id.ny].sort());
    const y = both.find((x) => x.numberId === id.ny);
    expect(y).toMatchObject({ messages: 0, conversations: 0, pendingFresh: 0, failed: 0 });
  });
});

describe('the progress state (criteria 4, 11)', () => {
  const base: HistoryProgressInput = {
    numberStatus: 'connected',
    messages: 0,
    conversations: 0,
    lastBatchAt: null,
    pending: 0,
    failed: 0,
    requestTimes: [],
    perHour: 40,
    wait: null,
  };
  const at = (msAgo: number) => new Date(NOW.getTime() - msAgo);
  const state = (over: Partial<HistoryProgressInput>) =>
    historyProgressOf({ ...base, ...over }, NOW).state;

  it('picks the state in the order of criterion 4', () => {
    expect(state({ pending: 3 })).toBe('running');
    const capped = { until: NOW.getTime() + 10 * MIN, capped: true, cap: 20 };
    const p = historyProgressOf({ ...base, pending: 3, wait: capped }, NOW);
    expect(p.state).toBe('waiting');
    expect(p.nextWindowAt).toBe(new Date(capped.until).toISOString());
    expect(p.waitCap).toBe(20);
    expect(
      state({ pending: 3, wait: { until: NOW.getTime() + 10_000, capped: false, cap: 40 } }),
    ).toBe('running');
    // a wait that already ended says nothing
    expect(state({ pending: 3, wait: { until: NOW.getTime() - 1, capped: true, cap: 40 } })).toBe(
      'running',
    );
    expect(state({ pending: 3, numberStatus: 'disconnected', wait: capped })).toBe('paused');
    expect(state({ lastBatchAt: at(MIN), messages: 10 })).toBe('running');
    expect(state({ lastBatchAt: at(3 * MIN), messages: 10, failed: 2 })).toBe('error');
    expect(state({ messages: 120 })).toBe('done');
    expect(state({})).toBe('none');
  });

  it('counts requests of the last hour and halves the cap for the button (criterion 11)', () => {
    const p = historyProgressOf(
      {
        ...base,
        requestTimes: [NOW.getTime() - 61 * MIN, NOW.getTime() - 59 * MIN, NOW.getTime() - MIN],
        perHour: 41,
      },
      NOW,
    );
    expect(p.requestsUsed).toBe(2);
    expect(p.requestsPerHour).toBe(41);
    expect(p.adminPerHour).toBe(20);
    expect(p.nextWindowAt).toBeNull();
    expect(p.waitCap).toBeNull();
  });
});

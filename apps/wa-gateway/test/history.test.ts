import { randomUUID } from 'node:crypto';
import {
  enqueueHistoryFetch,
  WA_HISTORY_KEYS,
  type WaHistoryFetch,
  waHistoryQueueName,
} from '@superbaileys/shared';
import type { GroupMetadata, WAMessage } from 'baileys';
import { Queue } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { answerOf, chatsOf, HistoryPacer, PendingAnswers } from '../src/history.js';
import { Session } from '../src/session.js';
import { createHarness, FakeSocket, type Harness, targetOf, waitFor } from './harness.js';

// 26-history-sync: history sets become batches; on-demand requests are paced and answered.

let h: Harness;
const live: Session[] = [];

beforeAll(async () => {
  h = await createHarness();
});
afterEach(async () => {
  await Promise.all(live.splice(0).map((s) => s.stop('shutdown')));
  h.publisher.history.length = 0;
});
afterAll(async () => {
  await h.close();
});

const NOW_S = Math.floor(Date.now() / 1000);
const msg = (
  jid: string,
  id: string,
  ts: number,
  extra: { fromMe?: boolean; participant?: string; text?: string | null } = {},
): WAMessage =>
  ({
    key: {
      remoteJid: jid,
      id,
      fromMe: !!extra.fromMe,
      ...(extra.participant ? { participant: extra.participant } : {}),
    },
    messageTimestamp: ts,
    message:
      extra.text === null
        ? { protocolMessage: { type: 0 } }
        : { conversation: extra.text ?? `texto ${id}` },
  }) as unknown as WAMessage;
const stub = (jid: string, id: string, ts: number): WAMessage =>
  ({
    key: { remoteJid: jid, id, fromMe: false },
    messageTimestamp: ts,
    messageStubType: 1,
  }) as never;

const ctxOf = (n: { id: string; agencyId: string; companyId: string }) => ({
  numberId: n.id,
  agencyId: n.agencyId,
  companyId: n.companyId,
});

async function connected(overrides = {}) {
  const n = await h.addNumber('running');
  const s = new Session(targetOf(n), h.deps(overrides), () => {});
  live.push(s);
  expect(await s.start()).toBe(true);
  const sock = FakeSocket.instances.at(-1) as FakeSocket;
  sock.open();
  await waitFor(() => h.publisher.statusesOf(n.id).includes('connected'));
  return { n, s, sock };
}

const A = '5511911110001@s.whatsapp.net';
const B = '5511911110002@s.whatsapp.net';
const LID = '99887766@lid';
const G = '120363000000000077@g.us';
const GONE = '120363000000000078@g.us';

describe('history sets (criteria 1-4)', () => {
  it('publishes every chat newest first, at most perChat messages each, whatever the syncType', async () => {
    const { n, sock } = await connected({ history: { perChat: 3 } });
    const messages = [
      ...[1, 2, 3, 4, 5].map((i) => msg(A, `A${i}`, NOW_S - 86_400 * 800 + i)),
      msg(B, 'B1', NOW_S - 10),
    ];
    // a merged first sync labelled with its last chunk's type (break C1)
    sock.emit('messaging-history.set', { messages, chats: [], contacts: [], syncType: 4 });
    await waitFor(() => h.publisher.history.length === 2);
    const [first, second] = h.publisher.history;
    expect(first?.chatJid).toBe(B);
    expect(second?.chatJid).toBe(A);
    // the newest 3 of A, oldest first inside the batch
    expect(second?.messages.map((m) => m.waMessageId)).toEqual(['A3', 'A4', 'A5']);
    expect(second?.numberId).toBe(n.id);
    expect(second?.conversationId).toBeUndefined();
  });

  it('skips what is not a message, and a group the number is not in; never asks group metadata', async () => {
    const { sock } = await connected();
    await waitFor(() => sock.groupFetches === 1);
    sock.groups = {};
    const messages = [
      msg(A, 'X1', NOW_S - 5, { text: null }),
      msg(G, 'G1', NOW_S - 4, { participant: '111@lid' }),
      msg(GONE, 'G2', NOW_S - 3, { participant: '111@lid' }),
    ];
    sock.emit('messaging-history.set', { messages, chats: [], contacts: [] });
    await new Promise((r) => setTimeout(r, 200));
    // groups fetch returned none, so both groups are unknown and skipped; A has nothing storable
    expect(h.publisher.history).toHaveLength(0);
    expect(sock.groupMetadataCalls).toHaveLength(0);
  });

  it('keeps a group the number is in', async () => {
    const n = await h.addNumber('running');
    const s = new Session(targetOf(n), h.deps(), () => {});
    live.push(s);
    expect(await s.start()).toBe(true);
    const sock = FakeSocket.instances.at(-1) as FakeSocket;
    sock.groups = {
      [G]: { id: G, subject: 'Clientes', participants: [], owner: undefined } as GroupMetadata,
    };
    sock.open();
    await waitFor(() => sock.groupFetches === 1);
    sock.emit('messaging-history.set', {
      messages: [msg(G, 'G1', NOW_S - 4, { participant: '111@lid' })],
      chats: [],
      contacts: [],
    });
    await waitFor(() => h.publisher.history.length === 1);
    expect(h.publisher.history[0]?.messages[0]?.sender?.jid).toBe('111@lid');
    expect(sock.groupMetadataCalls).toHaveLength(0);
  });

  it("passes the chat's other form as chatJidAlt, also on the business's own messages (criterion 4)", () => {
    const n = { id: randomUUID(), agencyId: randomUUID(), companyId: randomUUID() };
    const [chat] = chatsOf(
      ctxOf(n),
      [msg(LID, 'L1', NOW_S - 9), msg(LID, 'L2', NOW_S - 8, { fromMe: true })],
      [{ id: LID, pnJid: A }],
      new Date(),
    );
    expect(chat?.events.map((e) => e.chatJidAlt)).toEqual([A, A]);
  });
});

describe('answers (criterion 18)', () => {
  const anchor = { waMessageId: 'OLD', fromMe: false, timestampMs: (NOW_S - 100) * 1000 };
  const n = { id: randomUUID(), agencyId: randomUUID(), companyId: randomUUID() };

  it('counts raw items older than the anchor, storable or not', () => {
    const [chat] = chatsOf(
      ctxOf(n),
      [stub(A, 'S1', NOW_S - 200), stub(A, 'S2', NOW_S - 300), msg(A, 'OLD', NOW_S - 100)],
      [],
      new Date(),
    );
    const a = answerOf(chat as never, anchor);
    expect(a.outcome).toBe('received');
    expect(a.events).toHaveLength(0);
    expect(a.oldest?.waMessageId).toBe('S2');
  });

  it('is empty with nothing older than the anchor', () => {
    const [chat] = chatsOf(ctxOf(n), [msg(A, 'OLD', NOW_S - 100)], [], new Date());
    expect(answerOf(chat as never, anchor).outcome).toBe('empty');
  });
});

describe('pacing (criteria 12, 13)', () => {
  it('spaces requests, caps the hour, and gives the admin half the cap', async () => {
    const p = new HistoryPacer(h.redis, { intervalMs: 15_000, perHour: 4 });
    const id = randomUUID();
    const t0 = 10_000_000_000;
    expect(await p.waitMs(id, 'attendant', t0)).toBe(0);
    await p.record(id, t0);
    expect(await p.waitMs(id, 'attendant', t0 + 1000)).toBe(14_000);
    await p.record(id, t0 + 20_000);
    // two requests in the hour: the admin (cap 2) waits for the oldest to age out
    expect(await p.waitMs(id, 'admin', t0 + 40_000)).toBe(t0 + 3_600_000 - (t0 + 40_000));
    expect(await p.waitMs(id, 'attendant', t0 + 40_000)).toBe(0);
    await p.record(id, t0 + 40_000);
    await p.record(id, t0 + 60_000);
    expect(await p.waitMs(id, 'attendant', t0 + 80_000)).toBe(t0 + 3_600_000 - (t0 + 80_000));
    await h.redis.del(WA_HISTORY_KEYS.requests(id));
  });

  it('says why it waits: the interval or the cap of the source (28-history-progress criterion 9)', async () => {
    const p = new HistoryPacer(h.redis, { intervalMs: 15_000, perHour: 4 });
    const id = randomUUID();
    const t0 = 10_000_000_000;
    expect(await p.wait(id, 'attendant', t0)).toEqual({ ms: 0, capped: false, cap: 4 });
    await p.record(id, t0);
    expect(await p.wait(id, 'attendant', t0 + 5000)).toEqual({
      ms: 10_000,
      capped: false,
      cap: 4,
    });
    await p.record(id, t0 + 20_000);
    const admin = await p.wait(id, 'admin', t0 + 40_000);
    expect(admin).toEqual({ ms: 3_600_000 - 40_000, capped: true, cap: 2 });
    expect(admin.ms).toBe(await p.waitMs(id, 'admin', t0 + 40_000));
    expect(await p.wait(id, 'attendant', t0 + 40_000)).toEqual({ ms: 0, capped: false, cap: 4 });
    await h.redis.del(WA_HISTORY_KEYS.requests(id));
  });

  it('PendingAnswers matches either jid and times out with null', async () => {
    const p = new PendingAnswers();
    const waiting = p.wait([A, LID], 1000);
    expect(p.take({ chatJid: LID, raw: [], events: [], newest: 0 })).toBe(true);
    expect((await waiting)?.chatJid).toBe(LID);
    expect(p.take({ chatJid: A, raw: [], events: [], newest: 0 })).toBe(false);
    expect(await p.wait([B], 10)).toBeNull();
  });
});

describe('on-demand requests (criteria 11, 14-18)', () => {
  const fetchOf = (n: {
    id: string;
    agencyId: string;
    companyId: string;
  }): Omit<WaHistoryFetch, 'type' | 'at' | 'count'> => ({
    ...ctxOf(n),
    conversationId: randomUUID(),
    chatJid: A,
    chatJidAlt: LID,
    anchor: { waMessageId: 'OLD', fromMe: false, timestampMs: (NOW_S - 100) * 1000 },
    source: 'attendant',
  });

  it('asks once with the anchor and publishes the answer under the conversation', async () => {
    const { n, sock } = await connected();
    const f = fetchOf(n);
    await enqueueHistoryFetch(h.redis, f, { prefix: h.prefix });
    await waitFor(() => sock.historyRequests.length === 1);
    expect(sock.historyRequests[0]).toEqual({
      count: 50,
      key: { remoteJid: A, id: 'OLD', fromMe: false },
      timestampMs: f.anchor.timestampMs,
    });
    // the answer comes under the lid form
    sock.emit('messaging-history.set', {
      messages: [msg(LID, 'P1', NOW_S - 300), msg(LID, 'P2', NOW_S - 200)],
      chats: [],
      contacts: [],
      syncType: 6,
    });
    await waitFor(() => h.publisher.history.length === 1);
    const b = h.publisher.history[0];
    expect(b?.conversationId).toBe(f.conversationId);
    expect(b?.outcome).toBe('received');
    expect(b?.messages.map((m) => m.waMessageId)).toEqual(['P1', 'P2']);
    expect(b?.oldest?.waMessageId).toBe('P1');
    await h.redis.del(WA_HISTORY_KEYS.requests(n.id));
  });

  it('a second request for the same conversation while one waits is the same job (criterion 14)', async () => {
    const { n, sock } = await connected({ history: { timeoutMs: 300 } });
    const f = fetchOf(n);
    await enqueueHistoryFetch(h.redis, f, { prefix: h.prefix });
    await enqueueHistoryFetch(h.redis, f, { prefix: h.prefix });
    await waitFor(() => h.publisher.history.length === 1);
    expect(sock.historyRequests).toHaveLength(1);
    expect(h.publisher.history[0]?.outcome).toBe('timeout');
    await h.redis.del(WA_HISTORY_KEYS.requests(n.id));
  });

  it('a thrown request publishes failed and frees the job id (criterion 16)', async () => {
    const { n, sock } = await connected({ history: { intervalMs: 0 } });
    sock.failNextHistory = true;
    const f = fetchOf(n);
    await enqueueHistoryFetch(h.redis, f, { prefix: h.prefix });
    await waitFor(() => h.publisher.history.length === 1);
    expect(h.publisher.history[0]?.outcome).toBe('failed');
    await h.redis.del(WA_HISTORY_KEYS.requests(n.id));
    await enqueueHistoryFetch(h.redis, f, { prefix: h.prefix });
    await waitFor(() => sock.historyRequests.length === 2);
    await h.redis.del(WA_HISTORY_KEYS.requests(n.id));
  });

  it('a re-run within the timeout does not ask WhatsApp again (criterion 17)', async () => {
    const { n, sock } = await connected({ history: { timeoutMs: 400 } });
    const f = fetchOf(n);
    await h.redis.set(WA_HISTORY_KEYS.pending(f.conversationId), String(Date.now()), 'PX', 400);
    await enqueueHistoryFetch(h.redis, f, { prefix: h.prefix });
    await waitFor(() => h.publisher.history.length === 1);
    expect(sock.historyRequests).toHaveLength(0);
    expect(h.publisher.history[0]?.outcome).toBe('timeout');
  });

  it('an unanswered request asks once more under the other form, inside the pacing', async () => {
    const { n, sock } = await connected({ history: { timeoutMs: 300, intervalMs: 0 } });
    const f = fetchOf(n);
    await enqueueHistoryFetch(h.redis, f, { prefix: h.prefix });
    await waitFor(() => sock.historyRequests.length === 2);
    expect(sock.historyRequests.map((r) => r.key.remoteJid)).toEqual([A, LID]);
    sock.emit('messaging-history.set', {
      messages: [msg(LID, 'P1', NOW_S - 300)],
      chats: [],
      contacts: [],
      syncType: 6,
    });
    await waitFor(() => h.publisher.history.length === 1);
    expect(h.publisher.history[0]?.outcome).toBe('received');
    expect(await h.redis.zcard(WA_HISTORY_KEYS.requests(n.id))).toBe(2);
    await h.redis.del(WA_HISTORY_KEYS.requests(n.id));
  });

  it('times out after both forms go unanswered, and never asks a third time', async () => {
    const { n, sock } = await connected({ history: { timeoutMs: 200, intervalMs: 0 } });
    await enqueueHistoryFetch(h.redis, fetchOf(n), { prefix: h.prefix });
    await waitFor(() => h.publisher.history.length === 1);
    expect(sock.historyRequests.map((r) => r.key.remoteJid)).toEqual([A, LID]);
    expect(h.publisher.history[0]?.outcome).toBe('timeout');
    await h.redis.del(WA_HISTORY_KEYS.requests(n.id));
  });

  const nextSession = async (n: Parameters<typeof targetOf>[0], history = {}) => {
    const s = new Session(targetOf(n), h.deps({ history }), () => {});
    live.push(s);
    expect(await s.start()).toBe(true);
    const sock = FakeSocket.instances.at(-1) as FakeSocket;
    sock.open();
    return sock;
  };
  const stopOf = async (s: Session, reason: 'shutdown' | 'stopped') => {
    await s.stop(reason);
    live.splice(live.indexOf(s), 1);
  };

  it('a request cut by a teardown publishes nothing; the next holder asks only the other form (47 criteria 1, 2)', async () => {
    const opts = { timeoutMs: 1000, intervalMs: 0, handBackMs: 300 };
    const { n, s, sock } = await connected({ history: opts });
    const f = fetchOf(n);
    await enqueueHistoryFetch(h.redis, f, { prefix: h.prefix });
    await waitFor(() => sock.historyRequests.length === 1);
    await stopOf(s, 'shutdown');
    await new Promise((r) => setTimeout(r, 300));
    // before 47 the cut wait was published as `timeout` (and leaked into the next test)
    expect(h.publisher.history).toHaveLength(0);
    expect(await h.redis.exists(WA_HISTORY_KEYS.pending(f.conversationId))).toBe(1);
    const sock2 = await nextSession(n, opts);
    // back after the hand-back delay: the first form is never asked again
    await waitFor(() => sock2.historyRequests.length === 1);
    expect(sock2.historyRequests[0]?.key.remoteJid).toBe(LID);
    await waitFor(() => h.publisher.history.length === 1, 5000);
    expect(h.publisher.history[0]?.outcome).toBe('timeout');
    expect(h.publisher.history[0]?.conversationId).toBe(f.conversationId);
    expect(sock2.historyRequests).toHaveLength(1);
    await h.redis.del(WA_HISTORY_KEYS.requests(n.id));
  }, 20_000);

  it('a socket drop during the wait hands the job back; after the reconnect only the other form is asked (47 criterion 2)', async () => {
    const { n, sock } = await connected({
      history: { timeoutMs: 1000, intervalMs: 0, handBackMs: 300 },
    });
    const f = fetchOf(n);
    await enqueueHistoryFetch(h.redis, f, { prefix: h.prefix });
    await waitFor(() => sock.historyRequests.length === 1);
    sock.close(408, 'server');
    await new Promise((r) => setTimeout(r, 1300));
    expect(h.publisher.history).toHaveLength(0);
    sock.open();
    await waitFor(() => sock.historyRequests.length === 2, 10_000);
    expect(sock.historyRequests.map((r) => r.key.remoteJid)).toEqual([A, LID]);
    sock.emit('messaging-history.set', {
      messages: [msg(LID, 'P1', NOW_S - 300)],
      chats: [],
      contacts: [],
      syncType: 6,
    });
    await waitFor(() => h.publisher.history.length === 1);
    expect(h.publisher.history[0]?.outcome).toBe('received');
    await h.redis.del(WA_HISTORY_KEYS.requests(n.id));
  }, 20_000);

  it('an ask cut by a socket drop leaves no pending key; after the reconnect it is asked as a fresh request (47 criterion 3)', async () => {
    const { n, sock } = await connected({
      history: { timeoutMs: 300, intervalMs: 0, handBackMs: 300 },
    });
    const f = fetchOf(n);
    const real = sock.fetchMessageHistory.bind(sock);
    sock.fetchMessageHistory = async () => {
      sock.fetchMessageHistory = real;
      sock.close(408, 'server');
      throw new Error('connection closed');
    };
    await enqueueHistoryFetch(h.redis, f, { prefix: h.prefix });
    await waitFor(() => sock.status === 'reconnecting');
    await new Promise((r) => setTimeout(r, 200));
    expect(h.publisher.history).toHaveLength(0);
    expect(await h.redis.exists(WA_HISTORY_KEYS.pending(f.conversationId))).toBe(0);
    sock.open();
    await waitFor(() => sock.historyRequests.length === 2, 10_000);
    expect(sock.historyRequests.map((r) => r.key.remoteJid)).toEqual([A, LID]);
    await waitFor(() => h.publisher.history.length === 1);
    expect(h.publisher.history[0]?.outcome).toBe('timeout');
    await h.redis.del(WA_HISTORY_KEYS.requests(n.id));
  }, 20_000);

  it('a cut request whose two forms were asked and whose time is out ends as timeout, unasked (47 criterion 2)', async () => {
    const { n, s } = await connected({ history: { timeoutMs: 200, intervalMs: 0 } });
    await stopOf(s, 'shutdown');
    const f = fetchOf(n);
    const queue = new Queue(waHistoryQueueName(n.id), { connection: h.redis, prefix: h.prefix });
    await queue.add('fetch', {
      ...f,
      type: 'wa.history.fetch',
      at: new Date().toISOString(),
      count: 50,
      asked: 2,
    });
    await queue.close();
    const sock2 = await nextSession(n, { timeoutMs: 200, intervalMs: 0 });
    await waitFor(() => h.publisher.history.length === 1);
    expect(h.publisher.history[0]?.outcome).toBe('timeout');
    expect(sock2.historyRequests).toHaveLength(0);
  });

  it.each(['stopped', 'logout'] as const)(
    'an operator %s ends a waiting request as timeout at once, never asking the other form (47 criterion 5)',
    async (how) => {
      // a timeout far longer than the test: the batch must come from the stop, not from waiting
      const { n, s, sock } = await connected({ history: { timeoutMs: 60_000, intervalMs: 0 } });
      await enqueueHistoryFetch(h.redis, fetchOf(n), { prefix: h.prefix });
      await waitFor(() => sock.historyRequests.length === 1);
      if (how === 'stopped') await stopOf(s, 'stopped');
      else {
        await s.logout();
        live.splice(live.indexOf(s), 1);
      }
      await waitFor(() => h.publisher.history.length === 1);
      expect(h.publisher.history[0]?.outcome).toBe('timeout');
      expect(sock.historyRequests).toHaveLength(1);
      await h.redis.del(WA_HISTORY_KEYS.requests(n.id));
    },
  );

  it('skips the other form, without waiting, when the pacing is not free', async () => {
    const { n, sock } = await connected({ history: { timeoutMs: 200, intervalMs: 60_000 } });
    await enqueueHistoryFetch(h.redis, fetchOf(n), { prefix: h.prefix });
    await waitFor(() => h.publisher.history.length === 1);
    expect(sock.historyRequests).toHaveLength(1);
    expect(h.publisher.history[0]?.outcome).toBe('timeout');
    await h.redis.del(WA_HISTORY_KEYS.requests(n.id));
  });

  it('a thrown ask under the other form publishes failed', async () => {
    const { n, sock } = await connected({ history: { timeoutMs: 200, intervalMs: 0 } });
    await enqueueHistoryFetch(h.redis, fetchOf(n), { prefix: h.prefix });
    await waitFor(() => sock.historyRequests.length === 1);
    sock.failNextHistory = true;
    await waitFor(() => h.publisher.history.length === 1);
    expect(h.publisher.history[0]?.outcome).toBe('failed');
    await h.redis.del(WA_HISTORY_KEYS.requests(n.id));
  });

  it('waits for the pacing without calling WhatsApp (criterion 13)', async () => {
    const { n, sock } = await connected({ history: { perHour: 2 } });
    await h.redis.zadd(
      WA_HISTORY_KEYS.requests(n.id),
      Date.now() - 1000,
      'a',
      Date.now() - 900,
      'b',
    );
    await enqueueHistoryFetch(h.redis, fetchOf(n), { prefix: h.prefix });
    await new Promise((r) => setTimeout(r, 300));
    expect(sock.historyRequests).toHaveLength(0);
    // what the progress block reads (28-history-progress criteria 9, 10)
    const wait = JSON.parse((await h.redis.get(WA_HISTORY_KEYS.wait(n.id))) ?? 'null');
    expect(wait).toMatchObject({ capped: true, cap: 2 });
    expect(wait.until).toBeGreaterThan(Date.now() + 3_500_000);
    expect(await h.redis.pttl(WA_HISTORY_KEYS.wait(n.id))).toBeGreaterThan(3_500_000);
    expect(JSON.parse((await h.redis.get(WA_HISTORY_KEYS.limits)) ?? 'null')).toEqual({
      perHour: 2,
      intervalMs: 15_000,
    });
    await h.redis.del(WA_HISTORY_KEYS.requests(n.id), WA_HISTORY_KEYS.wait(n.id));
  });

  it('a short interval wait never replaces a live hourly-cap wait (review F2)', async () => {
    const { n, sock } = await connected();
    await h.redis.zadd(WA_HISTORY_KEYS.requests(n.id), Date.now() - 1000, 'a');
    const capped = JSON.stringify({ until: Date.now() + 3_000_000, capped: true, cap: 20 });
    await h.redis.set(WA_HISTORY_KEYS.wait(n.id), capped, 'PX', 3_000_000);
    await enqueueHistoryFetch(h.redis, fetchOf(n), { prefix: h.prefix });
    await new Promise((r) => setTimeout(r, 300));
    expect(sock.historyRequests).toHaveLength(0);
    expect(await h.redis.get(WA_HISTORY_KEYS.wait(n.id))).toBe(capped);
    await h.redis.del(WA_HISTORY_KEYS.requests(n.id), WA_HISTORY_KEYS.wait(n.id));
  });
});

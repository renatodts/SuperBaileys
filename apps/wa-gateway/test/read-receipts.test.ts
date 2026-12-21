import { readFileSync } from 'node:fs';
import { enqueueRead, enqueueSend, waReadQueueName } from '@superbaileys/shared';
import { Queue } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Session } from '../src/session.js';
import { createHarness, FakeSocket, type Harness, targetOf, waitFor } from './harness.js';

// 07-read-receipts criteria 11-13a: the lock holder turns `wa.message.read` into readMessages.

let h: Harness;
const live: Session[] = [];

beforeAll(async () => {
  h = await createHarness();
});
afterEach(async () => {
  await Promise.all(live.splice(0).map((s) => s.stop('shutdown')));
});
afterAll(async () => {
  await h.close();
});

async function startSession(overrides = {}) {
  const n = await h.addNumber('running');
  const s = new Session(targetOf(n), h.deps(overrides), () => {});
  live.push(s);
  expect(await s.start()).toBe(true);
  const sock = FakeSocket.instances.at(-1) as FakeSocket;
  return { n, s, sock };
}

async function connected(overrides = {}) {
  const ctx = await startSession(overrides);
  ctx.sock.open();
  await waitFor(() => h.publisher.statusesOf(ctx.n.id).includes('connected'));
  return ctx;
}

type N = { id: string; agencyId: string; companyId: string };
const KEYS = [
  { chatJid: '5511888887777@s.whatsapp.net', waMessageId: 'IN1' },
  { chatJid: '123456789@lid', waMessageId: 'IN2' },
];
const read = (n: N, now?: Date) =>
  enqueueRead(
    h.redis,
    { numberId: n.id, agencyId: n.agencyId, companyId: n.companyId, keys: KEYS },
    { prefix: h.prefix, ...(now ? { now } : {}) },
  );

describe('read receipts in the gateway', () => {
  it('calls readMessages with each key on its own chat, fromMe false, and nothing else (criteria 8, 11, 13a)', async () => {
    const { n, sock } = await connected();
    await read(n);
    await waitFor(() => sock.reads.length === 1);
    expect(sock.reads[0]).toEqual([
      { remoteJid: '5511888887777@s.whatsapp.net', id: 'IN1', fromMe: false },
      { remoteJid: '123456789@lid', id: 'IN2', fromMe: false },
    ]);
    expect(sock.sent).toHaveLength(0);
  });

  it('a group key carries its author (24-wa-groups criterion 21)', async () => {
    const { n, sock } = await connected();
    await enqueueRead(
      h.redis,
      {
        numberId: n.id,
        agencyId: n.agencyId,
        companyId: n.companyId,
        keys: [{ chatJid: '120363000000000001@g.us', waMessageId: 'G1', participant: '111@lid' }],
      },
      { prefix: h.prefix },
    );
    await waitFor(() => sock.reads.length === 1);
    expect(sock.reads[0]).toEqual([
      { remoteJid: '120363000000000001@g.us', id: 'G1', fromMe: false, participant: '111@lid' },
    ]);
  });

  it('waits while the socket is closed and sends once it opens (criterion 13)', async () => {
    const { n, sock } = await connected();
    sock.close(408);
    await read(n);
    await new Promise((r) => setTimeout(r, 400));
    expect(sock.reads).toHaveLength(0);
    sock.open();
    await waitFor(() => sock.reads.length === 1, 10_000);
  });

  it('drops a job older than 24 h without calling WhatsApp (criterion 13)', async () => {
    const { n, sock } = await connected();
    await read(n, new Date(Date.now() - 24 * 3600 * 1000 - 60_000));
    const queue = new Queue(waReadQueueName(n.id), { connection: h.redis, prefix: h.prefix });
    await waitFor(async () => {
      const c = await queue.getJobCounts('wait', 'active', 'delayed');
      return (c.wait ?? 0) + (c.active ?? 0) + (c.delayed ?? 0) === 0;
    });
    await queue.close();
    expect(sock.reads).toHaveLength(0);
  });

  it('retries a readMessages that threw (criterion 13)', async () => {
    const { n, sock } = await connected();
    sock.failNextRead = true;
    await read(n);
    await waitFor(() => sock.reads.length === 1, 15_000);
  }, 20_000);

  it('does not wait behind the send limiter (criterion 12)', async () => {
    const { n, sock } = await connected({ sendPerMinute: 1 });
    const send = () =>
      enqueueSend(
        h.redis,
        {
          numberId: n.id,
          agencyId: n.agencyId,
          companyId: n.companyId,
          to: '5511888887777',
          text: 'olá',
        },
        { prefix: h.prefix },
      );
    await send();
    await send();
    await waitFor(() => sock.sent.length === 1);
    await read(n);
    await waitFor(() => sock.reads.length === 1);
    expect(sock.sent).toHaveLength(1);
  });

  it('never consumes a number it does not hold: the job waits (criterion 11)', async () => {
    const n = await h.addNumber('running');
    await read(n);
    await new Promise((r) => setTimeout(r, 300));
    const queue = new Queue(waReadQueueName(n.id), { connection: h.redis, prefix: h.prefix });
    expect((await queue.getJobCounts('wait')).wait).toBe(1);
    await queue.close();
  });

  // 42-bot-typing (AD-058) narrows this claim: chat states (`composing`, `paused`) to one chat are
  // allowed; the number itself is never marked `available`
  it('keeps the number offline: markOnlineOnConnect false and never an available presence (criterion 13a)', () => {
    const socketSrc = readFileSync(new URL('../src/socket.ts', import.meta.url), 'utf8');
    const sessionSrc = readFileSync(new URL('../src/session.ts', import.meta.url), 'utf8');
    expect(socketSrc).toContain('markOnlineOnConnect: false');
    expect(socketSrc).not.toMatch(/sendPresenceUpdate\(\s*['"](available|unavailable)/);
    expect(sessionSrc).not.toMatch(/sendPresenceUpdate\(\s*['"](available|unavailable)/);
    expect(socketSrc).toContain("sendPresenceUpdate(state: 'composing' | 'paused', jid: string)");
  });
});

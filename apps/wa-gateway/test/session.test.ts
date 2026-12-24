import { randomUUID } from 'node:crypto';
import { createAuthCipher, schema, withSystem } from '@superbaileys/db';
import { enqueueSend, WA_KEYS, waSendQueueName } from '@superbaileys/shared';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { readCreds, usePostgresAuthState } from '../src/auth-store.js';
import { Session } from '../src/session.js';
import {
  APP_SECRET,
  createHarness,
  FakeSocket,
  type Harness,
  targetOf,
  waitFor,
} from './harness.js';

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

async function startSession(desired: 'running' | 'logout' = 'running', overrides = {}) {
  const n = await h.addNumber(desired);
  let ended = false;
  const s = new Session(targetOf(n), h.deps(overrides), () => {
    ended = true;
  });
  live.push(s);
  expect(await s.start()).toBe(true);
  const sock = FakeSocket.instances.at(-1) as FakeSocket;
  return { n, s, sock, ended: () => ended };
}

const keyRows = (numberId: string) =>
  withSystem(h.owner.db, (tx) =>
    tx.select().from(schema.waAuthKeys).where(eq(schema.waAuthKeys.numberId, numberId)),
  );
const numberRow = async (id: string) =>
  (
    await withSystem(h.owner.db, (tx) =>
      tx.select().from(schema.waNumbers).where(eq(schema.waNumbers.id, id)),
    )
  )[0];

describe('S1: linking by QR and the session in Postgres', () => {
  it('publishes connecting, then the QR (also in Redis for 60 s), then connected with the phone (criterion 3)', async () => {
    const { n, sock } = await startSession();
    expect(sock.connects).toBe(1);
    sock.showQr('QR-1');
    await waitFor(() => h.publisher.statusesOf(n.id).includes('qr'));
    expect(await h.redis.get(WA_KEYS.qr(n.id))).toBe('QR-1');
    const ttl = await h.redis.ttl(WA_KEYS.qr(n.id));
    expect(ttl).toBeGreaterThan(50);
    expect(ttl).toBeLessThanOrEqual(60);
    sock.open('5511999998888:7@s.whatsapp.net');
    await waitFor(() => h.publisher.statusesOf(n.id).includes('connected'));
    const statuses = h.publisher.statuses.filter((e) => e.numberId === n.id);
    expect(statuses[0]).toMatchObject({ status: 'connecting', sessionStart: true });
    expect(statuses.find((e) => e.status === 'qr')?.qr).toBe('QR-1');
    expect(statuses.find((e) => e.status === 'connected')?.phone).toBe('5511999998888');
    expect(new Set(statuses.map((e) => e.sessionToken)).size).toBe(1);
    expect(await h.redis.get(WA_KEYS.qr(n.id))).toBeNull();
  });

  it('persists the creds the socket links with (criterion 5)', async () => {
    const { n, s, sock } = await startSession();
    sock.open();
    await waitFor(
      async () => !!(await readCreds(h.app.db, createAuthCipher(APP_SECRET), n))?.account,
    );
    await s.stop('stopped');
    const creds = await readCreds(h.app.db, createAuthCipher(APP_SECRET), n);
    expect(creds?.me?.id).toBe('5511999998888:7@s.whatsapp.net');
  });

  it('does not start with credentials written under another APP_SECRET (criterion 6)', async () => {
    const n = await h.addNumber('running');
    const other = await usePostgresAuthState(
      h.app.db,
      createAuthCipher('another-secret-0123456789-0123456789'),
      n,
    );
    await other.saveCreds();
    const before = FakeSocket.instances.length;
    const s = new Session(targetOf(n), h.deps(), () => {});
    expect(await s.start()).toBe(true);
    expect(FakeSocket.instances.length).toBe(before);
    await waitFor(() => h.publisher.statusesOf(n.id).includes('disconnected'));
    const last = h.publisher.statuses.filter((e) => e.numberId === n.id).at(-1);
    expect(last).toMatchObject({ status: 'disconnected', reason: 'auth_unreadable' });
    expect((await keyRows(n.id)).length).toBe(1);
    expect((await numberRow(n.id))?.desiredState).toBe('stopped');
    expect(await h.redis.get(WA_KEYS.lock(n.id))).toBeNull();
  });

  it('marks what the Business app sent by itself and logs names only (67, 1, 2)', async () => {
    const { n, sock } = await startSession();
    sock.open();
    sock.stanzas.set('AUTO1', {
      automatic: true,
      shape: 'message[id] biz[auto_response]=greeting',
    });
    sock.stanzas.set('GAUTO', { automatic: true, shape: 'message[id] automated[]' });
    sock.stanzas.set('IN9', { automatic: true, shape: 'message[id] automated[]' });
    const own = { remoteJid: '5511888887777@s.whatsapp.net', fromMe: true };
    const message = { conversation: 'SECRET GREETING' };
    const at = { messageTimestamp: 1_800_000_000, message };
    sock.emit('messages.upsert', {
      type: 'notify',
      messages: [
        { key: { ...own, id: 'AUTO1' }, ...at },
        { key: { ...own, id: 'TYPED1' }, ...at },
        { key: { ...own, id: 'IN9', fromMe: false }, ...at },
        {
          key: {
            id: 'GAUTO',
            remoteJid: '120363000000000009@g.us',
            participant: '5511999998888@s.whatsapp.net',
            fromMe: true,
          },
          ...at,
        },
      ],
    });
    const mine = () => h.publisher.inbound.filter((e) => e.numberId === n.id);
    await waitFor(() => mine().length === 4);
    expect(mine().map((e) => [e.waMessageId, e.automatic])).toEqual([
      ['AUTO1', true],
      ['TYPED1', undefined],
      ['IN9', undefined],
      ['GAUTO', true],
    ]);
    const lines = h.logLines.filter((l) => l.includes('phone message'));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('biz[auto_response]=greeting');
    expect(lines.join()).not.toMatch(/SECRET|5511888887777/);
  });

  it('never logs a QR, pairing code or message text (criterion 8)', async () => {
    const { n, sock } = await startSession();
    sock.showQr('SECRET-QR-STRING');
    sock.open();
    sock.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: { id: 'IN1', remoteJid: '5511888887777@s.whatsapp.net', fromMe: false },
          message: { conversation: 'SECRET MESSAGE TEXT' },
          messageTimestamp: 1_800_000_000,
        },
      ],
    });
    await waitFor(() => h.publisher.inbound.some((e) => e.numberId === n.id));
    const logs = h.logLines.join('\n');
    expect(logs).not.toContain('SECRET-QR-STRING');
    expect(logs).not.toContain('SECRET MESSAGE TEXT');
  });
});

describe('S2: drops, stops and logouts', () => {
  it('reconnects a paired session with backoff and the same keys (criterion 9)', async () => {
    const { n, sock } = await startSession();
    sock.open();
    await waitFor(() => h.publisher.statusesOf(n.id).includes('connected'));
    expect(sock.close(408, 'server', 1)).toBe(1000);
    expect(sock.close(428, 'server', 2)).toBe(2000);
    expect(sock.close(500, 'server', 4)).toBe(8000);
    expect(sock.close(undefined, 'transport', 6)).toBe(30_000);
    expect(sock.close(515, 'server', 1)).toBe(0);
    await waitFor(
      () => h.publisher.statusesOf(n.id).filter((s) => s === 'reconnecting').length === 5,
    );
    sock.open();
    await waitFor(() => h.publisher.statusesOf(n.id).filter((s) => s === 'connected').length === 2);
    expect((await keyRows(n.id)).length).toBeGreaterThan(0);
    expect(h.publisher.statusesOf(n.id)).not.toContain('qr_expired');
  });

  it('stops without logout and keeps the keys (criterion 15)', async () => {
    const { n, s, sock } = await startSession();
    sock.open();
    await waitFor(async () => (await keyRows(n.id)).length > 0);
    await s.stop('stopped');
    expect(sock.destroyed).toBe(true);
    expect(sock.loggedOut).toBe(false);
    expect((await keyRows(n.id)).length).toBeGreaterThan(0);
    expect(h.publisher.statuses.filter((e) => e.numberId === n.id).at(-1)).toMatchObject({
      status: 'disconnected',
      reason: 'stopped',
    });
    expect(await h.redis.get(WA_KEYS.lock(n.id))).toBeNull();
  });

  it.each([
    [401, 'logged_out', '401', 0],
    [411, 'logged_out', '411', 0],
  ])(
    'closes with %i: wipes the keys, parks the number, no reconnect (criterion 17)',
    async (code, status, reason) => {
      const { n, sock, ended } = await startSession();
      sock.open();
      await waitFor(async () => (await keyRows(n.id)).length > 0);
      expect(sock.close(code)).toBe(false);
      await waitFor(ended);
      expect(h.publisher.statuses.filter((e) => e.numberId === n.id).at(-1)).toMatchObject({
        status,
        reason,
      });
      expect(await keyRows(n.id)).toHaveLength(0);
      expect((await numberRow(n.id))?.desiredState).toBe('stopped');
      expect(await h.redis.get(WA_KEYS.lock(n.id))).toBeNull();
    },
  );

  it.each([
    [403, 'forbidden', '403'],
    [440, 'disconnected', 'replaced'],
  ])(
    'closes with %i: keeps the keys, parks the number (criterion 17)',
    async (code, status, reason) => {
      const { n, sock, ended } = await startSession();
      sock.open();
      await waitFor(async () => (await keyRows(n.id)).length > 0);
      expect(sock.close(code)).toBe(false);
      await waitFor(ended);
      expect(h.publisher.statuses.filter((e) => e.numberId === n.id).at(-1)).toMatchObject({
        status,
        reason,
      });
      expect((await keyRows(n.id)).length).toBeGreaterThan(0);
      expect(sock.loggedOut).toBe(false);
      expect((await numberRow(n.id))?.desiredState).toBe('stopped');
    },
  );

  it('does not undo a newer operator command when parking (criterion 17)', async () => {
    const { n, s, sock, ended } = await startSession();
    sock.open();
    await waitFor(() => h.publisher.statusesOf(n.id).includes('connected'));
    await h.owner.db
      .update(schema.waNumbers)
      .set({ desiredVersion: n.desiredVersion + 1 })
      .where(eq(schema.waNumbers.id, n.id));
    expect(s.desiredVersion).toBe(n.desiredVersion);
    sock.close(403);
    await waitFor(ended);
    expect((await numberRow(n.id))?.desiredState).toBe('running');
  });

  it('an unpaired session that closes never reconnects: qr_expired, parked (criterion 18)', async () => {
    const { n, sock, ended } = await startSession();
    sock.showQr();
    // Baileys closes an unpaired socket with 408 'local' when the QR codes run out
    expect(sock.close(408, 'local')).toBe(false);
    await waitFor(ended);
    expect(h.publisher.statuses.filter((e) => e.numberId === n.id).at(-1)).toMatchObject({
      status: 'qr_expired',
      reason: '408',
    });
    expect((await numberRow(n.id))?.desiredState).toBe('stopped');
    expect(await h.redis.get(WA_KEYS.qr(n.id))).toBeNull();
    expect(await h.redis.get(WA_KEYS.lock(n.id))).toBeNull();
  });

  it('a pairing request alone does not count as paired (criterion 18)', async () => {
    const { n, sock, ended } = await startSession();
    await sock.requestPairingCode('5511999998888');
    expect(sock.close(undefined, 'transport')).toBe(false);
    await waitFor(ended);
    expect(h.publisher.statusesOf(n.id).at(-1)).toBe('qr_expired');
  });

  it('wa logout on an open session: logout(), wipe, parked, logged_out requested (criterion 16)', async () => {
    const { n, s, sock } = await startSession();
    sock.open();
    await waitFor(async () => (await keyRows(n.id)).length > 0);
    await s.logout();
    expect(sock.loggedOut).toBe(true);
    expect(await keyRows(n.id)).toHaveLength(0);
    expect(h.publisher.statuses.filter((e) => e.numberId === n.id).at(-1)).toMatchObject({
      status: 'logged_out',
      reason: 'requested',
    });
    expect((await numberRow(n.id))?.desiredState).toBe('stopped');
  });

  it('wa logout with no session running: takes the lock, wipes without a socket (criterion 16)', async () => {
    const n = await h.addNumber('running');
    const auth = await usePostgresAuthState(h.app.db, createAuthCipher(APP_SECRET), n);
    await auth.saveCreds();
    const { setDesiredState } = await import('@superbaileys/db');
    const updated = await setDesiredState(h.owner.db, n.id, 'logout');
    const before = FakeSocket.instances.length;
    const s = new Session(targetOf(updated as typeof n), h.deps(), () => {});
    expect(await s.start()).toBe(true);
    expect(FakeSocket.instances.length).toBe(before);
    expect(await keyRows(n.id)).toHaveLength(0);
    expect(h.publisher.statusesOf(n.id)).toEqual(['connecting', 'logged_out']);
    expect((await numberRow(n.id))?.desiredState).toBe('stopped');
  });

  it('connects a linked number only to log out, and nothing else runs (125 criteria 11, 12)', async () => {
    const { n, s, sock } = await startSession();
    sock.open();
    await waitFor(async () => (await keyRows(n.id)).length > 0);
    const clientMessageId = randomUUID();
    sock.close(428);
    await enqueueSend(
      h.redis,
      {
        numberId: n.id,
        workspaceId: n.workspaceId,
        clientMessageId,
        to: '5511911112222@s.whatsapp.net',
        text: 'late',
      },
      { prefix: h.prefix },
    );
    const inbound = h.publisher.inbound.length;
    const done = s.logout();
    expect(s.logout()).toBe(done);
    await waitFor(() => FakeSocket.instances.at(-1) !== sock);
    const quiet = FakeSocket.instances.at(-1) as FakeSocket;
    expect(sock.destroyed).toBe(true);
    expect(s.isDead()).toBe(false);
    expect(await keyRows(n.id)).not.toHaveLength(0);
    // a drop on the way is tried again
    expect(quiet.close(428)).toBeGreaterThan(0);
    quiet.open();
    quiet.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: { id: 'LATE', remoteJid: '5511911112222@s.whatsapp.net' },
          message: { conversation: 'x' },
        },
      ],
    });
    await done;
    expect([quiet.loggedOut, quiet.destroyed]).toEqual([true, true]);
    expect([quiet.sent, quiet.online, quiet.groupFetches]).toEqual([[], [], 0]);
    expect(h.publisher.inbound).toHaveLength(inbound);
    expect(h.publisher.updates.filter((u) => u.clientMessageId === clientMessageId)).toMatchObject([
      { change: 'failed', reason: 'logged_out' },
    ]);
    expect(await keyRows(n.id)).toHaveLength(0);
    expect((await numberRow(n.id))?.desiredState).toBe('stopped');
  });

  it('sends a heartbeat every interval while connected (criterion 24)', async () => {
    const { n, sock } = await startSession('running', { heartbeatMs: 50 });
    sock.open();
    await waitFor(() => h.publisher.statusesOf(n.id).filter((s) => s === 'heartbeat').length >= 2);
  });

  it('reports a socket Baileys left closed as dead (criterion 27)', async () => {
    const { s, sock } = await startSession();
    sock.open();
    expect(s.isDead()).toBe(false);
    sock.status = 'closed';
    expect(s.isDead()).toBe(true);
  });
});

describe('S2: lock (criteria 12, 13)', () => {
  it('a second session for a held number does not create a socket', async () => {
    const { n } = await startSession();
    const before = FakeSocket.instances.length;
    const second = new Session(targetOf(n), h.deps({ gatewayId: 'gw-other' }), () => {});
    expect(await second.start()).toBe(false);
    expect(FakeSocket.instances.length).toBe(before);
  });

  it('ends the socket without logout when the lock is taken away', async () => {
    const { n, sock, ended } = await startSession('running', { lockTimings: { renewMs: 50 } });
    sock.open();
    await h.redis.set(WA_KEYS.lock(n.id), 'gw-other:someone-else');
    await waitFor(ended, 2000);
    expect(sock.destroyed).toBe(true);
    expect(sock.loggedOut).toBe(false);
    expect(h.publisher.statuses.filter((e) => e.numberId === n.id).at(-1)).toMatchObject({
      status: 'disconnected',
      reason: 'lock_lost',
    });
    expect((await numberRow(n.id))?.desiredState).toBe('running');
    expect((await keyRows(n.id)).length).toBeGreaterThan(0);
    await h.redis.del(WA_KEYS.lock(n.id));
  });
});

describe('S3: sending (criteria 19-21)', () => {
  async function connected(overrides = {}) {
    const ctx = await startSession('running', overrides);
    ctx.sock.open();
    await waitFor(() => h.publisher.statusesOf(ctx.n.id).includes('connected'));
    return ctx;
  }
  const send = (n: { id: string; workspaceId: string }, extra: Record<string, unknown> = {}) =>
    enqueueSend(
      h.redis,
      {
        numberId: n.id,
        workspaceId: n.workspaceId,
        to: '5511888887777',
        text: 'olá',
        ...extra,
      },
      { prefix: h.prefix },
    );
  const updatesFor = (clientMessageId: string) =>
    h.publisher.updates.filter((u) => u.clientMessageId === clientMessageId);

  it('sends a queued text once and reports sent with the WhatsApp id (criterion 20)', async () => {
    const { n, sock } = await connected();
    const job = await send(n, { quotedId: 'QUOTED1' });
    await waitFor(() => updatesFor(job.clientMessageId).length === 1);
    expect(sock.sent).toEqual([
      { jid: '5511888887777@s.whatsapp.net', content: { text: 'olá' }, quotedId: 'QUOTED1' },
    ]);
    expect(updatesFor(job.clientMessageId)[0]).toMatchObject({
      change: 'sent',
      waMessageId: 'WAMSG1',
      fromMe: true,
    });
  });

  it('a quote carries its text and whether it was ours (03-inbox criterion 16, door 7)', async () => {
    const { n, sock } = await connected();
    const job = await send(n, { quoted: { id: 'Q2', fromMe: true, text: 'nossa mensagem' } });
    await waitFor(() => updatesFor(job.clientMessageId).length === 1);
    expect(sock.sent.at(-1)).toMatchObject({
      quotedId: 'Q2',
      quoted: { fromMe: true, text: 'nossa mensagem' },
    });
  });

  it('a repeat of the same clientMessageId after completion sends nothing new (criterion 20)', async () => {
    const { n, sock } = await connected();
    const id = randomUUID();
    await send(n, { clientMessageId: id });
    await waitFor(() => updatesFor(id).length === 1);
    await send(n, { clientMessageId: id });
    await waitFor(() => updatesFor(id).length === 2);
    expect(sock.sent).toHaveLength(1);
    const [a, b] = updatesFor(id);
    expect(a?.change).toBe('sent');
    expect(b).toMatchObject({ change: 'sent', waMessageId: a?.waMessageId });
  });

  it('a job interrupted mid-send is never resent (criterion 21)', async () => {
    const { n, sock } = await connected();
    const id = randomUUID();
    await h.redis.set(WA_KEYS.sent(id), 'pending', 'EX', 60);
    await send(n, { clientMessageId: id });
    await waitFor(() => updatesFor(id).length === 1);
    expect(updatesFor(id)[0]).toMatchObject({ change: 'failed', reason: 'send_interrupted' });
    expect(sock.sent).toHaveLength(0);
  });

  it('refuses expired jobs and invalid recipients without sending (criterion 21)', async () => {
    const { n, sock } = await connected();
    const expired = await send(n, { expiresAt: new Date(Date.now() - 1000) }).catch(() => null);
    // enqueueSend accepts an expiry in the past; the gateway refuses it
    if (expired) await waitFor(() => updatesFor(expired.clientMessageId).length === 1);
    if (expired)
      expect(updatesFor(expired.clientMessageId)[0]).toMatchObject({
        change: 'failed',
        reason: 'expired',
      });
    const queue = new Queue(waSendQueueName(n.id), { connection: h.redis, prefix: h.prefix });
    const bad = randomUUID();
    await queue.add(
      'wa.message.send',
      {
        type: 'wa.message.send',
        numberId: n.id,
        workspaceId: n.workspaceId,
        at: new Date().toISOString(),
        clientMessageId: bad,
        to: 'status@broadcast',
        text: 'x',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      { jobId: bad, removeOnComplete: true },
    );
    await waitFor(() => updatesFor(bad).length === 1);
    expect(updatesFor(bad)[0]).toMatchObject({ change: 'failed', reason: 'invalid_recipient' });
    expect(sock.sent).toHaveLength(0);
    await queue.close();
  });

  it('holds jobs while disconnected and sends them after the reconnect (criterion 19)', async () => {
    const { n, sock } = await connected();
    sock.close(408);
    const job = await send(n);
    await new Promise((r) => setTimeout(r, 300));
    expect(sock.sent).toHaveLength(0);
    sock.open();
    await waitFor(() => updatesFor(job.clientMessageId).length === 1, 10_000);
    expect(sock.sent).toHaveLength(1);
  });

  it('limits sends per minute per number (criterion 19)', async () => {
    const ctx = await startSession('running', { sendPerMinute: 3 });
    ctx.sock.open();
    await waitFor(() => h.publisher.statusesOf(ctx.n.id).includes('connected'));
    for (let i = 0; i < 5; i++) await send(ctx.n);
    await waitFor(() => ctx.sock.sent.length === 3);
    await new Promise((r) => setTimeout(r, 1000));
    expect(ctx.sock.sent).toHaveLength(3);
  });

  it('fails every waiting job with logged_out when the number logs out (criterion 21)', async () => {
    const { n, s, sock } = await connected({ unlinkWaitMs: 50 });
    sock.close(408); // pause sending
    const a = await send(n);
    const b = await send(n);
    // a job of a later version is reported too, whoever gets to it (59-inbox-media-v2 criterion 20)
    const later = { ...b, clientMessageId: randomUUID(), media: { key: 'k', kind: 'hologram' } };
    const q = new Queue(waSendQueueName(n.id), { connection: h.redis, prefix: h.prefix });
    await q.add('wa.message.send', later);
    await q.close();
    await s.logout();
    await waitFor(() => updatesFor(later.clientMessageId).length === 1);
    expect(updatesFor(later.clientMessageId)[0]?.change).toBe('failed');
    expect(updatesFor(a.clientMessageId)).toMatchObject([
      { change: 'failed', reason: 'logged_out' },
    ]);
    expect(updatesFor(b.clientMessageId)).toMatchObject([
      { change: 'failed', reason: 'logged_out' },
    ]);
    expect(sock.sent).toHaveLength(0);
  });
});

describe('S3: events from WhatsApp (criteria 22, 23)', () => {
  it('publishes inbound one-to-one and group messages and updates (24-wa-groups criterion 1)', async () => {
    const { n, sock } = await startSession();
    sock.open();
    sock.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: {
            id: 'G1',
            remoteJid: '120363000000000000@g.us',
            participant: '551177@s.whatsapp.net',
          },
          message: { conversation: 'grupo' },
        },
        {
          key: {
            id: 'D1',
            remoteJid: '5511888887777@s.whatsapp.net',
            remoteJidAlt: '99887766@lid',
          },
          message: { conversation: 'oi' },
          pushName: 'Ana',
          messageTimestamp: 1_800_000_000,
        },
      ],
    });
    sock.emit('messages.update', [
      {
        key: { id: 'WAMSG1', remoteJid: '5511888887777@s.whatsapp.net', fromMe: true },
        update: { status: 4 },
      },
    ]);
    await waitFor(
      () =>
        h.publisher.inbound.some((e) => e.numberId === n.id) &&
        h.publisher.updates.some((u) => u.numberId === n.id),
    );
    await waitFor(() => h.publisher.inbound.filter((e) => e.numberId === n.id).length === 2);
    const inbound = h.publisher.inbound.filter((e) => e.numberId === n.id);
    expect(inbound.find((e) => e.waMessageId === 'G1')).toMatchObject({
      chatJid: '120363000000000000@g.us',
      sender: { jid: '551177@s.whatsapp.net' },
    });
    expect(inbound.find((e) => e.waMessageId === 'D1')).toMatchObject({
      waMessageId: 'D1',
      kind: 'text',
      text: 'oi',
      chatJidAlt: '99887766@lid',
      pushName: 'Ana',
      offline: false,
    });
    expect(h.publisher.updates.find((u) => u.numberId === n.id)).toMatchObject({
      waMessageId: 'WAMSG1',
      change: 'read',
    });
  });
});

describe('S4: pairing code (criterion 26)', () => {
  it('asks WhatsApp for a code instead of showing the QR when a pairing was requested', async () => {
    const n = await h.addNumber('running');
    await h.redis.set(
      WA_KEYS.pairRequest(n.id),
      JSON.stringify({ phone: '5511999998888' }),
      'EX',
      60,
    );
    const s = new Session(targetOf(n), h.deps(), () => {});
    live.push(s);
    await s.start();
    const sock = FakeSocket.instances.at(-1) as FakeSocket;
    sock.showQr('QR-X');
    await waitFor(() => h.publisher.statusesOf(n.id).includes('pairing_code'));
    expect(sock.pairingPhones).toEqual(['5511999998888']);
    expect(
      h.publisher.statuses.find((e) => e.numberId === n.id && e.status === 'pairing_code')
        ?.pairingCode,
    ).toBe('ABCD1234');
    expect(h.publisher.statusesOf(n.id)).not.toContain('qr');
    expect(await h.redis.get(WA_KEYS.pairCode(n.id))).toBe('ABCD1234');
    expect(await h.redis.get(WA_KEYS.pairRequest(n.id))).toBeNull();
    sock.open();
    await waitFor(() => h.publisher.statusesOf(n.id).includes('connected'));
  });

  it('handles a pairing request that arrives while the QR is already showing', async () => {
    const { n, s, sock } = await startSession();
    sock.showQr('QR-Y');
    await waitFor(() => h.publisher.statusesOf(n.id).includes('qr'));
    await h.redis.set(
      WA_KEYS.pairRequest(n.id),
      JSON.stringify({ phone: '5511777776666' }),
      'EX',
      60,
    );
    expect(await s.maybeRequestPairing()).toBe(true);
    expect(sock.pairingPhones).toEqual(['5511777776666']);
    expect(await h.redis.get(WA_KEYS.qr(n.id))).toBeNull();
  });
});

describe('review fixes', () => {
  it('never creates a socket when the lock was lost while the session was starting', async () => {
    const n = await h.addNumber('running');
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const base = h.publisher.asPublisher();
    const gated = {
      ...base,
      status: async (e: Parameters<typeof base.status>[0]) => {
        if (e.status === 'connecting') await gate;
        return base.status(e);
      },
    } as typeof base;
    const before = FakeSocket.instances.length;
    let ended = false;
    const s = new Session(
      targetOf(n),
      h.deps({ publisher: gated, lockTimings: { renewMs: 50, staleMs: 200 } }),
      () => {
        ended = true;
      },
    );
    const starting = s.start();
    await waitFor(async () => (await h.redis.get(WA_KEYS.lock(n.id))) !== null);
    await h.redis.del(WA_KEYS.lock(n.id));
    await waitFor(() => ended, 2000);
    release();
    await starting;
    expect(FakeSocket.instances.length).toBe(before);
  });

  it('a repeat of a sent message after its expiry still reports sent (criterion 20)', async () => {
    const { n, sock } = await startSession();
    sock.open();
    await waitFor(() => h.publisher.statusesOf(n.id).includes('connected'));
    const input = {
      numberId: n.id,
      workspaceId: n.workspaceId,
      to: '5511888887777',
      text: 'olá',
      clientMessageId: randomUUID(),
      expiresAt: new Date(Date.now() + 400),
    };
    await enqueueSend(h.redis, input, { prefix: h.prefix });
    const mine = () =>
      h.publisher.updates.filter((u) => u.clientMessageId === input.clientMessageId);
    await waitFor(() => mine().length === 1);
    await new Promise((r) => setTimeout(r, 500));
    await enqueueSend(h.redis, input, { prefix: h.prefix });
    await waitFor(() => mine().length === 2);
    expect(mine().map((u) => u.change)).toEqual(['sent', 'sent']);
    expect(sock.sent).toHaveLength(1);
  });
});

describe('24-wa-groups: groups in the session', () => {
  const GROUP = '120363000000000009@g.us';
  const ANA = '111111111111111@lid';
  const BIA = '222222222222222@lid';
  const metaOf = (participants: { id: string; admin?: 'admin' | null }[], id = GROUP) => ({
    id,
    subject: 'Clientes',
    desc: '',
    announce: false,
    restrict: false,
    size: participants.length,
    participants,
  });
  const groupsOf = (numberId: string) => h.publisher.groups.filter((g) => g.numberId === numberId);

  async function connectedWithGroup() {
    const n = await h.addNumber('running');
    const s = new Session(targetOf(n), h.deps(), () => undefined);
    live.push(s);
    expect(await s.start()).toBe(true);
    const sock = FakeSocket.instances.at(-1) as FakeSocket;
    sock.groups = {
      [GROUP]: metaOf([
        { id: ANA },
        { id: BIA },
        { id: '5511999998888@s.whatsapp.net', admin: 'admin' },
      ]) as never,
    };
    sock.open();
    await waitFor(() => groupsOf(n.id).some((g) => g.kind === 'all'));
    return { n, s, sock };
  }

  it('fetches every group on open: a snapshot each, then the full list (criteria 10, 32)', async () => {
    const { n, sock } = await connectedWithGroup();
    expect(sock.groupFetches).toBe(1);
    const events = groupsOf(n.id);
    expect(events.map((e) => e.kind)).toEqual(['snapshot', 'all']);
    expect(events[0]).toMatchObject({ groupJid: GROUP, subject: 'Clientes', selfAdmin: true });
    expect(events[1]).toMatchObject({ groupJids: [GROUP] });
  });

  it('a failed fetch publishes no list, so nothing is marked as left (criterion 32)', async () => {
    const n = await h.addNumber('running');
    const s = new Session(targetOf(n), h.deps(), () => undefined);
    live.push(s);
    await s.start();
    const sock = FakeSocket.instances.at(-1) as FakeSocket;
    sock.failGroupFetch = true;
    sock.open();
    await waitFor(() => sock.groupFetches === 1);
    await new Promise((r) => setTimeout(r, 200));
    expect(groupsOf(n.id)).toEqual([]);
  });

  it('an unknown group is fetched once; mentions of everyone else count as everyone (criteria 11, 16)', async () => {
    const { n, sock } = await connectedWithGroup();
    const OTHER = '120363000000000010@g.us';
    sock.groups[OTHER] = metaOf([{ id: ANA }], OTHER) as never;
    const upsert = (id: string, remoteJid: string, mentionedJid: string[] = []) =>
      sock.emit('messages.upsert', {
        type: 'notify',
        messages: [
          {
            key: { id, remoteJid, participant: ANA },
            message: { extendedTextMessage: { text: 'oi', contextInfo: { mentionedJid } } },
            messageTimestamp: 1_800_000_000,
          },
        ],
      });
    upsert('U1', OTHER);
    upsert('U2', OTHER);
    await waitFor(() => groupsOf(n.id).some((g) => g.groupJid === OTHER));
    expect(sock.groupMetadataCalls).toEqual([OTHER]);
    upsert('U3', GROUP, [BIA, '5511999998888@s.whatsapp.net']);
    await waitFor(() => h.publisher.inbound.some((e) => e.waMessageId === 'U3'));
    expect(h.publisher.inbound.find((e) => e.waMessageId === 'U3')).toMatchObject({
      mentionAll: true,
      mentionsMe: true,
    });
  });

  it('participant and group changes become events; the number removed drops its cache (criteria 10, 12, 31)', async () => {
    const { n, sock } = await connectedWithGroup();
    sock.emit('groups.update', [{ id: GROUP, subject: 'Novo nome' }]);
    sock.emit('group-participants.update', {
      id: GROUP,
      author: ANA,
      participants: [{ id: BIA }],
      action: 'remove',
    });
    sock.emit('group-participants.update', {
      id: GROUP,
      author: ANA,
      participants: [{ id: '5511999998888@s.whatsapp.net' }],
      action: 'remove',
    });
    await waitFor(() => groupsOf(n.id).length === 5);
    expect(groupsOf(n.id).slice(2)).toMatchObject([
      { kind: 'patch', subject: 'Novo nome' },
      { kind: 'participants', action: 'remove', participants: [{ jid: BIA }] },
      { kind: 'participants', action: 'remove', self: 'removed' },
    ]);
    // Added back: the whole group is fetched again, outside the hourly limit.
    sock.emit('group-participants.update', {
      id: GROUP,
      author: ANA,
      participants: [{ id: '5511999998888@s.whatsapp.net' }],
      action: 'add',
    });
    await waitFor(() => groupsOf(n.id).some((g) => g.self === 'added'));
  });

  it('sends to a group with mentions and the quoted author; reads carry the participant (criteria 17, 18, 21)', async () => {
    const { n, sock } = await connectedWithGroup();
    const job = await enqueueSend(
      h.redis,
      {
        numberId: n.id,
        workspaceId: n.workspaceId,
        to: GROUP,
        text: '@Ana olá',
        mentions: [ANA],
        quoted: { id: 'Q1', fromMe: false, text: 'pergunta', participant: ANA },
      },
      { prefix: h.prefix },
    );
    await waitFor(() => h.publisher.updates.some((u) => u.clientMessageId === job.clientMessageId));
    expect(sock.sent.at(-1)).toMatchObject({
      jid: GROUP,
      content: { text: '@Ana olá', mentions: [ANA] },
      quotedId: 'Q1',
      quotedParticipant: ANA,
    });
  });
});

describe('polls (62-special-messages criteria 14, 15)', () => {
  const group = '120363000000000000@g.us';
  it('sends a poll with one or any number of choices', async () => {
    const { n, sock } = await startSession();
    sock.open();
    for (const multiple of [false, true]) {
      await enqueueSend(
        h.redis,
        {
          numberId: n.id,
          workspaceId: n.workspaceId,
          to: '5511888887777',
          poll: { question: 'Dia?', options: ['Seg', 'Ter'], multiple },
        },
        { prefix: h.prefix },
      );
    }
    await waitFor(() => sock.sent.length === 2);
    expect(sock.sent.map((s) => s.content)).toEqual([
      { poll: { name: 'Dia?', values: ['Seg', 'Ter'], selectableCount: 1 } },
      { poll: { name: 'Dia?', values: ['Seg', 'Ter'], selectableCount: 0 } },
    ]);
  });

  it('publishes every vote of a burst, and no message for them', async () => {
    const { n, sock } = await startSession();
    sock.open();
    const ids = ['V1', 'V2', 'V3', 'V4'];
    for (const id of ids.slice(0, 3)) {
      sock.votes[id] = { pollId: 'POLL', pollFromMe: true, hashes: ['a'.repeat(64)], atMs: 1e12 };
    }
    sock.emit('messages.upsert', {
      type: 'append',
      messages: ids.map((id, i) => ({
        key: { id, remoteJid: group, participant: `55${i}@s.whatsapp.net` },
        message: { pollUpdateMessage: {} },
      })),
    });
    const votes = () =>
      h.publisher.updates.filter((u) => u.numberId === n.id && u.change === 'poll_vote');
    await waitFor(() => votes().length === 3);
    expect(votes().map((u) => u.vote?.voter)).toEqual(
      [0, 1, 2].map((i) => `55${i}@s.whatsapp.net`),
    );
    expect(h.publisher.inbound.some((e) => e.numberId === n.id)).toBe(false);
  });
});

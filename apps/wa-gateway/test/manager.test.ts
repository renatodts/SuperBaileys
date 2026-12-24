import { createAuthCipher, schema, setDesiredState, withSystem } from '@superbaileys/db';
import { SUBSCRIBER_REDIS, WA_KEYS } from '@superbaileys/shared';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { usePostgresAuthState } from '../src/auth-store.js';
import { GatewayManager } from '../src/manager.js';
import type { SessionDeps } from '../src/session.js';
import {
  APP_SECRET,
  createHarness,
  FakeSocket,
  type Harness,
  REDIS_URL,
  waitFor,
} from './harness.js';

let h: Harness;
const managers: GatewayManager[] = [];
const subscribers: Redis[] = [];

beforeAll(async () => {
  h = await createHarness();
});
afterEach(async () => {
  await Promise.all(managers.splice(0).map((m) => m.shutdown()));
  for (const s of subscribers.splice(0)) s.disconnect();
  await withSystem(h.owner.db, (tx) =>
    tx.update(schema.waNumbers).set({ desiredState: 'stopped' }),
  );
});
afterAll(async () => {
  await h.close();
});

async function startManager(
  gatewayId: string,
  overrides: Partial<SessionDeps> = {},
  reconcileMs = 60_000,
) {
  const subscriber = new Redis(REDIS_URL, SUBSCRIBER_REDIS);
  subscribers.push(subscriber);
  const m = new GatewayManager(h.deps({ gatewayId, ...overrides }), { reconcileMs, subscriber });
  managers.push(m);
  await m.start();
  return m;
}

/** Links a number as a phone would: stored, paired creds. */
async function pairedNumber() {
  const n = await h.addNumber('stopped');
  const auth = await usePostgresAuthState(h.app.db, createAuthCipher(APP_SECRET), n);
  auth.state.creds.me = { id: '5511999998888:7@s.whatsapp.net' };
  auth.state.creds.account = { details: Buffer.from('dev') };
  await auth.saveCreds();
  return n;
}

describe('GatewayManager (criteria 2, 10, 11, 12, 14, 15, 16, 27)', () => {
  it('starts a number within 2 seconds of a connect nudge (criterion 2)', async () => {
    const m = await startManager('gw-a');
    const n = await h.addNumber('stopped');
    await setDesiredState(h.owner.db, n.id, 'running');
    const t0 = Date.now();
    await h.redis.publish(WA_KEYS.control, JSON.stringify({ numberId: n.id }));
    await waitFor(() => m.sessions.get(n.id)?.isEnded === false, 2000);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(await h.redis.get(WA_KEYS.lock(n.id))).toMatch(/^gw-a:/);
  });

  it('resumes stored, paired sessions on boot without a QR (criterion 11)', async () => {
    const n = await pairedNumber();
    await setDesiredState(h.owner.db, n.id, 'running');
    const before = FakeSocket.instances.length;
    const m = await startManager('gw-a');
    expect(m.sessions.has(n.id)).toBe(true);
    const sock = FakeSocket.instances.slice(before).at(-1) as FakeSocket;
    expect(sock.options.auth.creds.account).toBeTruthy();
    expect(sock.options.auth.creds.me?.id).toBe('5511999998888:7@s.whatsapp.net');
    sock.open();
    await waitFor(() => h.publisher.statusesOf(n.id).includes('connected'));
    expect(h.publisher.statusesOf(n.id)).not.toContain('qr');
  });

  it('two gateways booting on one running number: exactly one socket (criterion 12)', async () => {
    const n = await h.addNumber('running');
    const before = FakeSocket.instances.length;
    const [a, b] = await Promise.all([startManager('gw-a'), startManager('gw-b')]);
    const holders = [a, b].filter((m) => m.sessions.has(n.id));
    expect(holders).toHaveLength(1);
    expect(FakeSocket.instances.length - before).toBe(1);
  });

  it('another gateway takes over after the holder dies without releasing (criterion 14)', async () => {
    const n = await pairedNumber();
    await setDesiredState(h.owner.db, n.id, 'running');
    const timings = { ttlMs: 600, renewMs: 200, staleMs: 400 };
    const a = await startManager('gw-a', { lockTimings: timings }, 200);
    expect(a.sessions.has(n.id)).toBe(true);
    // gateway A "dies": its renewals stop, nothing is released
    const sessionA = a.sessions.get(n.id) as unknown as { lock: { stopTimer: () => void } };
    sessionA.lock.stopTimer();
    const b = await startManager('gw-b', { lockTimings: timings }, 200);
    await waitFor(
      async () => /^gw-b:/.test((await h.redis.get(WA_KEYS.lock(n.id))) ?? ''),
      timings.ttlMs + 1000,
    );
    expect(b.sessions.get(n.id)?.isEnded).toBe(false);
    a.sessions.clear();
  });

  it('stops a held number when its desired state becomes stopped (criterion 15)', async () => {
    const m = await startManager('gw-a', {}, 100);
    const n = await h.addNumber('running');
    await m.reconcile();
    const sock = FakeSocket.instances.at(-1) as FakeSocket;
    await setDesiredState(h.owner.db, n.id, 'stopped');
    await waitFor(() => !m.sessions.has(n.id), 2000);
    expect(sock.destroyed).toBe(true);
    expect(sock.loggedOut).toBe(false);
    expect(await h.redis.get(WA_KEYS.lock(n.id))).toBeNull();
  });

  it('logs out a held number on request (criterion 16)', async () => {
    const m = await startManager('gw-a');
    const n = await pairedNumber();
    await setDesiredState(h.owner.db, n.id, 'running');
    await m.reconcile();
    const sock = FakeSocket.instances.at(-1) as FakeSocket;
    sock.open();
    await waitFor(() => h.publisher.statusesOf(n.id).includes('connected'));
    await setDesiredState(h.owner.db, n.id, 'logout');
    await m.reconcile();
    expect(sock.loggedOut).toBe(true);
    const keys = await withSystem(h.owner.db, (tx) =>
      tx.select().from(schema.waAuthKeys).where(eq(schema.waAuthKeys.numberId, n.id)),
    );
    expect(keys).toHaveLength(0);
    expect(h.publisher.statuses.filter((e) => e.numberId === n.id).at(-1)).toMatchObject({
      status: 'logged_out',
      reason: 'requested',
    });
  });

  it('unlinks numbers that are offline beside each other, and deletes the keys anyway (127 criterion 11)', async () => {
    const [opens, silent, waits] = [
      await pairedNumber(),
      await pairedNumber(),
      await pairedNumber(),
    ];
    const keys = async (id: string) =>
      withSystem(h.owner.db, (tx) =>
        tx.$count(schema.waAuthKeys, eq(schema.waAuthKeys.numberId, id)),
      );
    const socketOf = async (id: string, m: GatewayManager) => {
      const held = () => m.sessions.get(id) as unknown as { sock?: FakeSocket } | undefined;
      await waitFor(() => !!held()?.sock);
      return held()?.sock as FakeSocket;
    };
    const m = await startManager('gw-a', { unlinkWaitMs: 600 });
    for (const n of [opens, silent]) await setDesiredState(h.owner.db, n.id, 'logout');
    await m.reconcile();
    const [first, second] = [await socketOf(opens.id, m), await socketOf(silent.id, m)];
    await m.reconcile(); // asked again: the same logout
    expect(await socketOf(silent.id, m)).toBe(second);
    first.open();
    await waitFor(() => !m.sessions.has(opens.id));
    expect(first.loggedOut).toBe(true);
    expect(m.sessions.has(silent.id)).toBe(true);
    await waitFor(() => !m.sessions.has(silent.id));
    expect([second.loggedOut, second.destroyed]).toEqual([false, true]);
    expect([await keys(opens.id), await keys(silent.id)]).toEqual([0, 0]);

    // a gateway that stops meanwhile leaves the number to the next one
    const b = await startManager('gw-b');
    await setDesiredState(h.owner.db, waits.id, 'logout');
    await b.reconcile();
    const third = await socketOf(waits.id, b);
    await b.shutdown();
    expect([third.loggedOut, third.destroyed]).toEqual([false, true]);
    expect(await keys(waits.id)).toBeGreaterThan(0);
    expect(await h.redis.get(WA_KEYS.lock(waits.id))).toBeNull();
  });

  it('drops a session whose socket Baileys left closed, then starts it again (criterion 27)', async () => {
    const m = await startManager('gw-a');
    const n = await h.addNumber('running');
    await m.reconcile();
    const first = FakeSocket.instances.at(-1) as FakeSocket;
    first.status = 'closed';
    await m.reconcile(); // drops the dead session and releases the lock
    await m.reconcile(); // starts it again
    expect(m.sessions.has(n.id)).toBe(true);
    expect(FakeSocket.instances.at(-1)).not.toBe(first);
    expect(first.destroyed).toBe(true);
  });

  it('shutdown ends every socket without logout, releases locks, keeps keys (criterion 10)', async () => {
    const m = await startManager('gw-a');
    const n = await pairedNumber();
    await setDesiredState(h.owner.db, n.id, 'running');
    await m.reconcile();
    const sock = FakeSocket.instances.at(-1) as FakeSocket;
    sock.open();
    const t0 = Date.now();
    await m.shutdown();
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(sock.destroyed).toBe(true);
    expect(sock.loggedOut).toBe(false);
    expect(await h.redis.get(WA_KEYS.lock(n.id))).toBeNull();
    const keys = await withSystem(h.owner.db, (tx) =>
      tx.select().from(schema.waAuthKeys).where(eq(schema.waAuthKeys.numberId, n.id)),
    );
    expect(keys.length).toBeGreaterThan(0);
    const row = await withSystem(h.owner.db, (tx) =>
      tx.select().from(schema.waNumbers).where(eq(schema.waNumbers.id, n.id)),
    );
    expect(row[0]?.desiredState).toBe('running');
  });
});

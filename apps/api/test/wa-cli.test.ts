import { randomBytes, randomUUID } from 'node:crypto';
import {
  authKeyAad,
  createAuthCipher,
  createDb,
  type DbHandle,
  schema,
  withSystem,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { SUBSCRIBER_REDIS, WA_KEYS, waSendQueueName } from '@superbaileys/shared';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runWaCli, type WaCliContext } from '../src/cli/wa-commands.js';

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const APP_SECRET = 'test-app-secret-0123456789-0123456789';
const prefix = `test-${randomBytes(4).toString('hex')}`;
let tdb: TestDatabase;
let owner: DbHandle;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
let companyId = '';

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
});
afterAll(async () => {
  redis.disconnect();
  await owner.close();
  await tdb.drop();
});

async function run(args: string[]) {
  const lines: string[] = [];
  const ctx: WaCliContext = {
    ownerDb: owner.db,
    redis,
    cipher: createAuthCipher(APP_SECRET),
    out: (l) => lines.push(l),
    production: false,
    pollMs: 20,
    queuePrefix: prefix,
  };
  const code = await runWaCli(args, ctx);
  return { code, out: lines.join('\n') };
}

const numberRow = async (id: string) =>
  (
    await withSystem(owner.db, (tx) =>
      tx.select().from(schema.waNumbers).where(eq(schema.waNumbers.id, id)),
    )
  )[0];

/** Plays the gateway and worker: after a delay, shows a QR, then marks the number connected. */
function simulateLink(numberId: string, opts: { pairCode?: string } = {}) {
  return (async () => {
    await new Promise((r) => setTimeout(r, 60));
    if (opts.pairCode) await redis.set(WA_KEYS.pairCode(numberId), opts.pairCode, 'EX', 60);
    else await redis.set(WA_KEYS.qr(numberId), 'qr-payload', 'EX', 60);
    await new Promise((r) => setTimeout(r, 80));
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.waNumbers)
        .set({ status: 'connected', phone: '5511999998888', lastStatusAt: new Date() })
        .where(eq(schema.waNumbers.id, numberId)),
    );
  })();
}

async function addNumber(): Promise<string> {
  const { code, out } = await run(['add', '--company', companyId, '--label', 'Vendas']);
  expect(code).toBe(0);
  return out.trim();
}

describe('wa CLI', () => {
  it('seed creates a dev agency and company once', async () => {
    const first = await run(['seed']);
    const second = await run(['seed']);
    expect(first.code).toBe(0);
    expect(second.out).toBe(first.out);
    companyId = /company (\S+)/.exec(first.out)?.[1] ?? '';
    expect(companyId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('add registers a stopped, idle number and prints its id (criterion 1)', async () => {
    const id = await addNumber();
    expect(await numberRow(id)).toMatchObject({
      label: 'Vendas',
      desiredState: 'stopped',
      status: 'idle',
      companyId,
    });
  });

  it('add with an unknown company exits 1 with "company not found" (criterion 1)', async () => {
    expect(await run(['add', '--company', randomUUID(), '--label', 'x'])).toEqual({
      code: 1,
      out: 'company not found',
    });
  });

  it('connect sets running, nudges, prints the QR, then "connected <phone>" (criteria 2, 3)', async () => {
    const id = await addNumber();
    const sub = new Redis(REDIS_URL, SUBSCRIBER_REDIS);
    const nudges: string[] = [];
    await sub.subscribe(WA_KEYS.control);
    sub.on('message', (_c, m) => nudges.push(m));
    const link = simulateLink(id);
    const { code, out } = await run(['connect', id, '--timeout', '5']);
    await link;
    expect(code).toBe(0);
    expect(out).toMatch(/connected 5511999998888$/);
    expect(out.split('\n').length).toBeGreaterThan(5); // the terminal QR
    expect((await numberRow(id))?.desiredState).toBe('running');
    expect(nudges).toContain(JSON.stringify({ numberId: id }));
    sub.disconnect();
  });

  it('connect exits 2 when nothing connects before the timeout (criterion 3)', async () => {
    const id = await addNumber();
    const { code, out } = await run(['connect', id, '--timeout', '0.2']);
    expect(code).toBe(2);
    expect(out).toContain('timed out');
  });

  it('connect on an unknown number exits 1', async () => {
    expect((await run(['connect', randomUUID()])).code).toBe(1);
  });

  it('pair validates the phone, refuses a linked number, prints the code (criterion 26)', async () => {
    const id = await addNumber();
    expect(await run(['pair', id, '--phone', '12345'])).toEqual({ code: 1, out: 'invalid phone' });
    const link = simulateLink(id, { pairCode: 'ABCD1234' });
    const { code, out } = await run(['pair', id, '--phone', '5511999998888', '--timeout', '5']);
    await link;
    expect(code).toBe(0);
    expect(out).toContain('pairing code: ABCD1234');
    expect(out).toMatch(/connected 5511999998888$/);

    // stored creds with `account`: already linked
    const linked = await addNumber();
    const row = await numberRow(linked);
    const cipher = createAuthCipher(APP_SECRET);
    await withSystem(owner.db, (tx) =>
      tx.insert(schema.waAuthKeys).values({
        numberId: linked,
        agencyId: row?.agencyId as string,
        companyId,
        type: 'creds',
        keyId: 'creds',
        value: cipher.encrypt(
          Buffer.from(JSON.stringify({ account: { details: 'x' } })),
          authKeyAad(linked, 'creds', 'creds'),
        ),
      }),
    );
    expect(await run(['pair', linked, '--phone', '5511999998888'])).toEqual({
      code: 1,
      out: 'already linked',
    });
  });

  it('send queues a text on the number queue; an invalid recipient exits 1', async () => {
    const id = await addNumber();
    expect(await run(['send', id, '--to', 'status@broadcast', '--text', 'x'])).toEqual({
      code: 1,
      out: 'invalid recipient',
    });
    const { code, out } = await run(['send', id, '--to', '5511888887777', '--text', 'olá']);
    expect(code).toBe(0);
    const clientMessageId = out.replace('queued ', '');
    const q = new Queue(waSendQueueName(id), { connection: redis, prefix });
    expect((await q.getJob(clientMessageId))?.data).toMatchObject({
      to: '5511888887777',
      text: 'olá',
    });
    await q.obliterate({ force: true });
    await q.close();
  });

  it('stop and logout record the intent (criteria 15, 16)', async () => {
    const id = await addNumber();
    expect((await run(['stop', id])).out).toBe('stop requested');
    expect((await numberRow(id))?.desiredState).toBe('stopped');
    expect((await run(['logout', id])).out).toBe('logout requested');
    expect((await numberRow(id))?.desiredState).toBe('logout');
  });

  it('list --problems prints only numbers that need someone (criterion 24)', async () => {
    const ok = await addNumber();
    const bad = await addNumber();
    await withSystem(owner.db, async (tx) => {
      await tx.update(schema.waNumbers).set({ desiredState: 'stopped' });
      await tx
        .update(schema.waNumbers)
        .set({ desiredState: 'running', status: 'connected', lastSeenAt: new Date() })
        .where(eq(schema.waNumbers.id, ok));
      await tx
        .update(schema.waNumbers)
        .set({ status: 'logged_out', statusReason: '401' })
        .where(eq(schema.waNumbers.id, bad));
    });
    const { code, out } = await run(['list', '--problems']);
    expect(code).toBe(0);
    expect(out).toContain(bad);
    expect(out).not.toContain(ok);
    expect((await run(['list'])).out).toContain(ok);
  });

  it('connect on a number that is already connected and alive returns at once (review fix)', async () => {
    const id = await addNumber();
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.waNumbers)
        .set({
          desiredState: 'running',
          status: 'connected',
          phone: '5511999998888',
          lastStatusAt: new Date(Date.now() - 3_600_000),
          lastSeenAt: new Date(),
        })
        .where(eq(schema.waNumbers.id, id)),
    );
    expect(await run(['connect', id, '--timeout', '2'])).toEqual({
      code: 0,
      out: 'connected 5511999998888',
    });
  });

  it('list shows when the number last had a message (review fix)', async () => {
    const id = await addNumber();
    const at = new Date('2026-12-20T05:00:00Z');
    await withSystem(owner.db, (tx) =>
      tx.update(schema.waNumbers).set({ lastMessageAt: at }).where(eq(schema.waNumbers.id, id)),
    );
    expect((await run(['list'])).out).toContain(`msg=${at.toISOString()}`);
  });

  it('prints usage and exits 1 for an unknown command', async () => {
    const { code, out } = await run(['frobnicate']);
    expect(code).toBe(1);
    expect(out).toContain('usage: wa');
  });
});

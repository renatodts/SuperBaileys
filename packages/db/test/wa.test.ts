import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type DbHandle } from '../src/client.js';
import { agencies, companies, waAuthKeys, waNumbers } from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import {
  applyWaStatus,
  createWaNumber,
  isProblemNumber,
  listWaNumbers,
  numbersToRun,
  setDesiredState,
  stopAtVersion,
  type WaNumber,
} from '../src/wa.js';
import { AuthKeyUnreadableError, authKeyAad, createAuthCipher } from '../src/wa-crypto.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const ids = { agencyA: '', agencyB: '', companyX: '', companyY: '', companyZ: '' };

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 2 });
  await withSystem(owner.db, async (tx) => {
    const [a, b] = await tx
      .insert(agencies)
      .values([
        { name: 'A', slug: 'a' },
        { name: 'B', slug: 'b' },
      ])
      .returning();
    if (!a || !b) throw new Error('seed');
    const [x, y, z] = await tx
      .insert(companies)
      .values([
        { agencyId: a.id, name: 'X' },
        { agencyId: a.id, name: 'Y' },
        { agencyId: b.id, name: 'Z' },
      ])
      .returning();
    if (!x || !y || !z) throw new Error('seed');
    Object.assign(ids, {
      agencyA: a.id,
      agencyB: b.id,
      companyX: x.id,
      companyY: y.id,
      companyZ: z.id,
    });
  });
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

async function addNumber(companyId: string, label = 'n'): Promise<WaNumber> {
  const n = await createWaNumber(owner.db, { companyId, label });
  if (!n) throw new Error('company missing');
  return n;
}

describe('wa_numbers registration (criterion 1)', () => {
  it('creates an idle, stopped number under the company and its agency', async () => {
    const n = await addNumber(ids.companyX, 'Vendas');
    expect(n).toMatchObject({
      agencyId: ids.agencyA,
      companyId: ids.companyX,
      label: 'Vendas',
      desiredState: 'stopped',
      status: 'idle',
      desiredVersion: 0,
    });
  });

  it('returns null for an unknown company', async () => {
    expect(await createWaNumber(owner.db, { companyId: randomUUID(), label: 'x' })).toBeNull();
  });
});

describe('tenant isolation of numbers and keys (criterion 7)', () => {
  it('shows only company X numbers and keys inside withTenant for X', async () => {
    const x = await addNumber(ids.companyX);
    const y = await addNumber(ids.companyY);
    const z = await addNumber(ids.companyZ);
    await withSystem(owner.db, (tx) =>
      tx.insert(waAuthKeys).values(
        [x, y, z].map((n) => ({
          numberId: n.id,
          agencyId: n.agencyId,
          companyId: n.companyId,
          type: 'creds',
          keyId: 'creds',
          value: Buffer.from([1]),
        })),
      ),
    );
    const seen = await withTenant(
      app.db,
      { agencyId: ids.agencyA, companyIds: [ids.companyX] },
      async (tx) => ({
        numbers: await tx
          .select({ id: waNumbers.id, companyId: waNumbers.companyId })
          .from(waNumbers),
        keys: await tx.select({ numberId: waAuthKeys.numberId }).from(waAuthKeys),
      }),
    );
    expect(new Set(seen.numbers.map((r) => r.companyId))).toEqual(new Set([ids.companyX]));
    expect(seen.keys.map((k) => k.numberId)).toEqual([x.id]);
  });

  it('rejects a key row whose tenant does not match its number', async () => {
    const x = await addNumber(ids.companyX);
    await expect(
      withSystem(owner.db, (tx) =>
        tx.insert(waAuthKeys).values({
          numberId: x.id,
          agencyId: ids.agencyA,
          companyId: ids.companyY,
          type: 'creds',
          keyId: 'creds',
          value: Buffer.from([1]),
        }),
      ),
    ).rejects.toThrow();
  });

  it('wa_numbers_to_run returns ids and intent only, of numbers not stopped', async () => {
    const running = await addNumber(ids.companyZ);
    const stopped = await addNumber(ids.companyZ);
    await setDesiredState(owner.db, running.id, 'running');
    const rows = await app.db.execute(sql`select * from wa_numbers_to_run()`);
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(
      ['agency_id', 'company_id', 'desired_state', 'desired_version', 'id'].sort(),
    );
    const list = await numbersToRun(app.db);
    expect(list.map((r) => r.id)).toContain(running.id);
    expect(list.map((r) => r.id)).not.toContain(stopped.id);
    expect(list.find((r) => r.id === running.id)).toEqual({
      id: running.id,
      agencyId: ids.agencyB,
      companyId: ids.companyZ,
      desiredState: 'running',
      desiredVersion: 1,
    });
  });
});

describe('credential encryption (criterion 6)', () => {
  const cipher = createAuthCipher('a'.repeat(40));

  it('round-trips and never stores the plaintext', () => {
    const plain = Buffer.from(JSON.stringify({ secret: 'creds-json' }));
    const value = cipher.encrypt(plain, authKeyAad('n1', 'creds', 'creds'));
    expect(value[0]).toBe(1);
    expect(value.includes(plain)).toBe(false);
    expect(value.toString('utf8')).not.toContain('creds-json');
    expect(cipher.decrypt(value, authKeyAad('n1', 'creds', 'creds')).equals(plain)).toBe(true);
  });

  it('refuses a value moved to another row or read under another APP_SECRET', () => {
    const value = cipher.encrypt(Buffer.from('x'), authKeyAad('n1', 'session', 'a.0'));
    expect(() => cipher.decrypt(value, authKeyAad('n2', 'session', 'a.0'))).toThrow(
      AuthKeyUnreadableError,
    );
    expect(() => cipher.decrypt(value, authKeyAad('n1', 'session', 'b.0'))).toThrow(
      AuthKeyUnreadableError,
    );
    const other = createAuthCipher('b'.repeat(40));
    expect(() => other.decrypt(value, authKeyAad('n1', 'session', 'a.0'))).toThrow(
      AuthKeyUnreadableError,
    );
  });
});

describe('session status bookkeeping (criterion 4)', () => {
  const base = (n: WaNumber, token: string, at: Date) => ({
    numberId: n.id,
    agencyId: n.agencyId,
    companyId: n.companyId,
    sessionToken: token,
    gatewayId: 'gw-a',
    at,
  });
  const row = async (id: string) =>
    (
      await withSystem(owner.db, (tx) => tx.select().from(waNumbers).where(eq(waNumbers.id, id)))
    )[0];

  it('a session start adopts its token; later events apply for that token only', async () => {
    const n = await addNumber(ids.companyX);
    const t0 = new Date('2026-12-20T10:00:00Z');
    expect(
      await applyWaStatus(app.db, {
        ...base(n, 'tokenAAAA', t0),
        sessionStart: true,
        status: 'connecting',
      }),
    ).toBe(true);
    expect(
      await applyWaStatus(app.db, {
        ...base(n, 'tokenAAAA', new Date(t0.getTime() + 1000)),
        sessionStart: false,
        status: 'connected',
        phone: '5511999998888',
      }),
    ).toBe(true);
    expect(await row(n.id)).toMatchObject({
      status: 'connected',
      phone: '5511999998888',
      sessionToken: 'tokenAAAA',
      ownerGateway: 'gw-a',
    });

    // gateway B takes over
    const t1 = new Date(t0.getTime() + 60_000);
    await applyWaStatus(app.db, {
      ...base(n, 'tokenBBBB', t1),
      gatewayId: 'gw-b',
      sessionStart: true,
      status: 'connecting',
    });
    await applyWaStatus(app.db, {
      ...base(n, 'tokenBBBB', new Date(t1.getTime() + 1)),
      gatewayId: 'gw-b',
      sessionStart: false,
      status: 'connected',
    });
    // stale A reports replaced afterwards: ignored
    expect(
      await applyWaStatus(app.db, {
        ...base(n, 'tokenAAAA', new Date(t1.getTime() + 5000)),
        sessionStart: false,
        status: 'disconnected',
        reason: 'replaced',
      }),
    ).toBe(false);
    expect(await row(n.id)).toMatchObject({
      status: 'connected',
      sessionToken: 'tokenBBBB',
      ownerGateway: 'gw-b',
    });
  });

  it('ignores an event whose tenant does not match the row', async () => {
    const n = await addNumber(ids.companyX);
    const changed = await applyWaStatus(app.db, {
      ...base(n, 'tokenCCCC', new Date()),
      agencyId: ids.agencyB,
      companyId: ids.companyZ,
      sessionStart: true,
      status: 'connected',
    });
    expect(changed).toBe(false);
    expect((await row(n.id))?.status).toBe('idle');
  });

  it('a heartbeat sets last_seen_at without touching the status', async () => {
    const n = await addNumber(ids.companyX);
    const t0 = new Date('2026-12-20T11:00:00Z');
    await applyWaStatus(app.db, {
      ...base(n, 'tokenDDDD', t0),
      sessionStart: true,
      status: 'connected',
    });
    const hb = new Date(t0.getTime() + 30_000);
    await applyWaStatus(app.db, {
      ...base(n, 'tokenDDDD', hb),
      sessionStart: false,
      status: 'heartbeat',
    });
    expect(await row(n.id)).toMatchObject({ status: 'connected', lastSeenAt: hb });
  });
});

describe('desired state versions (criteria 16-18)', () => {
  it('a gateway parks a number only at the version it saw', async () => {
    const n = await addNumber(ids.companyX);
    const v1 = await setDesiredState(owner.db, n.id, 'running');
    expect(v1?.desiredVersion).toBe(1);
    expect(await stopAtVersion(app.db, n, 1)).toBe(true);
    await setDesiredState(owner.db, n.id, 'running'); // operator connects again: version 2
    expect(await stopAtVersion(app.db, n, 1)).toBe(false);
    const after = await withSystem(owner.db, (tx) =>
      tx.select().from(waNumbers).where(eq(waNumbers.id, n.id)),
    );
    expect(after[0]?.desiredState).toBe('running');
  });
});

describe('problem list (criterion 24)', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  const make = (o: Partial<WaNumber>): WaNumber =>
    ({
      desiredState: 'running',
      status: 'connected',
      statusReason: null,
      lastSeenAt: new Date(now.getTime() - 10_000),
      ...o,
    }) as WaNumber;

  it.each([
    ['connected, heartbeat 10 s ago', make({}), false],
    ['reconnecting', make({ status: 'reconnecting' }), true],
    [
      'connected, heartbeat 3 min ago',
      make({ lastSeenAt: new Date(now.getTime() - 180_000) }),
      true,
    ],
    [
      'logged out from the phone (401)',
      make({ desiredState: 'stopped', status: 'logged_out', statusReason: '401' }),
      true,
    ],
    [
      'logged out by wa logout',
      make({ desiredState: 'stopped', status: 'logged_out', statusReason: 'requested' }),
      false,
    ],
    [
      'stopped by wa stop',
      make({ desiredState: 'stopped', status: 'disconnected', statusReason: 'stopped' }),
      false,
    ],
    [
      'forbidden',
      make({ desiredState: 'stopped', status: 'forbidden', statusReason: '403' }),
      true,
    ],
    [
      'replaced',
      make({ desiredState: 'stopped', status: 'disconnected', statusReason: 'replaced' }),
      true,
    ],
    [
      'unreadable credentials',
      make({ desiredState: 'stopped', status: 'disconnected', statusReason: 'auth_unreadable' }),
      true,
    ],
    [
      'QR expired',
      make({ desiredState: 'stopped', status: 'qr_expired', statusReason: '408' }),
      false,
    ],
    [
      'never connected, stopped',
      make({ desiredState: 'stopped', status: 'idle', lastSeenAt: null }),
      false,
    ],
  ])('%s -> %s', (_name, n, expected) => {
    expect(isProblemNumber(n, now)).toBe(expected);
  });

  it('listWaNumbers filters with the same rule', async () => {
    const n = await addNumber(ids.companyY, 'problem');
    await setDesiredState(owner.db, n.id, 'running');
    const problems = await listWaNumbers(owner.db, { problemsOnly: true });
    expect(problems.map((p) => p.id)).toContain(n.id);
    expect(problems.every((p) => isProblemNumber(p, new Date()))).toBe(true);
  });
});

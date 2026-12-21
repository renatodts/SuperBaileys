import { randomUUID } from 'node:crypto';
import { and, eq, gte } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AiActor } from '../src/ai.js';
import { deleteConnection } from '../src/ai.js';
import { createDb, type DbHandle } from '../src/client.js';
import {
  agencies,
  aiAgents,
  aiConnections,
  aiTranscription,
  auditLog,
  companies,
  users,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { getTranscriptionSetting, putTranscriptionSetting } from '../src/transcription.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 46-aiconn-delete: a connection held only by switched-off transcription settings can be deleted;
// live holders refuse with their names. The scope is built like `auth.ts` builds a master's:
// the explicit list of active companies, never '*' (break-the-plan H4).

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { agency: '', x: '', y: '', z: '', conn: '' };
let master: AiActor;

/** A master's request scope: active companies only (X and Y; Z is archived). */
const asMaster = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x, id.y] }, fn);

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    if (!a) throw new Error('seed');
    const [x, y, z] = await tx
      .insert(companies)
      .values([
        { agencyId: a.id, name: 'Loja X' },
        { agencyId: a.id, name: 'Loja Y' },
        { agencyId: a.id, name: 'Loja Z', status: 'archived' },
      ])
      .returning();
    const [u] = await tx
      .insert(users)
      .values({ name: 'Mara', email: 'mara@x.test', passwordHash: 'x' })
      .returning();
    Object.assign(id, { agency: a.id, x: x?.id, y: y?.id, z: z?.id });
    master = {
      id: u?.id as string,
      name: 'Mara',
      agencyId: a.id,
      isMaster: true,
      roleIn: () => 'admin',
    };
  });
});

beforeEach(async () => {
  id.conn = randomUUID();
  await withSystem(owner.db, (tx) =>
    tx.insert(aiConnections).values({
      id: id.conn,
      agencyId: id.agency,
      name: `Mistral ${id.conn.slice(0, 6)}`,
      preset: 'mistral',
      baseUrl: 'https://api.mistral.ai/v1',
    }),
  );
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const setting = (companyId: string, enabled: boolean) =>
  withSystem(owner.db, (tx) =>
    tx.insert(aiTranscription).values({
      agencyId: id.agency,
      companyId,
      enabled,
      connectionId: id.conn,
      model: 'voxtral-mini-latest',
    }),
  );

const agent = (companyId: string, name: string) =>
  withSystem(owner.db, (tx) =>
    tx.insert(aiAgents).values({ agencyId: id.agency, companyId, name, connectionId: id.conn }),
  );

const state = () =>
  withSystem(owner.db, async (tx) => ({
    connection: (await tx.select().from(aiConnections).where(eq(aiConnections.id, id.conn))).length,
    settings: (
      await tx.select().from(aiTranscription).where(eq(aiTranscription.connectionId, id.conn))
    ).length,
  }));

const clean = () =>
  withSystem(owner.db, async (tx) => {
    await tx.delete(aiAgents);
    await tx.delete(aiTranscription);
  });

const del = () => asMaster((tx) => deleteConnection(tx, master, id.conn));

describe('deleting a connection (46-aiconn-delete)', () => {
  beforeEach(clean);

  it('clears switched-off transcription settings and deletes (criteria 1, 10)', async () => {
    await setting(id.x, false);
    await setting(id.y, false);
    const start = new Date(Date.now() - 1000);
    await del();
    expect(await state()).toEqual({ connection: 0, settings: 0 });
    const rows = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.actorUserId, master.id), gte(auditLog.createdAt, start))),
    );
    const cleared = rows.filter(
      (r) =>
        r.action === 'transcription.update' &&
        (r.detail as { cleared?: boolean }).cleared === true &&
        (r.companyId === id.x || r.companyId === id.y),
    );
    expect(cleared.map((r) => r.companyId).sort()).toEqual([id.x, id.y].sort());
    expect(rows.some((r) => r.action === 'ai_connection.delete' && r.targetId === id.conn)).toBe(
      true,
    );
  });

  it("Renato's case: transcription switched off on the tab, then the delete succeeds (criterion 10)", async () => {
    const admin: AiActor = {
      ...master,
      isMaster: false,
      roleIn: (c) => (c === id.x ? 'admin' : null),
    };
    const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
      withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);
    await inX((tx) =>
      putTranscriptionSetting(tx, admin, id.x, {
        enabled: true,
        connectionId: id.conn,
        model: 'voxtral-mini-latest',
      }),
    );
    await inX((tx) =>
      putTranscriptionSetting(tx, admin, id.x, {
        enabled: false,
        connectionId: id.conn,
        model: 'voxtral-mini-latest',
      }),
    );
    await del();
    expect(await state()).toEqual({ connection: 0, settings: 0 });
    expect(await inX((tx) => getTranscriptionSetting(tx, admin, id.x))).toMatchObject({
      enabled: false,
      connectionId: null,
    });
  });

  it('refuses while a company transcribes with it, naming the company (criterion 2)', async () => {
    await setting(id.y, true);
    await setting(id.x, true);
    await expect(del()).rejects.toMatchObject({
      status: 409,
      code: 'connection_in_use',
      detail: { agents: 0, transcriptions: 2, agentNames: [], companies: ['Loja X', 'Loja Y'] },
    });
    expect(await state()).toEqual({ connection: 1, settings: 2 });
  });

  it('refuses while agents use it and keeps switched-off settings (criteria 3, 4)', async () => {
    await agent(id.y, 'Vendas');
    await agent(id.x, 'Suporte');
    await setting(id.x, true);
    await setting(id.y, false);
    await expect(del()).rejects.toMatchObject({
      status: 409,
      detail: {
        agents: 2,
        transcriptions: 1,
        agentNames: [
          { name: 'Suporte', company: 'Loja X' },
          { name: 'Vendas', company: 'Loja Y' },
        ],
        companies: ['Loja X'],
      },
    });
    expect(await state()).toEqual({ connection: 1, settings: 2 });
  });

  it('lists at most 10 agents, in order, with the total (criterion 3)', async () => {
    for (let i = 10; i >= 0; i--) await agent(id.x, `Agente ${String(i).padStart(2, '0')}`);
    type Refusal = { detail: { agents: number; agentNames: { name: string }[] } };
    const err = (await del().then(
      () => null,
      (e: Refusal) => e,
    )) as Refusal;
    expect(err.detail.agents).toBe(11);
    expect(err.detail.agentNames.map((n) => n.name)).toEqual(
      Array.from({ length: 10 }, (_, i) => `Agente ${String(i).padStart(2, '0')}`),
    );
  });

  it('a setting of an archived company still holds it: hidden, and nothing changes (criterion 5)', async () => {
    await setting(id.x, false);
    await setting(id.z, false);
    await expect(del()).rejects.toMatchObject({
      status: 409,
      code: 'connection_in_use',
      detail: { agents: 1, hidden: true },
    });
    // the visible switched-off row was rolled back with the refusal
    expect(await state()).toEqual({ connection: 1, settings: 2 });
  });

  it('a save that switches transcription on while a delete runs is seen by the delete (criterion 11)', async () => {
    await setting(id.x, false);
    const admin: AiActor = {
      ...master,
      isMaster: false,
      roleIn: (c) => (c === id.x ? 'admin' : null),
    };
    let release: () => void = () => {};
    const hold = new Promise<void>((r) => {
      release = r;
    });
    let saved: () => void = () => {};
    const savedP = new Promise<void>((r) => {
      saved = r;
    });
    const save = withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, async (tx) => {
      await putTranscriptionSetting(tx, admin, id.x, {
        enabled: true,
        connectionId: id.conn,
        model: 'voxtral-mini-latest',
      });
      saved();
      await hold;
    });
    await savedP;
    const deleting = del().then(
      () => 'deleted',
      (e: { detail: unknown }) => e.detail,
    );
    // the delete waits on the save's lock on the connection
    await new Promise((r) => setTimeout(r, 150));
    release();
    await save;
    expect(await deleting).toMatchObject({ transcriptions: 1, companies: ['Loja X'] });
    expect(await state()).toEqual({ connection: 1, settings: 1 });
  });
});

describe('a delete that runs first (46-aiconn-delete criterion 11)', () => {
  beforeEach(clean);

  it('a save waiting on the delete answers 404 and writes no audit row', async () => {
    await setting(id.x, false);
    const admin: AiActor = {
      ...master,
      isMaster: false,
      roleIn: (c) => (c === id.x ? 'admin' : null),
    };
    let release: () => void = () => {};
    const hold = new Promise<void>((r) => {
      release = r;
    });
    let deleted: () => void = () => {};
    const deletedP = new Promise<void>((r) => {
      deleted = r;
    });
    const deleting = asMaster(async (tx) => {
      await deleteConnection(tx, master, id.conn);
      deleted();
      await hold;
    });
    await deletedP;
    const start = new Date();
    const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
      withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);
    const saving = inX((tx) =>
      putTranscriptionSetting(tx, admin, id.x, {
        enabled: true,
        connectionId: id.conn,
        model: 'voxtral-mini-latest',
      }),
    ).then(
      () => 'saved',
      (e: { code: string }) => e.code,
    );
    const clearing = inX((tx) =>
      putTranscriptionSetting(tx, admin, id.x, { enabled: false, connectionId: null, model: '' }),
    );
    await new Promise((r) => setTimeout(r, 150));
    release();
    await deleting;
    expect(await saving).toBe('connection_not_found');
    expect(await clearing).toMatchObject({ enabled: false, connectionId: null });
    const rows = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.companyId, id.x), gte(auditLog.createdAt, start))),
    );
    expect(rows).toEqual([]);
  });
});

describe('clearing the transcription connection (46-aiconn-delete criterion 7)', () => {
  beforeEach(clean);
  const admin = (): AiActor => ({
    ...master,
    isMaster: false,
    roleIn: (c) => (c === id.x ? 'admin' : null),
  });
  const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
    withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);
  const clear = () =>
    inX((tx) =>
      putTranscriptionSetting(tx, admin(), id.x, { enabled: false, connectionId: null, model: '' }),
    );
  const clearedRows = () =>
    withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.companyId, id.x), eq(auditLog.action, 'transcription.update'))),
    ).then((rows) => rows.filter((r) => (r.detail as { cleared?: boolean }).cleared));

  it('deletes the row once and audits once; again writes nothing', async () => {
    await setting(id.x, false);
    const before = (await clearedRows()).length;
    expect(await clear()).toMatchObject({ enabled: false, connectionId: null });
    expect(await state()).toEqual({ connection: 1, settings: 0 });
    await clear();
    const after = await clearedRows();
    expect(after.length).toBe(before + 1);
    expect(after.at(-1)?.detail).toEqual({ enabled: false, connection: null, cleared: true });
  });

  it('clearing a switched-on row also switches it off (wasEnabled)', async () => {
    await setting(id.x, true);
    await clear();
    const rows = await clearedRows();
    expect(rows.some((r) => (r.detail as { wasEnabled?: boolean }).wasEnabled === true)).toBe(true);
    expect(await state()).toEqual({ connection: 1, settings: 0 });
  });

  it('switching on without a connection is still refused (criterion 8)', async () => {
    await expect(
      inX((tx) =>
        putTranscriptionSetting(tx, admin(), id.x, {
          enabled: true,
          connectionId: null,
          model: 'm',
        }),
      ),
    ).rejects.toMatchObject({ status: 400, code: 'connection_required' });
  });
});

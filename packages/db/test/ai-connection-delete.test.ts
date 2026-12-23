import { randomUUID } from 'node:crypto';
import { and, eq, gte } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AiActor } from '../src/ai.js';
import {
  allowConnection,
  checkAgentDraft,
  createAiAgent,
  createConnection,
  deleteConnection,
  listConnections,
  useConnection,
} from '../src/ai.js';
import { agentConnection } from '../src/bot-ai.js';
import { builderModels } from '../src/builder.js';
import { createDb, type DbHandle } from '../src/client.js';
import {
  agencies,
  aiAgents,
  aiConnections,
  aiTranscription,
  auditLog,
  companies,
  instanceSettings,
  users,
  workspaceAiConnections,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { getTranscriptionSetting, putTranscriptionSetting } from '../src/transcription.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { allowConnections, createTestDatabase, type TestDatabase } from './helpers.js';

// 46-aiconn-delete: a connection held only by switched-off transcription settings can be deleted;
// live holders refuse with their names. The super-admin deletes, so what archived
// companies hold is named too (118-workspaces-only).

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { agency: '', x: '', y: '', z: '', conn: '' };
let master: AiActor;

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
  await withSystem(owner.db, async (tx) => {
    await tx.insert(aiConnections).values({
      id: id.conn,
      agencyId: id.agency,
      name: `Mistral ${id.conn.slice(0, 6)}`,
      preset: 'mistral',
      baseUrl: 'https://api.mistral.ai/v1',
    });
    await allowConnections(tx);
  });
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

const del = () => withSystem(owner.db, (tx) => deleteConnection(tx, master, id.conn));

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
      detail: {
        agents: 0,
        transcriptions: 2,
        agentNames: [],
        companies: ['Loja X', 'Loja Y'],
        archived: [],
      },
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

  it('an archived company holds it too, by name, and nothing changes (criterion 5)', async () => {
    await setting(id.x, false);
    await setting(id.z, true);
    await expect(del()).rejects.toMatchObject({
      status: 409,
      code: 'connection_in_use',
      detail: { agents: 0, companies: ['Loja Z'], archived: ['Loja Z'] },
    });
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
    const deleting = withSystem(owner.db, async (tx) => {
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

describe('the workspaces that may use a connection (118-workspaces-only criteria 6, 7)', () => {
  beforeEach(clean);
  const allow = (companyId: string, allowed: boolean) =>
    withSystem(owner.db, (tx) => allowConnection(tx, master, id.conn, companyId, allowed));
  const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
    withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);

  it('a workspace neither sees nor chooses one it may not use', async () => {
    await setting(id.x, false);
    await allow(id.x, false);
    expect((await state()).settings).toBe(0);
    const seen = (companyId: string) =>
      withTenant(app.db, { agencyId: id.agency, companyIds: '*' }, (tx) =>
        listConnections(tx, master, [companyId]),
      ).then((l) => l.some((c) => c.id === id.conn));
    expect([await seen(id.x), await seen(id.y)]).toEqual([false, true]);
    const choose = { enabled: true, connectionId: id.conn, model: 'm' };
    await expect(
      inX((tx) => putTranscriptionSetting(tx, master, id.x, choose)),
    ).rejects.toMatchObject({ code: 'connection_not_found' });
    await expect(
      inX((tx) =>
        checkAgentDraft(tx, id.x, {
          connectionId: id.conn,
          model: 'm',
          instructions: '',
          temperature: null,
          maxTokens: 10,
        }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_connection' });
    // the database refuses on its own too
    await expect(agent(id.x, 'Vendas')).rejects.toThrow();
    // and nobody but the super-admin changes the list
    await expect(
      inX((tx) =>
        tx.insert(workspaceAiConnections).values({ workspaceId: id.x, connectionId: id.conn }),
      ),
    ).rejects.toThrow();
    await allow(id.x, true);
    expect(await seen(id.x)).toBe(true);
  });

  it('is not taken from a workspace that uses it, only from the others', async () => {
    await agent(id.x, 'Vendas');
    await expect(allow(id.x, false)).rejects.toMatchObject({
      status: 409,
      code: 'connection_in_use',
      detail: { agents: 1, agentNames: [{ name: 'Vendas', company: 'Loja X' }] },
    });
    await allow(id.y, false);
    expect((await state()).connection).toBe(1);
  });

  it('one organization uses what came from another, or from none (criterion 25)', async () => {
    const [w] = await withSystem(owner.db, async (tx) => {
      const [b] = await tx.insert(agencies).values({ name: 'B', slug: 'b' }).returning();
      return tx
        .insert(companies)
        .values({ agencyId: b?.id as string, name: 'Loja W' })
        .returning();
    });
    if (!w) throw new Error('seed');
    const inW = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
      withTenant(app.db, { agencyId: w.agencyId, companyIds: '*' }, fn);
    const cfg = { cipher: createSecretCipher('k'.repeat(40), 't/v1'), privateHosts: [] };
    const input = { name: 'Da plataforma', preset: 'openai', apiKey: 'sk-1' };
    const made = await withSystem(owner.db, (tx) => createConnection(tx, master, cfg, input));
    expect(made.workspaceIds).toEqual([]);
    const own = { ...master, agencyId: w.agencyId };
    const use = (conn: string) => inW((tx) => useConnection(tx, own, cfg, conn, [w.id]));
    for (const conn of [id.conn, made.id]) {
      await expect(use(conn)).rejects.toMatchObject({ status: 404 });
      await withSystem(owner.db, (tx) => allowConnection(tx, master, conn, w.id, true));
      expect(await use(conn)).toMatchObject({ conn: { apiKey: conn === made.id ? 'sk-1' : null } });
    }
    // an agent and the transcription, saved and read by the runtime role
    await inW(async (tx) => {
      const agentId = (await createAiAgent(tx, own, { companyId: w.id, name: 'Lia' })).id;
      const [row] = await tx.select().from(aiAgents).where(eq(aiAgents.id, agentId));
      if (!row) throw new Error('no agent');
      const opened = await agentConnection(tx, cfg.cipher, w.id, { ...row, model: 'm' });
      expect(opened).toMatchObject({ conn: { preset: 'openai' } });
      const voice = { enabled: true, connectionId: made.id, model: 'm' };
      expect(await putTranscriptionSetting(tx, own, w.id, voice)).toMatchObject({
        connectionId: made.id,
        limitMinutes: 300,
      });
    });
    // whoever runs both sees it only in the one that may use it
    expect(await inX((tx) => builderModels(tx, master, cfg, id.x))).toEqual([]);
    await withSystem(owner.db, (tx) => tx.delete(agencies).where(eq(agencies.id, w.agencyId)));
  });

  it('in Personal the active workspaces use a new one at once', async () => {
    const cfg = { cipher: createSecretCipher('k'.repeat(40), 't/v1'), privateHosts: [] };
    const made = await withSystem(owner.db, async (tx) => {
      const [was] = await tx.select().from(instanceSettings);
      await tx.update(instanceSettings).set({ mode: 'individual' });
      const c = await createConnection(tx, master, cfg, { name: 'Pessoal', preset: 'openai' });
      await tx.update(instanceSettings).set({ mode: was?.mode });
      return c;
    });
    expect(made.workspaceIds.sort()).toEqual([id.x, id.y].sort());
  });

  it('taking it away waits for who is choosing it, and then sees the choice', async () => {
    let chosen = () => {};
    const choosing = new Promise<void>((r) => {
      chosen = r;
    });
    const save = inX(async (tx) => {
      await putTranscriptionSetting(tx, master, id.x, {
        enabled: true,
        connectionId: id.conn,
        model: 'm',
      });
      chosen();
      await new Promise((r) => setTimeout(r, 150));
    });
    await choosing;
    await expect(allow(id.x, false)).rejects.toMatchObject({ code: 'connection_in_use' });
    await save;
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

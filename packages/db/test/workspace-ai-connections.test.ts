import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createWorkspace } from '../src/accounts.js';
import {
  type AiActor,
  type AiConfig,
  allowConnection,
  createConnection,
  createWorkspaceConnection,
  deleteConnection,
  deleteWorkspaceConnection,
  listConnections,
  openConnection,
  platformConnection,
  platformConnections,
  recordUsage,
  updateConnection,
  updateWorkspaceConnection,
  usageReport,
  useConnection,
  WORKSPACE_CONNECTION_LIMIT,
  workspaceConnection,
  workspaceConnections,
} from '../src/ai.js';
import { agentConnection } from '../src/bot-ai.js';
import { createDb, type DbHandle } from '../src/client.js';
import { eraseWorkspace } from '../src/erase-account.js';
import {
  aiAgents,
  aiConnections,
  aiTranscription,
  users,
  workspaceAiConnections,
  workspaces,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 131-workspace-ai-connections, AD-151: a workspace has connections of its own, written by its admins
// with the runtime role, that no other workspace and no screen of the platform reaches.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { x: '', y: '', user: '' };
const cfg: AiConfig = {
  cipher: createSecretCipher('k'.repeat(40), 'ai_connections/v1'),
  privateHosts: ['litellm'],
};
const KEY = 'sk-of-the-workspace-1234';

/** Somebody with a role in some workspaces. */
const who = (roles: Record<string, 'admin' | 'agent'>): AiActor => ({
  id: id.user,
  name: 'Bruno',
  roleIn: (w) => roles[w] ?? null,
});
const asX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { workspaceIds: [id.x] }, fn);
const asY = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { workspaceIds: [id.y] }, fn);
const sys = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);
const code = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: { status?: number; code?: string }) => `${e.status} ${e.code}`,
  );
/** What Postgres said, under the error of drizzle. */
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: { message?: string; cause?: { message?: string } }) => e.cause?.message ?? e.message,
  );

let admin: AiActor;
const add = (name: string, over: object = {}) =>
  asX((tx) =>
    createWorkspaceConnection(tx, admin, cfg, id.x, {
      name,
      preset: 'openai',
      apiKey: KEY,
      ...over,
    }),
  );
const share = (name: string) =>
  sys((tx) => createConnection(tx, { id: id.user, name: 'Sara' }, cfg, { name, preset: 'groq' }));

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await sys(async (tx) => {
    const [x, y] = await tx
      .insert(workspaces)
      .values([{ name: 'Loja X' }, { name: 'Loja Y' }])
      .returning();
    const [u] = await tx
      .insert(users)
      .values({ name: 'Bruno', email: 'bruno@x.test', passwordHash: 'x' })
      .returning();
    Object.assign(id, { x: x?.id, y: y?.id, user: u?.id });
  });
  admin = who({ [id.x]: 'admin' });
});

beforeEach(() =>
  sys(async (tx) => {
    await tx.delete(aiAgents);
    await tx.delete(aiTranscription);
    await tx.delete(aiConnections);
  }),
);

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

describe("a workspace's own AI connections", () => {
  it('reach only public addresses in the turn of an agent too, unlike the shared ones (5)', async () => {
    const mine = await add('Mine');
    const shared = await share('Theirs');
    const reach = (connectionId: string) =>
      sys((tx) =>
        agentConnection(tx, cfg.cipher, id.x, {
          connectionId,
          model: 'm',
          readImages: false,
        } as typeof aiAgents.$inferSelect),
      );
    expect(await reach(mine.id)).toMatchObject({ conn: { publicOnly: true } });
    expect(await reach(shared.id)).toMatchObject({ conn: { publicOnly: false } });
  });

  it('are usable in that workspace alone, at once, and answer without the key (1, 2)', async () => {
    const c = await add('OpenAI');
    expect(c).toMatchObject({ workspaceIds: [id.x], keyState: 'ok', keyHint: '1234' });
    expect(JSON.stringify(c)).not.toContain(KEY);
    const choices = await asX((tx) => listConnections(tx, admin, [id.x]));
    expect(choices).toMatchObject([{ id: c.id, own: true }]);
    const used = await asX((tx) => useConnection(tx, admin, cfg, c.id, [id.x]));
    expect(used.conn).toMatchObject({ apiKey: KEY, publicOnly: true });
    const yuri = who({ [id.y]: 'admin' });
    expect(await asY((tx) => listConnections(tx, yuri, [id.y]))).toEqual([]);
    expect(await code(asY((tx) => useConnection(tx, yuri, cfg, c.id, [id.y])))).toBe(
      '404 not_found',
    );
  });

  it('are for admins of the workspace (2)', async () => {
    const c = await add('OpenAI');
    for (const [actor, answer] of [
      [who({ [id.x]: 'agent' }), '403 forbidden'],
      [who({}), '404 not_found'],
    ] as const) {
      const tries = [
        asX((tx) => workspaceConnections(tx, actor, cfg, id.x)),
        asX((tx) =>
          createWorkspaceConnection(tx, actor, cfg, id.x, { name: 'Z', preset: 'openai' }),
        ),
        asX((tx) => updateWorkspaceConnection(tx, actor, cfg, id.x, c.id, { name: 'Z' })),
        asX((tx) => deleteWorkspaceConnection(tx, actor, id.x, c.id)),
        asX((tx) => workspaceConnection(tx, actor, cfg, id.x, c.id)),
      ].map(code);
      for (const t of tries) expect(await t).toBe(answer);
    }
  });

  it("don't let a workspace touch the platform's or another's (3)", async () => {
    const shared = await share('Da plataforma');
    await sys((tx) => allowConnection(tx, admin, shared.id, id.x, true));
    await sys((tx) => allowConnection(tx, admin, shared.id, id.y, true));
    const mine = await add('OpenAI');
    // an admin of both, so only the owner tells them apart
    const both = who({ [id.x]: 'admin', [id.y]: 'admin' });
    const wide = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
      withTenant(app.db, { workspaceIds: [id.x, id.y] }, fn);
    for (const [w, c] of [
      [id.x, shared.id],
      [id.y, mine.id],
    ] as const) {
      const tries = [
        wide((tx) => updateWorkspaceConnection(tx, both, cfg, w, c, { name: 'Z' })),
        wide((tx) => deleteWorkspaceConnection(tx, both, w, c)),
        wide((tx) => workspaceConnection(tx, both, cfg, w, c)),
      ].map(code);
      for (const t of tries) expect(await t).toBe('404 not_found');
    }
    // what the platform shares is there by name alone, with its use in this workspace
    await sys((tx) =>
      tx.insert(aiAgents).values([
        { workspaceId: id.x, name: 'Lia', connectionId: shared.id },
        { workspaceId: id.y, name: 'Ivo', connectionId: shared.id },
      ]),
    );
    const seen = await wide((tx) => workspaceConnections(tx, both, cfg, id.x));
    expect(seen.connections.map((c) => c.id)).toEqual([mine.id]);
    expect(seen.shared).toEqual([
      {
        id: shared.id,
        name: 'Da plataforma',
        preset: 'groq',
        agents: 1,
        transcriptions: 0,
        searches: 0,
      },
    ]);
  });

  it('are kept apart by the database too (3)', async () => {
    const shared = await share('Da plataforma');
    await sys((tx) => allowConnection(tx, admin, shared.id, id.x, true));
    const mine = await add('OpenAI');
    const changed = await asX((tx) =>
      tx
        .update(aiConnections)
        .set({ name: 'Z' })
        .where(eq(aiConnections.id, shared.id))
        .returning({ id: aiConnections.id }),
    );
    expect(changed).toEqual([]);
    for (const workspaceId of [null, id.y]) {
      const row = { workspaceId, name: 'Z', preset: 'openai', baseUrl: 'https://a.test' };
      expect(await refusal(asX((tx) => tx.insert(aiConnections).values(row)))).toContain(
        'row-level security',
      );
    }
    // the owner connection neither: no other list, and no change of hands
    const line = { workspaceId: id.y, connectionId: mine.id };
    expect(await refusal(sys((tx) => tx.insert(workspaceAiConnections).values(line)))).toContain(
      'of another workspace',
    );
    for (const to of [null, id.y]) {
      const moved = sys((tx) =>
        tx
          .update(aiConnections)
          .set({ workspaceId: to } as never)
          .where(eq(aiConnections.id, mine.id)),
      );
      expect(await refusal(moved)).toContain('never changes hands');
    }
  });

  it('take only public addresses, on creation and on change (4, 5)', async () => {
    const at = (baseUrl: string) => code(add(randomUUID(), { preset: 'custom', baseUrl }));
    expect(await at('http://litellm:4000/v1')).toBe('400 invalid_url');
    expect(await at('https://litellm/v1')).toBe('400 blocked_url');
    expect(await at('https://10.0.0.5/v1')).toBe('400 blocked_url');
    const c = await add('Meu servidor', { preset: 'custom', baseUrl: 'https://ai.example.com/v1' });
    const move = (baseUrl: string) =>
      asX((tx) => updateWorkspaceConnection(tx, admin, cfg, id.x, c.id, { baseUrl }));
    expect(await code(move('http://litellm:4000/v1'))).toBe('400 invalid_url');
    expect(await code(move('https://litellm/v1'))).toBe('400 blocked_url');
    // and the key does not follow to another host
    expect(await move('https://other.example.com/v1')).toMatchObject({
      keyDropped: true,
      item: { keyState: 'none' },
    });
    const inside = await sys((tx) =>
      createConnection(tx, admin, cfg, {
        name: 'LiteLLM',
        preset: 'litellm',
        baseUrl: 'http://litellm:4000/v1',
      }),
    );
    const [row] = await sys((tx) =>
      tx.select().from(aiConnections).where(eq(aiConnections.id, inside.id)),
    );
    expect(row && openConnection(cfg.cipher, row)).toMatchObject({ publicOnly: false });
  });

  it('are not in what the super-admin lists, changes, allows or counts (6)', async () => {
    const mine = await add('OpenAI');
    const shared = await share('Da plataforma');
    const list = await sys((tx) => platformConnections(tx, cfg));
    expect(list.connections.map((c) => c.id)).toEqual([shared.id]);
    const tries = [
      sys((tx) => updateConnection(tx, admin, cfg, mine.id, { name: 'Z' })),
      sys((tx) => deleteConnection(tx, admin, mine.id)),
      sys((tx) => platformConnection(tx, cfg, mine.id)),
      sys((tx) => allowConnection(tx, admin, mine.id, id.x, false)),
    ].map(code);
    for (const t of tries) expect(await t).toBe('404 not_found');
    for (const connectionId of [mine.id, shared.id]) {
      await sys((tx) =>
        recordUsage(tx, {
          workspaceId: id.x,
          agentId: null,
          connectionId,
          source: 'bot',
          model: 'm',
          promptTokens: 5,
          completionTokens: 1,
          durationMs: 1,
          outcome: 'ok',
        }),
      );
    }
    const names = (rows: { connectionName: string | null }[]) => rows.map((r) => r.connectionName);
    expect(names((await sys((tx) => usageReport(tx))).rows)).toEqual(['Da plataforma']);
    await sys((tx) => allowConnection(tx, admin, shared.id, id.x, true));
    const here = await asX((tx) => usageReport(tx, undefined, id.x));
    expect(names(here.rows).sort()).toEqual(['Da plataforma', 'OpenAI']);
    expect((await asX((tx) => usageReport(tx, undefined, id.y))).rows).toEqual([]);
  });

  it('are never given to a new workspace, in Personal either (6)', async () => {
    const mine = await add('OpenAI');
    const shared = await share('Da plataforma');
    // as the database keeps them (AD-111)
    const mode = (m: string) =>
      sys((tx) =>
        tx.execute(sql`insert into instance_settings (id, mode) values (1, ${m})
          on conflict (id) do update set mode = excluded.mode`),
      );
    await sys((tx) => tx.update(workspaces).set({ status: 'archived' }));
    await mode('individual');
    const made = await sys((tx) => createWorkspace(tx, admin, { name: 'Nova' }));
    await sys((tx) => tx.execute(sql`delete from instance_settings`));
    await sys((tx) => tx.update(workspaces).set({ status: 'active' }));
    const lines = await sys((tx) =>
      tx
        .select()
        .from(workspaceAiConnections)
        .where(eq(workspaceAiConnections.workspaceId, made.id)),
    );
    expect(lines.map((l) => l.connectionId)).toEqual([shared.id]);
    // nor by name, in the other mode
    const asked = await sys((tx) =>
      createWorkspace(tx, admin, { name: 'Outra', connectionIds: [mine.id] }),
    );
    expect(
      await sys((tx) =>
        tx
          .select()
          .from(workspaceAiConnections)
          .where(eq(workspaceAiConnections.workspaceId, asked.id)),
      ),
    ).toEqual([]);
  });

  it('are deleted when nothing uses them (7)', async () => {
    const c = await add('OpenAI');
    await asX((tx) =>
      tx.insert(aiAgents).values({ workspaceId: id.x, name: 'Lia', connectionId: c.id }),
    );
    const drop = () => asX((tx) => deleteWorkspaceConnection(tx, admin, id.x, c.id));
    await expect(drop()).rejects.toMatchObject({
      code: 'connection_in_use',
      detail: { agentNames: [{ name: 'Lia', workspace: 'Loja X' }] },
    });
    await asX((tx) => tx.delete(aiAgents));
    await drop();
    expect((await asX((tx) => workspaceConnections(tx, admin, cfg, id.x))).connections).toEqual([]);
  });

  it('go with their workspace, with what uses them (8)', async () => {
    const [w] = await sys((tx) => tx.insert(workspaces).values({ name: 'Some' }).returning());
    const gone = w?.id as string;
    const c = await withTenant(app.db, { workspaceIds: [gone] }, async (tx) => {
      const made = await createWorkspaceConnection(tx, who({ [gone]: 'admin' }), cfg, gone, {
        name: 'OpenAI',
        preset: 'openai',
      });
      await tx.insert(aiAgents).values({ workspaceId: gone, name: 'Lia', connectionId: made.id });
      await tx.insert(aiTranscription).values({
        workspaceId: gone,
        enabled: true,
        connectionId: made.id,
        model: 'whisper',
      });
      return made;
    });
    await sys((tx) =>
      tx.update(workspaces).set({ status: 'archived' }).where(eq(workspaces.id, gone)),
    );
    await sys((tx) => eraseWorkspace(tx, admin, gone, 'Some'));
    expect(
      await sys((tx) => tx.select().from(aiConnections).where(eq(aiConnections.id, c.id))),
    ).toEqual([]);
  });

  it('have names of their own, and a limit (9)', async () => {
    await share('OpenAI');
    const first = await add('OpenAI');
    expect(await code(add('OpenAI'))).toBe('409 name_taken');
    await asY((tx) =>
      createWorkspaceConnection(tx, who({ [id.y]: 'admin' }), cfg, id.y, {
        name: 'OpenAI',
        preset: 'openai',
      }),
    );
    expect(await code(share('OpenAI'))).toBe('409 name_taken');
    for (let n = 1; n < WORKSPACE_CONNECTION_LIMIT; n++) await add(`C${n}`);
    await expect(add('one more')).rejects.toMatchObject({
      code: 'limit_reached',
      detail: { max: WORKSPACE_CONNECTION_LIMIT },
    });
    expect(
      await code(
        asX((tx) => updateWorkspaceConnection(tx, admin, cfg, id.x, first.id, { name: 'C1' })),
      ),
    ).toBe('409 name_taken');
  });

  it('are told in the log of the workspace, without the key (10)', async () => {
    const c = await add('OpenAI');
    await asX((tx) =>
      updateWorkspaceConnection(tx, admin, cfg, id.x, c.id, { apiKey: `${KEY}-new` }),
    );
    await asX((tx) => deleteWorkspaceConnection(tx, admin, id.x, c.id));
    const { rows } = await sys((tx) =>
      tx
        .execute<{ action: string; workspace_id: string; detail: unknown }>(
          sql`select action, workspace_id, detail from audit_log where target_id = ${c.id} order by created_at`,
        )
        .then((r) => ({ rows: [...r] })),
    );
    expect(rows.map((r) => [r.action, r.workspace_id])).toEqual([
      ['ai_connection.create', id.x],
      ['ai_connection.update', id.x],
      ['ai_connection.delete', id.x],
    ]);
    expect(JSON.stringify(rows)).not.toContain(KEY);
  });
});

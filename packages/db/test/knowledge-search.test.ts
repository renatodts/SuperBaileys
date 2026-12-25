import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AiActor } from '../src/ai.js';
import { allowConnection, deleteConnection, updateConnection, usedThisMonth } from '../src/ai.js';
import { createDb, type DbHandle } from '../src/client.js';
import {
  createDocument,
  NO_PASSAGE,
  searchKnowledge,
  splitOldDocument,
  updateDocument,
} from '../src/knowledge.js';
import {
  BUDGET_SPENT,
  type Embed,
  findKnowledge,
  getKnowledgeSearch,
  indexWorkspace,
  knowledgeSearchToTry,
  putKnowledgeSearch,
  retryAfter,
  workspacesToIndex,
} from '../src/knowledge-search.js';
import { recipientsOf } from '../src/privacy-requests.js';
import {
  aiConnections,
  auditLog,
  kbChunks,
  kbDocuments,
  kbSearch,
  users,
  workspaceAiConnections,
  workspaces,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 132-knowledge-by-meaning S1 (criterion 4), S2 and S3 against Postgres with RLS. The provider is a fake
// whose vector counts the subjects a text is about, whatever its words.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cfg = {
  cipher: createSecretCipher('k'.repeat(40), 'ai_connections/v1'),
  privateHosts: ['ai.test', 'moved.test'],
};
const id = { x: '', y: '', conn: '', user: '' };
let admin: AiActor;

const SUBJECTS = [
  ['troca', 'devolver', 'arrependi'],
  ['entrega', 'chega', 'frete'],
  ['pagamento', 'parcelar', 'cartão'],
  ['horário', 'aberto', 'abre'],
];
const vectorOf = (text: string) => [
  ...SUBJECTS.map((s) => (s.some((w) => text.toLowerCase().includes(w)) ? 1 : 0)),
  0.1,
];
let sent: string[][] = [];
let fail: ((input: string[]) => unknown) | null = null;
const embed: Embed = async (_conn, req) => {
  sent.push(req.input);
  const err = fail?.(req.input);
  if (err) throw err;
  return { vectors: req.input.map(vectorOf), tokens: 10 * req.input.length };
};
const deps = { cipher: cfg.cipher, embed, timeoutMs: 1000 };
const refusal = (code: string, status?: number) => Object.assign(new Error(code), { code, status });

type Fn<T> = Parameters<typeof withTenant<T>>[2];
const inX = <T>(fn: Fn<T>) => withTenant(app.db, { workspaceIds: [id.x] }, fn);
const inY = <T>(fn: Fn<T>) => withTenant(app.db, { workspaceIds: [id.y] }, fn);
const sys = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);
const ask = (q: string) => findKnowledge(inX, deps, id.x, q);
const choose = (connectionId: string | null = id.conn, model = 'bge-m3') =>
  inX((tx) => putKnowledgeSearch(tx, admin, id.x, { connectionId, model }));
const view = () => inX((tx) => getKnowledgeSearch(tx, admin, id.x));
const add = (title: string, content: string, workspaceId = id.x) =>
  withTenant(app.db, { workspaceIds: [workspaceId] }, (tx) =>
    createDocument(tx, admin, { workspaceId, source: 'text', title, content }),
  );
async function index() {
  for (let i = 0; i < 50; i++) {
    const r = await indexWorkspace(app.db, deps, id.x);
    if (r.status !== 'more') return r;
  }
  throw new Error('never done');
}
const refused = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: { status?: number; code?: string }) => `${e.status} ${e.code}`,
  );

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await sys(async (tx) => {
    const [x, y] = await tx
      .insert(workspaces)
      .values([{ name: 'X' }, { name: 'Y' }])
      .returning();
    const [u] = await tx
      .insert(users)
      .values({ name: 'Ana', email: 'ana@x.test', passwordHash: 'x' })
      .returning();
    Object.assign(id, { x: x?.id, y: y?.id, user: u?.id });
  });
  admin = { id: id.user, name: 'Ana', roleIn: () => 'admin' };
});

beforeEach(async () => {
  sent = [];
  fail = null;
  await sys(async (tx) => {
    await tx.delete(kbSearch);
    await tx.delete(kbDocuments);
    const [c] = await tx
      .insert(aiConnections)
      .values({
        name: `C ${Math.random()}`,
        preset: 'custom',
        baseUrl: 'https://ai.test/v1',
        monthlyTokensPerWorkspace: 100_000,
      })
      .returning();
    id.conn = c?.id as string;
    await tx.insert(workspaceAiConnections).values({ workspaceId: id.x, connectionId: id.conn });
  });
});

afterAll(async () => {
  await app?.close();
  await owner?.close();
  await tdb?.drop();
});

describe('split again (criterion 4)', () => {
  it('splits a document of older rules and keeps its text, date and author', async () => {
    const a = await add('Regras', `Trocas\n\n${'Aceitamos trocas com a nota. '.repeat(8)}`);
    const before = await inX((tx) => tx.select().from(kbDocuments));
    await sys((tx) =>
      tx
        .update(kbChunks)
        .set({ chunker: 1, text: 'velho', tsv: sql`to_tsvector('portuguese', 'velho')` })
        .where(eq(kbChunks.documentId, a.id)),
    );
    expect(await workspacesToIndex(app.db)).toEqual([id.x]);
    expect(await index()).toMatchObject({ status: 'done', split: 1, sent: 0 });
    expect(await inX((tx) => tx.select().from(kbDocuments))).toEqual(before);
    expect(await inX((tx) => searchKnowledge(tx, id.x, 'nota'))).toContain('Trocas\nAceitamos');
    expect(await inX((tx) => splitOldDocument(tx, id.x))).toBe(false);
    expect(await workspacesToIndex(app.db)).toEqual([]);
    // off: nothing left the installation (criterion 7)
    expect(sent).toEqual([]);
  });
});

describe('the choice (criteria 6, 7, 9, 11)', () => {
  it('is of an admin, among the connections of the workspace, tried first when new', async () => {
    const input = { connectionId: id.conn, model: ' bge-m3 ' };
    expect(await inX((tx) => knowledgeSearchToTry(tx, admin, cfg, id.x, input))).toMatchObject({
      model: 'bge-m3',
      conn: { baseUrl: 'https://ai.test/v1' },
    });
    await choose();
    expect(await inX((tx) => knowledgeSearchToTry(tx, admin, cfg, id.x, input))).toBeNull();
    const agent: AiActor = { ...admin, roleIn: () => 'agent' };
    expect(await refused(inX((tx) => putKnowledgeSearch(tx, agent, id.x, input)))).toBe(
      '403 forbidden',
    );
    expect(await refused(inY((tx) => putKnowledgeSearch(tx, admin, id.y, input)))).toBe(
      '404 connection_not_found',
    );
    const rows = await sys((tx) =>
      tx.select().from(auditLog).where(eq(auditLog.action, 'knowledge_search.update')),
    );
    expect(rows.at(-1)?.detail).toMatchObject({ enabled: true });
  });

  it('holds its connection, names who receives data, and lets go when off', async () => {
    await choose();
    expect((await inX((tx) => recipientsOf(tx, id.x))).map((r) => [r.kind, r.host])).toEqual([
      ['knowledge', 'ai.test'],
    ]);
    const master = { id: id.user, name: 'Ana' } as AiActor;
    expect(await refused(sys((tx) => deleteConnection(tx, master, id.conn)))).toBe(
      '409 connection_in_use',
    );
    expect(await refused(sys((tx) => allowConnection(tx, master, id.conn, id.x, false)))).toBe(
      '409 connection_in_use',
    );
    await choose(null);
    expect(await view()).toMatchObject({ connectionId: null });
    expect(await refused(sys((tx) => deleteConnection(tx, master, id.conn)))).toBe('ok');
  });
});

describe('the vectors (criteria 8 to 10, 12)', () => {
  it('sends each passage once, with its title, and again only what changed', async () => {
    await add('Loja', 'Troca em 7 dias.');
    const b = await add('Envio', 'Frete grátis.');
    await choose();
    expect(await view()).toMatchObject({ documents: 2, ready: 0 });
    expect(await index()).toMatchObject({ status: 'done' });
    expect(sent.flat().sort()).toEqual(['Envio\nFrete grátis.', 'Loja\nTroca em 7 dias.']);
    expect(await view()).toMatchObject({ documents: 2, ready: 2, error: null });
    expect(await workspacesToIndex(app.db)).toEqual([]);

    sent = [];
    await inX((tx) => updateDocument(tx, admin, b.id, { title: 'Entrega' }));
    await index();
    expect(sent).toEqual([['Entrega\nFrete grátis.']]);

    // another model, then another address: everything again, and nothing old is used meanwhile
    for (const change of [
      () => choose(id.conn, 'other'),
      () =>
        sys((tx) =>
          tx
            .update(aiConnections)
            .set({ baseUrl: 'https://moved.test/v1' })
            .where(eq(aiConnections.id, id.conn)),
        ),
    ]) {
      await change();
      sent = [];
      expect(await ask('me arrependi')).toBe(NO_PASSAGE);
      sent = [];
      await index();
      expect(sent.flat()).toHaveLength(2);
      expect(await ask('me arrependi')).toContain('Troca em 7 dias');
    }
  });

  it('does not store the vector of a text edited while it was made', async () => {
    const a = await add('Loja', 'Troca em 7 dias.');
    await choose();
    const slow: Embed = async (c, r) => {
      await inX((tx) => updateDocument(tx, admin, a.id, { content: 'Abre às 9h.' }));
      return embed(c, r);
    };
    await indexWorkspace(app.db, { ...deps, embed: slow }, id.x);
    const [row] = await inX((tx) => tx.select().from(kbChunks));
    expect(row).toMatchObject({ text: 'Abre às 9h.', embedding: null, embeddingSpace: null });
  });

  it('counts its tokens apart, and stops at the limit of the connection', async () => {
    await add('Loja', 'Troca em 7 dias.');
    await choose();
    await index();
    const used = (source?: 'embed') =>
      inX((tx) => usedThisMonth(tx, id.x, id.conn, new Date(), source));
    expect([await used(), await used('embed')]).toEqual([0, 10]);
    await sys((tx) =>
      tx
        .update(aiConnections)
        .set({ monthlyTokensPerWorkspace: 10 })
        .where(eq(aiConnections.id, id.conn)),
    );
    sent = [];
    expect(await ask('troca')).toContain('Troca em 7 dias');
    expect(sent).toEqual([]);
    expect(await view()).toMatchObject({ error: BUDGET_SPENT });
    // a higher limit is a reason to try again now
    await sys((tx) =>
      updateConnection(tx, admin, cfg, id.conn, { monthlyTokensPerWorkspace: 1000 }),
    );
    expect(await view()).toMatchObject({ error: null, retryAt: null });
  });

  it('goes on after a failure, and is not held by a passage that is refused', async () => {
    await add('Loja', 'Troca em 7 dias.');
    await add('Ruim', 'Texto proibido.');
    await choose();
    fail = () => refusal('ai_quota_exhausted', 429);
    expect(await index()).toMatchObject({ status: 'stopped', code: 'ai_quota_exhausted' });
    expect(await view()).toMatchObject({ ready: 0, error: 'ai_quota_exhausted' });
    expect(await workspacesToIndex(app.db)).toEqual([]);

    // the same choice again: try now
    await choose();
    fail = (input) =>
      input.some((t) => t.includes('proibido')) ? refusal('ai_provider_error', 400) : null;
    expect(await index()).toMatchObject({ status: 'done' });
    expect(await view()).toMatchObject({ ready: 2, error: null });
    expect(await ask('proibido')).toContain('Texto proibido');

    // refused whatever the text: it is the model, and nothing is marked as seen
    await choose(id.conn, 'wrong');
    fail = () => refusal('ai_provider_error', 400);
    expect(await index()).toMatchObject({ status: 'stopped' });
    expect(await view()).toMatchObject({ ready: 0 });
  });

  it('waits longer at each failure, and for the next day when the quota ended', () => {
    const now = new Date('2026-12-31T22:00:00Z');
    const at = (code: string, n: number) => retryAfter(code, n, now).toISOString();
    expect(at('ai_quota_exhausted', 3)).toBe('2027-01-01T00:05:00.000Z');
    expect(at('ai_timeout', 0)).toBe('2026-12-31T22:01:00.000Z');
    expect(at('ai_timeout', 9)).toBe('2026-12-31T23:00:00.000Z');
  });
});

describe('the question (criteria 13 to 17)', () => {
  it('finds by meaning, by code, and what has no vector yet', async () => {
    await add('Política', 'Troca em 7 dias.');
    for (let i = 0; i < 12; i++) await add(`Envio ${i}`, `Frete número ${i}, a entrega é rápida.`);
    await add('Catálogo', 'A vela LV-180 dura 40 horas.');
    await choose();
    await index();
    expect(await inX((tx) => searchKnowledge(tx, id.x, 'me arrependi'))).toBe(NO_PASSAGE);
    expect(await ask('me arrependi')).toMatch(/^Trecho 1 - Política:\nTroca em 7 dias\./);
    expect(await ask('quando chega a LV-180?')).toContain('dura 40 horas');
    await add('Novo', 'O frete do modelo ZX-9 é por conta da loja.');
    expect(await ask('entrega ZX-9')).toContain('por conta da loja');
  });

  it('answers by words when the provider fails, and does not wait for it again', async () => {
    await add('Loja', 'Troca em 7 dias.');
    await choose();
    await index();
    sent = [];
    fail = () => refusal('ai_timeout');
    expect(await ask('troca')).toContain('Troca em 7 dias');
    expect(await ask('troca')).toContain('Troca em 7 dias');
    expect(sent).toHaveLength(1);
    await inX((tx) =>
      tx
        .update(kbSearch)
        .set({ retryAt: new Date(0) })
        .where(eq(kbSearch.workspaceId, id.x)),
    );
    fail = null;
    expect(await ask('me arrependi')).toContain('Troca em 7 dias');
    expect(await view()).toMatchObject({ error: null, retryAt: null });
  });

  it('never finds a passage of another workspace', async () => {
    await add('De Y', 'Troca só na loja Y.', id.y);
    await choose();
    const [setting] = await inX((tx) => tx.select().from(kbSearch));
    await sys((tx) =>
      tx
        .update(kbChunks)
        .set({ embedding: Buffer.from([127, 0, 0, 0, 13]), embeddingSpace: setting?.space ?? null })
        .where(and(eq(kbChunks.workspaceId, id.y))),
    );
    expect(await ask('troca')).toBe(NO_PASSAGE);
    expect(await refused(inY((tx) => getKnowledgeSearch(tx, admin, id.x)))).toBe('ok');
    expect(await inY((tx) => tx.select().from(kbSearch))).toEqual([]);
  });
});

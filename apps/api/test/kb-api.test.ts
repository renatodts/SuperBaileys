import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAiClient } from '@superbaileys/ai';
import { type FakeProvider, startFakeProvider } from '@superbaileys/ai/testing';
import {
  createDb,
  createSecretCipher,
  type DbHandle,
  hashPassword,
  schema,
  withSystem,
} from '@superbaileys/db';
import {
  allowConnections,
  createTestDatabase,
  makeAdmins,
  type TestDatabase,
} from '@superbaileys/db/testing';
import { SIM_READ_KEY, type SimStore, startSimStore } from '@superbaileys/store/sim';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

// 36-knowledge-base through the api: text, PDF and page documents, access, limits, the PDF
// child process, and "Test" calling `search_knowledge` for real, against real Postgres and Redis,
// a fake provider and a local page server.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const run = randomBytes(3).toString('hex');
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const SECRET = 'k'.repeat(40);
const PASSWORD = 'correct horse battery';
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
let pages: Server;
let pageBase = '';
let pageHtml =
  '<html><head><title>Loja Exemplo</title></head><body><p>Entregamos em Curitiba.</p></body></html>';
let p: FakeProvider;
let sim: SimStore;
const storeCipher = createSecretCipher(SECRET, 'stores/v1');
const id = { a: '', x: '', y: '', agent: '', conn: '' };
const email = (n: string) => `${n}-${run}@kb.com`;

async function pdfOf(texts: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const t of texts) {
    const page = doc.addPage();
    if (t) page.drawText(t, { x: 40, y: 700, size: 12, font });
  }
  return Buffer.from(await doc.save());
}

beforeAll(async () => {
  pages = createServer((req, res) => {
    if (req.url === '/catalogo.pdf') {
      res.setHeader('content-type', 'application/pdf');
      res.end('%PDF-1.4');
      return;
    }
    if (req.url === '/missing') {
      res.statusCode = 404;
      res.end('no');
      return;
    }
    if (req.url === '/empty') {
      res.setHeader('content-type', 'text/html');
      res.end('<html><head><title>Vazia</title></head><body> </body></html>');
      return;
    }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(pageHtml);
  });
  await new Promise<void>((r) => pages.listen(0, '127.0.0.1', r));
  pageBase = `http://127.0.0.1:${(pages.address() as AddressInfo).port}`;

  p = await startFakeProvider();
  sim = await startSimStore();
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  appDb = createDb(tdb.appUrl, { max: 6 });
  const hash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    const [x, y] = await tx
      .insert(schema.workspaces)
      .values([{ name: 'Padaria' }, { name: 'Oficina' }])
      .returning();
    if (!x || !y) throw new Error('seed');
    const users = await tx
      .insert(schema.users)
      .values(
        ['Bruno', 'Ana', 'Yuri', 'Mara'].map((name) => ({
          name,
          email: email(name.toLowerCase()),
          passwordHash: hash,
        })),
      )
      .returning();
    const u = Object.fromEntries(users.map((r) => [r.name, r.id])) as Record<string, string>;
    await makeAdmins(tx, [u.Mara], x.id, y.id);
    await tx.insert(schema.workspaceMembers).values([
      { workspaceId: x.id, userId: u.Bruno as string, role: 'admin' },
      { workspaceId: x.id, userId: u.Ana as string, role: 'agent' },
      { workspaceId: y.id, userId: u.Yuri as string, role: 'admin' },
    ]);
    const [conn] = await tx
      .insert(schema.aiConnections)
      .values({ name: 'Fake', preset: 'custom', baseUrl: p.url })
      .returning();
    await allowConnections(tx);
    const [ag] = await tx
      .insert(schema.aiAgents)
      .values({
        workspaceId: x.id,
        name: 'Vendas',
        connectionId: conn?.id as string,
        model: 'm',
      })
      .returning();
    Object.assign(id, { x: x.id, y: y.id, agent: ag?.id, conn: conn?.id });
  });
  app = buildApp({
    checks: {},
    inbox: {
      db: appDb.db,
      ownerDb: owner.db,
      redis,
      store: { cipher: storeCipher, mode: 'test', simHosts: ['127.0.0.1'], timeoutMs: 2000 },
      ai: {
        cfg: {
          cipher: createSecretCipher(SECRET, 'ai_connections/v1'),
          privateHosts: ['litellm', '127.0.0.1'],
        },
        client: createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 2000 }),
        settingsCipher: createSecretCipher(SECRET, 'ai_settings/v1'),
        web: { privateHosts: ['litellm'], testHosts: ['127.0.0.1'] },
      },
    },
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await sim.close();
  redis.disconnect();
  await appDb.close();
  await owner.close();
  await tdb.drop();
  await new Promise((r) => pages.close(r));
  await p.close();
});

const CSRF = { 'x-sb-csrf': '1' };
const cookies = new Map<string, string>();

async function as(name: string) {
  let cookie = cookies.get(name);
  if (!cookie) {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { ...CSRF, 'x-forwarded-for': `10.9.7.${name.length}` },
      payload: { email: email(name.toLowerCase()), password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    cookie = String(res.headers['set-cookie']).split(';')[0] as string;
    cookies.set(name, cookie);
  }
  const c = cookie;
  const send = (method: 'POST' | 'PATCH') => (url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { cookie: c, ...CSRF }, payload: payload ?? {} });
  return {
    get: (url: string) => app.inject({ method: 'GET', url, headers: { cookie: c } }),
    post: send('POST'),
    patch: send('PATCH'),
    del: (url: string) => app.inject({ method: 'DELETE', url, headers: { cookie: c, ...CSRF } }),
    pdf: (query: string, body: Buffer, type = 'application/pdf') =>
      app.inject({
        method: 'POST',
        url: `/kb/documents/pdf?${query}`,
        headers: { cookie: c, ...CSRF, 'content-type': type },
        payload: body,
      }),
  };
}

const err = (r: { statusCode: number; json: () => { error?: string } }) => [
  r.statusCode,
  r.json().error,
];

describe('text documents (criteria 1-4, 6, 7)', () => {
  it('lets a workspace admin add, list, open, edit and delete a text', async () => {
    const bruno = await as('bruno');
    const big = `Política de trocas. ${'Trocamos em até 7 dias com nota fiscal. '.repeat(5000)}`
      .slice(0, 199_999)
      .concat('.');
    expect(big.length).toBe(200_000);
    const created = await bruno.post('/kb/documents', {
      workspaceId: id.x,
      title: 'Política de trocas',
      content: big,
    });
    expect(created.statusCode).toBe(201);
    const docId = created.json().id as string;
    const list = (await bruno.get(`/kb/documents?workspaceId=${id.x}`)).json();
    expect(list.documents[0]).toMatchObject({
      title: 'Política de trocas',
      source: 'text',
      chars: 200_000,
      updatedBy: 'Bruno',
    });
    expect(list.usage).toMatchObject({ documents: 1, chars: 200_000 });
    const edited = await bruno.patch(`/kb/documents/${docId}`, {
      content: 'Prazo de troca: 7 dias.',
    });
    expect(edited.json().content).toBe('Prazo de troca: 7 dias.');
    expect(
      err(
        await bruno.post('/kb/documents', {
          workspaceId: id.x,
          title: 'x',
          content: 'y'.repeat(200_001),
        }),
      ),
    ).toEqual([400, 'invalid_document']);
    expect(
      err(
        await bruno.post('/kb/documents', {
          workspaceId: id.x,
          title: 'POLÍTICA de trocas',
          content: 'y',
        }),
      ),
    ).toEqual([409, 'title_taken']);
    const tooBig = await bruno.post('/kb/documents', {
      workspaceId: id.x,
      title: 'z',
      content: 'y'.repeat(1_100_000),
    });
    expect(tooBig.statusCode).toBe(413);
    const temp = (
      await bruno.post('/kb/documents', { workspaceId: id.x, title: 'Temp', content: 'apagar' })
    ).json().id;
    expect((await bruno.del(`/kb/documents/${temp}`)).statusCode).toBe(204);
    expect((await bruno.get(`/kb/documents/${temp}`)).statusCode).toBe(404);
  });

  it('refuses attendants (403) and other workspaces (404); masters may manage', async () => {
    const ana = await as('ana');
    const yuri = await as('yuri');
    const mara = await as('mara');
    expect(err(await ana.get(`/kb/documents?workspaceId=${id.x}`))).toEqual([403, 'forbidden']);
    expect(err(await yuri.get(`/kb/documents?workspaceId=${id.x}`))).toEqual([404, 'not_found']);
    const docs = (await (await as('bruno')).get(`/kb/documents?workspaceId=${id.x}`)).json()
      .documents;
    expect((await yuri.get(`/kb/documents/${docs[0].id}`)).statusCode).toBe(404);
    expect((await yuri.del(`/kb/documents/${docs[0].id}`)).statusCode).toBe(404);
    expect((await mara.get(`/kb/documents?workspaceId=${id.x}`)).statusCode).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: `/kb/documents?workspaceId=${id.x}` })).statusCode,
    ).toBe(401);
  });

  it('writes audit rows with no content (15)', async () => {
    const rows = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.auditLog).where(eq(schema.auditLog.targetType, 'kb_document')),
    );
    expect(rows.map((r) => r.action)).toEqual(
      expect.arrayContaining(['kb_document.create', 'kb_document.update', 'kb_document.delete']),
    );
    expect(JSON.stringify(rows.map((r) => r.detail))).not.toContain('Prazo');
  });
});

describe('PDF (criteria 16-18)', () => {
  it('stores the text of a 3-page PDF titled by its file name', async () => {
    const bruno = await as('bruno');
    const pdf = await pdfOf(['Catalogo pagina um', 'Vela aromatica 349', 'Difusor de ambiente']);
    const res = await bruno.pdf(`workspaceId=${id.x}&fileName=Catalogo%202027.pdf`, pdf);
    expect(res.statusCode).toBe(201);
    const doc = (await bruno.get(`/kb/documents/${res.json().id}`)).json();
    expect(doc).toMatchObject({
      title: 'Catalogo 2027',
      source: 'pdf',
      fileName: 'Catalogo 2027.pdf',
    });
    expect(doc.content).toBe('Catalogo pagina um\n\nVela aromatica 349\n\nDifusor de ambiente');
    expect(err(await bruno.patch(`/kb/documents/${doc.id}`, { content: 'x' }))).toEqual([
      400,
      'not_editable',
    ]);
    const again = await bruno.pdf(`workspaceId=${id.x}&fileName=Catalogo%202027.pdf`, pdf);
    expect((await bruno.get(`/kb/documents/${again.json().id}`)).json().title).toBe(
      'Catalogo 2027 (2)',
    );
  });

  it('refuses a scan, a non-PDF, a wrong type and an attendant', async () => {
    const bruno = await as('bruno');
    expect(
      err(await bruno.pdf(`workspaceId=${id.x}&fileName=scan.pdf`, await pdfOf(['', '']))),
    ).toEqual([422, 'pdf_no_text']);
    expect(
      err(await bruno.pdf(`workspaceId=${id.x}&fileName=x.pdf`, Buffer.from('not a pdf'))),
    ).toEqual([422, 'pdf_unreadable']);
    expect(
      err(await bruno.pdf(`workspaceId=${id.x}&fileName=x.pdf`, Buffer.from('x'), 'text/plain')),
    ).toEqual([415, 'not_pdf']);
    const ana = await as('ana');
    expect(
      err(
        await ana.pdf(
          `workspaceId=${id.x}&fileName=x.pdf`,
          await pdfOf(['texto do pdf aqui dentro']),
        ),
      ),
    ).toEqual([403, 'forbidden']);
  });

  it('survives a deflate bomb (the child dies, the api answers 422)', async () => {
    const bruno = await as('bruno');
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    // a content stream of 800 MB of spaces, compressed to under a megabyte, built in pieces
    const { createDeflate } = await import('node:zlib');
    const packed = await new Promise<Buffer>((resolve, reject) => {
      const z = createDeflate({ level: 9 });
      const out: Buffer[] = [];
      z.on('data', (c: Buffer) => out.push(c));
      z.on('end', () => resolve(Buffer.concat(out)));
      z.on('error', reject);
      const mb = Buffer.alloc(1024 * 1024, 0x20);
      let i = 0;
      const pump = () => {
        while (i < 800) {
          i++;
          if (!z.write(mb)) return z.once('drain', pump);
        }
        z.end();
      };
      pump();
    });
    const ref = doc.context.register(doc.context.stream(packed, { Filter: 'FlateDecode' }));
    page.node.set(PDFName.of('Contents'), ref);
    const bytes = Buffer.from(await doc.save());
    expect(bytes.length).toBeLessThan(10 * 1024 * 1024);
    const res = await bruno.pdf(`workspaceId=${id.x}&fileName=bomba.pdf`, bytes);
    expect([422]).toContain(res.statusCode);
    expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
  }, 60_000);
});

describe('pages (criteria 19, 20)', () => {
  it('imports a page titled by its <title> and refreshes it', async () => {
    const bruno = await as('bruno');
    const res = await bruno.post('/kb/documents/page', {
      workspaceId: id.x,
      url: `${pageBase}/loja`,
    });
    expect(res.statusCode).toBe(201);
    const docId = res.json().id as string;
    let doc = (await bruno.get(`/kb/documents/${docId}`)).json();
    expect(doc).toMatchObject({ title: 'Loja Exemplo', source: 'page', url: `${pageBase}/loja` });
    expect(doc.content).toContain('Entregamos em Curitiba.');
    pageHtml =
      '<html><head><title>Loja Exemplo</title></head><body><p>Entregamos em Londrina.</p></body></html>';
    doc = (await bruno.post(`/kb/documents/${docId}/refresh`)).json();
    expect(doc.content).toContain('Londrina');
    expect(
      err(
        await bruno.post(
          `/kb/documents/${(await bruno.get(`/kb/documents?workspaceId=${id.x}`)).json().documents.find((d: { source: string }) => d.source === 'text').id}/refresh`,
        ),
      ),
    ).toEqual([400, 'not_page']);
  });

  it('refuses private hosts, non-HTML, empty and failing pages', async () => {
    const bruno = await as('bruno');
    const page = (url: string) => bruno.post('/kb/documents/page', { workspaceId: id.x, url });
    expect(err(await page('http://10.0.0.1/'))).toEqual([400, 'invalid_url']);
    expect(err(await page('http://litellm/x'))).toEqual([400, 'invalid_url']);
    expect(err(await page('ftp://loja.com/'))).toEqual([400, 'invalid_url']);
    // spaces become %20: 1,990 characters grow past 2,000 once normalized
    expect(err(await page(`https://loja.com/${'a b'.repeat(660)}`))).toEqual([400, 'invalid_url']);
    expect(err(await page(`${pageBase}/catalogo.pdf`))).toEqual([422, 'page_not_html']);
    expect(err(await page(`${pageBase}/empty`))).toEqual([422, 'page_no_text']);
    expect(err(await page(`${pageBase}/missing`))).toEqual([422, 'page_unreadable']);
  });
});

describe('"Test" runs search_knowledge for real (criteria 8, 11, 23)', () => {
  it('offers the tool, returns passages and calls the provider only for the chat', async () => {
    const bruno = await as('bruno');
    let n = 0;
    p.on('/chat/completions', () =>
      ++n === 1
        ? {
            json: {
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'b1',
                        type: 'function',
                        function: {
                          name: 'search_knowledge',
                          arguments: '{"query":"prazo de trocas"}',
                        },
                      },
                    ],
                  },
                },
              ],
              usage: { prompt_tokens: 4, completion_tokens: 1 },
            },
          }
        : {
            json: {
              choices: [{ message: { role: 'assistant', content: 'Em 7 dias.' } }],
              usage: { prompt_tokens: 6, completion_tokens: 2 },
            },
          },
    );
    p.requests.length = 0;
    const res = (
      await bruno.post('/ai-agents/test', {
        workspaceId: id.x,
        agentId: id.agent,
        agent: {
          connectionId: id.conn,
          model: 'm',
          instructions: 'Você atende.',
          temperature: null,
          maxTokens: 200,
          tools: ['search_knowledge'],
          skillIds: [],
          checkReplies: false,
        },
        messages: [{ role: 'user', content: 'qual o prazo de troca?' }],
      })
    ).json();
    p.reset('/chat/completions');
    expect(res).toMatchObject({ ok: true, reply: 'Em 7 dias.' });
    expect(res.tools[0]).toMatchObject({ label: 'Buscar na base', ok: true, simulated: false });
    expect(res.tools[0].result).toContain('Trecho 1 - Política de trocas');
    const first = JSON.parse(p.requests[0]?.body ?? '{}');
    const spec = first.tools.find(
      (t: { function: { name: string } }) => t.function.name === 'search_knowledge',
    );
    expect(spec.function.description).toContain('Documentos: Catalogo 2027');
    const second = JSON.parse(p.requests[1]?.body ?? '{}');
    expect(second.messages.find((m: { role: string }) => m.role === 'tool').content).toContain(
      'Prazo de troca: 7 dias.',
    );
    // the knowledge base never calls the provider itself (criterion 23)
    expect(p.requests.every((r) => r.url.endsWith('/chat/completions'))).toBe(true);
    expect(p.requests).toHaveLength(2);
  });
});

describe('"Test" searches the real store (119-store-product-search criteria 2, 7, 8)', () => {
  const answer = (message: Record<string, unknown>) => ({
    json: {
      choices: [{ message: { role: 'assistant', content: null, ...message } }],
      usage: { prompt_tokens: 4, completion_tokens: 1 },
    },
  });
  const calls = (name: string, args: object) =>
    answer({
      tool_calls: [
        { id: 'b1', type: 'function', function: { name, arguments: JSON.stringify(args) } },
      ],
    });
  const chat = async (script: ReturnType<typeof answer>[]) => {
    const bruno = await as('bruno');
    p.on('/chat/completions', () => script.shift() ?? answer({ content: 'Fim.' }));
    p.requests.length = 0;
    const res = await bruno.post('/ai-agents/test', {
      workspaceId: id.x,
      agentId: id.agent,
      agent: {
        connectionId: id.conn,
        model: 'm',
        instructions: 'Você atende.',
        temperature: null,
        maxTokens: 200,
        skillIds: [],
      },
      messages: [{ role: 'user', content: 'tem 3 camisetas G?' }],
    });
    p.reset('/chat/completions');
    return { res: res.json(), sent: p.requests.map((r) => JSON.parse(r.body ?? '{}')) };
  };
  const offered = (request: { tools?: { function: { name: string } }[] } | undefined) =>
    (request?.tools ?? []).map((t) => t.function.name);
  const catalog = async () =>
    (
      (await (await as('bruno')).get(`/ai-tools?workspaceId=${id.x}`)).json() as { id: string }[]
    ).find((t) => t.id === 'search_products');

  it('says it needs a store and offers nothing while there is none on', async () => {
    expect(await catalog()).toMatchObject({ available: false, reasonCode: 'no_store' });
    const { sent } = await chat([answer({ content: 'Oi!' })]);
    expect(offered(sent[0])).toContain('calculator');
    expect(offered(sent[0])).not.toContain('search_products');
  });

  it('finds the product, never gives the number of units, and the check corrects a wrong price', async () => {
    const storeId = randomUUID();
    await withSystem(owner.db, (tx) =>
      tx.insert(schema.stores).values({
        id: storeId,
        workspaceId: id.x,
        baseUrl: sim.baseUrl,
        readKey: storeCipher.encrypt(Buffer.from(SIM_READ_KEY), `stores:${storeId}:read_key`),
        active: true,
      }),
    );
    // a number that appears nowhere else
    (sim.state.products[1] as { available: number }).available = 8317;
    expect(await catalog()).toMatchObject({ available: true, globalOn: true });
    const { res, sent } = await chat([
      calls('search_products', { query: 'camiseta G', quantity: 3 }),
      answer({ content: 'Temos sim! Cada uma custa R$ 59,00.' }),
      calls('verdict', { problems: [{ what: 'O preço da loja é outro.', fix: 'R$ 69,00' }] }),
      answer({ content: 'Temos sim! Cada uma custa R$ 69,00.' }),
    ]);
    expect(res).toMatchObject({
      ok: true,
      reply: 'Temos sim! Cada uma custa R$ 69,00.',
      check: { status: 'fixed' },
    });
    expect(res.tools[0]).toMatchObject({ name: 'search_products', ok: true, simulated: false });
    const found = sent[1].messages.find((m: { role: string }) => m.role === 'tool').content;
    expect(found).toContain('1. Camiseta básica (G)\nPreço: R$ 69,00\nEm estoque: sim (para 3');
    expect(sent[2].messages.at(-1).content).toContain('"Camiseta básica (G)": R$ 69,00');
    expect(JSON.stringify([res, sent])).not.toContain('8317');
    // one read for the tool and the check
    expect(sim.requests).toHaveLength(2);
  });

  it('says which photo a real conversation would send (130-send-product-photo criterion 9)', async () => {
    const photo = 'https://loja.example.com/fotos/caneca.jpg';
    const { res, sent } = await chat([
      calls('send_product_photo', { photo }),
      answer({ content: 'Essa é a caneca.' }),
    ]);
    expect(offered(sent[0])).toContain('send_product_photo');
    expect(res.tools[0]).toMatchObject({
      simulated: true,
      args: { product: 'Caneca de cerâmica (300 ml)', photo },
    });
  });
});

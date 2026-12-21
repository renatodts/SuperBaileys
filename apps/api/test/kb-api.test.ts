import { randomBytes } from 'node:crypto';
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
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

// 36-knowledge-base through the api: text, PDF and page documents, access, limits, the PDF
// child process, and "Testar" calling `buscar_na_base` for real, against real Postgres and Redis,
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
const logs: string[] = [];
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
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  appDb = createDb(tdb.appUrl, { max: 6 });
  const hash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    const [a] = await tx
      .insert(schema.agencies)
      .values({ name: 'Agência', slug: `kb-${run}` })
      .returning();
    if (!a) throw new Error('seed');
    const [x, y] = await tx
      .insert(schema.companies)
      .values([
        { agencyId: a.id, name: 'Padaria' },
        { agencyId: a.id, name: 'Oficina' },
      ])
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
    await tx.insert(schema.agencyMembers).values({ agencyId: a.id, userId: u.Mara as string });
    await tx.insert(schema.companyMembers).values([
      { agencyId: a.id, companyId: x.id, userId: u.Bruno as string, role: 'admin' },
      { agencyId: a.id, companyId: x.id, userId: u.Ana as string, role: 'agent' },
      { agencyId: a.id, companyId: y.id, userId: u.Yuri as string, role: 'admin' },
    ]);
    const [conn] = await tx
      .insert(schema.aiConnections)
      .values({ agencyId: a.id, name: 'Fake', preset: 'custom', baseUrl: p.url })
      .returning();
    const [ag] = await tx
      .insert(schema.aiAgents)
      .values({
        agencyId: a.id,
        companyId: x.id,
        name: 'Vendas',
        connectionId: conn?.id as string,
        model: 'm',
      })
      .returning();
    Object.assign(id, { a: a.id, x: x.id, y: y.id, agent: ag?.id, conn: conn?.id });
  });
  app = buildApp({
    checks: {},
    inbox: {
      db: appDb.db,
      ownerDb: owner.db,
      redis,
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
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    logs.push(String(chunk));
    return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
  await app.ready();
});

afterAll(async () => {
  await app.close();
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
  it('lets a company admin add, list, open, edit and delete a text', async () => {
    const bruno = await as('bruno');
    const big = `Política de trocas. ${'Trocamos em até 7 dias com nota fiscal. '.repeat(5000)}`
      .slice(0, 199_999)
      .concat('.');
    expect(big.length).toBe(200_000);
    const created = await bruno.post('/kb/documents', {
      companyId: id.x,
      title: 'Política de trocas',
      content: big,
    });
    expect(created.statusCode).toBe(201);
    const docId = created.json().id as string;
    const list = (await bruno.get(`/kb/documents?companyId=${id.x}`)).json();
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
          companyId: id.x,
          title: 'x',
          content: 'y'.repeat(200_001),
        }),
      ),
    ).toEqual([400, 'invalid_document']);
    expect(
      err(
        await bruno.post('/kb/documents', {
          companyId: id.x,
          title: 'POLÍTICA de trocas',
          content: 'y',
        }),
      ),
    ).toEqual([409, 'title_taken']);
    const tooBig = await bruno.post('/kb/documents', {
      companyId: id.x,
      title: 'z',
      content: 'y'.repeat(1_100_000),
    });
    expect(tooBig.statusCode).toBe(413);
    const temp = (
      await bruno.post('/kb/documents', { companyId: id.x, title: 'Temp', content: 'apagar' })
    ).json().id;
    expect((await bruno.del(`/kb/documents/${temp}`)).statusCode).toBe(204);
    expect((await bruno.get(`/kb/documents/${temp}`)).statusCode).toBe(404);
  });

  it('refuses attendants (403) and other companies (404); masters may manage', async () => {
    const ana = await as('ana');
    const yuri = await as('yuri');
    const mara = await as('mara');
    expect(err(await ana.get(`/kb/documents?companyId=${id.x}`))).toEqual([403, 'forbidden']);
    expect(err(await yuri.get(`/kb/documents?companyId=${id.x}`))).toEqual([404, 'not_found']);
    const docs = (await (await as('bruno')).get(`/kb/documents?companyId=${id.x}`)).json()
      .documents;
    expect((await yuri.get(`/kb/documents/${docs[0].id}`)).statusCode).toBe(404);
    expect((await yuri.del(`/kb/documents/${docs[0].id}`)).statusCode).toBe(404);
    expect((await mara.get(`/kb/documents?companyId=${id.x}`)).statusCode).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: `/kb/documents?companyId=${id.x}` })).statusCode,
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
    const res = await bruno.pdf(`companyId=${id.x}&fileName=Catalogo%202027.pdf`, pdf);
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
    const again = await bruno.pdf(`companyId=${id.x}&fileName=Catalogo%202027.pdf`, pdf);
    expect((await bruno.get(`/kb/documents/${again.json().id}`)).json().title).toBe(
      'Catalogo 2027 (2)',
    );
  });

  it('refuses a scan, a non-PDF, a wrong type and an attendant', async () => {
    const bruno = await as('bruno');
    expect(
      err(await bruno.pdf(`companyId=${id.x}&fileName=scan.pdf`, await pdfOf(['', '']))),
    ).toEqual([422, 'pdf_no_text']);
    expect(
      err(await bruno.pdf(`companyId=${id.x}&fileName=x.pdf`, Buffer.from('not a pdf'))),
    ).toEqual([422, 'pdf_unreadable']);
    expect(
      err(await bruno.pdf(`companyId=${id.x}&fileName=x.pdf`, Buffer.from('x'), 'text/plain')),
    ).toEqual([415, 'not_pdf']);
    const ana = await as('ana');
    expect(
      err(
        await ana.pdf(
          `companyId=${id.x}&fileName=x.pdf`,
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
    const res = await bruno.pdf(`companyId=${id.x}&fileName=bomba.pdf`, bytes);
    expect([422]).toContain(res.statusCode);
    expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
  }, 60_000);
});

describe('pages (criteria 19, 20)', () => {
  it('imports a page titled by its <title> and refreshes it', async () => {
    const bruno = await as('bruno');
    const res = await bruno.post('/kb/documents/page', {
      companyId: id.x,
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
          `/kb/documents/${(await bruno.get(`/kb/documents?companyId=${id.x}`)).json().documents.find((d: { source: string }) => d.source === 'text').id}/refresh`,
        ),
      ),
    ).toEqual([400, 'not_page']);
  });

  it('refuses private hosts, non-HTML, empty and failing pages', async () => {
    const bruno = await as('bruno');
    const page = (url: string) => bruno.post('/kb/documents/page', { companyId: id.x, url });
    expect(err(await page('http://10.0.0.1/'))).toEqual([400, 'invalid_url']);
    expect(err(await page('http://litellm/x'))).toEqual([400, 'invalid_url']);
    expect(err(await page('ftp://loja.com/'))).toEqual([400, 'invalid_url']);
    expect(err(await page(`${pageBase}/catalogo.pdf`))).toEqual([422, 'page_not_html']);
    expect(err(await page(`${pageBase}/empty`))).toEqual([422, 'page_no_text']);
    expect(err(await page(`${pageBase}/missing`))).toEqual([422, 'page_unreadable']);
  });
});

describe('Testar runs buscar_na_base for real (criteria 8, 11, 23)', () => {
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
                          name: 'buscar_na_base',
                          arguments: '{"consulta":"prazo de trocas"}',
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
        companyId: id.x,
        agentId: id.agent,
        agent: {
          connectionId: id.conn,
          model: 'm',
          instructions: 'Você atende.',
          temperature: null,
          maxTokens: 200,
          tools: ['buscar_na_base'],
          skillIds: [],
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
      (t: { function: { name: string } }) => t.function.name === 'buscar_na_base',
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

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AiActor } from '../src/ai.js';
import { toolSetup } from '../src/ai-tools.js';
import { createDb, type DbHandle } from '../src/client.js';
import {
  CHUNK_MAX,
  chunkText,
  cleanExtracted,
  createDocument,
  deleteDocument,
  getDocument,
  KB_CHARS_MAX,
  KB_CONTENT_MAX,
  knowledgeTitles,
  listDocuments,
  NO_PASSAGE,
  pageToRefresh,
  queryWords,
  refreshDocument,
  searchForm,
  searchKnowledge,
  singular,
  updateDocument,
} from '../src/knowledge.js';
import { agencies, auditLog, companies, kbChunks, kbDocuments } from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 36-knowledge-base S1-S3 rules against Postgres with RLS: cleaning, limits, chunks, the search
// form, ranking and the result text of `search_knowledge`.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { agency: '', other: '', x: '', y: '', z: '' };

const actor = (roles: Record<string, 'admin' | 'agent'>, isMaster = false): AiActor => ({
  id: null as unknown as string,
  name: 'Ana',
  agencyId: id.agency,
  isMaster,
  roleIn: (c) => roles[c] ?? null,
});
const adminX = () => actor({ [id.x]: 'admin' });
const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);
const inY = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.y] }, fn);
const sys = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);

const addText = (title: string, content: string, companyId = id.x) =>
  (companyId === id.x ? inX : inY)((tx) =>
    createDocument(tx, actor({ [companyId]: 'admin' }), {
      companyId,
      source: 'text',
      title,
      content,
    }),
  );

const refused = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (err) {
    const e = err as { status?: number; code?: string };
    return `${e.status} ${e.code}`;
  }
  return 'ok';
};

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await sys(async (tx) => {
    const [a, b] = await tx
      .insert(agencies)
      .values([
        { name: 'A', slug: 'a' },
        { name: 'B', slug: 'b' },
      ])
      .returning();
    id.agency = a?.id as string;
    id.other = b?.id as string;
    const [x, y, z] = await tx
      .insert(companies)
      .values([
        { agencyId: id.agency, name: 'X' },
        { agencyId: id.agency, name: 'Y' },
        { agencyId: id.other, name: 'Z' },
      ])
      .returning();
    id.x = x?.id as string;
    id.y = y?.id as string;
    id.z = z?.id as string;
  });
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

describe('search form (criterion 9)', () => {
  it('folds accents and singularizes the plurals the stemmer keeps apart', () => {
    expect(searchForm('Promoções e CARTÕES')).toBe('promocao e cartao');
    expect(singular('devolucoes')).toBe('devolucao');
    expect(singular('paes')).toBe('pao');
    expect(singular('jornais')).toBe('jornal');
    expect(singular('papeis')).toBe('papel');
    expect(singular('bens')).toBe('bem');
    expect(singular('flores')).toBe('flor');
    expect(singular('luzes')).toBe('luz');
    expect(singular('trocas')).toBe('troca');
    expect(singular('classe')).toBe('classe');
    expect(singular('as')).toBe('as');
    // review notes: a final "s" that is not a plural stays
    expect(singular('mais')).toBe('mais');
    expect(singular('tres')).toBe('tres');
  });

  it('keeps up to 12 distinct words of 2+ letters or digits', () => {
    expect(queryWords('Qual o prazo de TROCAS? 7 dias!')).toEqual([
      'qual',
      'prazo',
      'de',
      'troca',
      'dia',
    ]);
    const many = Array.from({ length: 20 }, (_, i) => `palavra${i}`).join(' ');
    expect(queryWords(many)).toHaveLength(12);
    expect(queryWords('a ! ?')).toEqual([]);
  });
});

describe('chunks (criterion 5)', () => {
  it('packs paragraphs up to 1,200 characters, then overlaps the previous end', () => {
    const p = (c: string) => `${`${c}`.repeat(10)} `.repeat(45).trim();
    const text = [p('a'), p('b'), p('c')].join('\n\n');
    expect(p('a').length).toBeGreaterThan(480);
    const parts = chunkText(text);
    expect(parts).toHaveLength(2);
    expect(parts[0]?.startsWith('aaaa')).toBe(true);
    expect(parts[1]?.endsWith('cccccccccc')).toBe(true);
    // the second starts with the end of the first, cut at a space
    expect(parts[1]?.startsWith('bbbbbbbbbb')).toBe(true);
    expect(parts.every((c) => c.length <= CHUNK_MAX)).toBe(true);
  });

  it('cuts a text with no spaces hard, with no overlap', () => {
    const parts = chunkText('x'.repeat(3000));
    expect(parts.map((c) => c.length)).toEqual([1200, 1200, 600]);
  });

  it('cuts at a sentence end when there is no blank line', () => {
    const s = 'Frase curta de exemplo aqui. '.repeat(60).trim();
    const parts = chunkText(s);
    expect(parts[0]?.endsWith('.')).toBe(true);
    expect(parts.every((c) => c.length <= CHUNK_MAX)).toBe(true);
  });
});

describe('cleaning (criteria 2, 18)', () => {
  it('cuts extracted text at 200,000 characters and says so', () => {
    const r = cleanExtracted(`${'palavra '.repeat(30_000)}`);
    expect(r.truncated).toBe(true);
    expect(r.content.length).toBeLessThanOrEqual(KB_CONTENT_MAX);
    expect(cleanExtracted('a\u0000b\n\n\n\nc')).toEqual({ content: 'a b\n\nc', truncated: false });
  });
});

describe('documents (criteria 1-7, 15)', () => {
  it('stores a text with its chunks and an audit row without the content', async () => {
    const { id: docId } = await addText(
      'Política de trocas',
      'O prazo para troca é de 7 dias.\n\nTrocas só com nota fiscal.',
    );
    const list = await inX((tx) => listDocuments(tx, adminX(), id.x));
    expect(list.documents.map((d) => [d.title, d.source, d.chunks])).toEqual([
      ['Política de trocas', 'text', 1],
    ]);
    expect(list.usage).toMatchObject({ documents: 1, maxDocuments: 200, maxChars: 2_000_000 });
    const rows = await sys((tx) => tx.select().from(auditLog).where(eq(auditLog.targetId, docId)));
    expect(rows.map((r) => r.action)).toEqual(['kb_document.create']);
    expect(JSON.stringify(rows[0]?.detail)).not.toContain('prazo');
    expect(rows[0]?.detail).toMatchObject({ title: 'Política de trocas', source: 'text' });
  });

  it('refuses a taken title (any case), a long or NUL content, and checks roles', async () => {
    expect(await refused(addText('política DE TROCAS', 'x'))).toBe('409 title_taken');
    expect(await refused(addText('Grande', 'x'.repeat(KB_CONTENT_MAX + 1)))).toBe(
      '400 invalid_document',
    );
    expect(await refused(addText('Nulo', 'a\u0000b'))).toBe('400 invalid_document');
    expect(await refused(addText('', 'x'))).toBe('400 invalid_document');
    const agent = actor({ [id.x]: 'agent' });
    expect(await refused(inX((tx) => listDocuments(tx, agent, id.x)))).toBe('403 forbidden');
    expect(await refused(inX((tx) => listDocuments(tx, actor({}), id.x)))).toBe('404 not_found');
  });

  it('counts an emoji as one character and refuses a title with a line break', async () => {
    // review finding 1: chars must match Postgres char_length (code points)
    const text = 'Abrimos às 9h 😀 e fechamos às 18h.';
    const { id: docId } = await addText('Horário 😀', text);
    const doc = await inX((tx) => getDocument(tx, adminX(), docId));
    expect(doc.chars).toBe(Array.from(text).length);
    await inX((tx) => updateDocument(tx, adminX(), docId, { content: `${text} 🎉` }));
    const after = await inX((tx) => getDocument(tx, adminX(), docId));
    expect(after.chars).toBe(Array.from(text).length + 2);
    expect(await refused(addText('Duas\nlinhas', 'x'))).toBe('400 invalid_document');
    await inX((tx) => deleteDocument(tx, adminX(), docId));
  });

  it('keeps another company out (RLS and the role check)', async () => {
    const { id: docId } = await addText('Só do Y', 'conteúdo do Y', id.y);
    expect(await refused(inX((tx) => getDocument(tx, adminX(), docId)))).toBe('404 not_found');
    const both = actor({ [id.x]: 'admin', [id.y]: 'admin' });
    expect(await refused(inX((tx) => getDocument(tx, both, docId)))).toBe('404 not_found');
    const seen = await inX((tx) => tx.select().from(kbChunks));
    expect(seen.every((c) => c.companyId === id.x)).toBe(true);
  });

  it('edits a text: new chunks in the same transaction; a PDF is rename-only', async () => {
    const { id: docId } = await addText('Entrega', 'Entregamos em São Paulo.');
    const d = await inX((tx) =>
      updateDocument(tx, adminX(), docId, { content: 'Entregamos no Rio de Janeiro.' }),
    );
    expect(d.content).toBe('Entregamos no Rio de Janeiro.');
    expect(await inX((tx) => searchKnowledge(tx, id.x, 'São Paulo'))).toBe(NO_PASSAGE);
    expect(await inX((tx) => searchKnowledge(tx, id.x, 'rio'))).toContain('Rio de Janeiro');
    const pdf = await inX((tx) =>
      createDocument(tx, adminX(), {
        companyId: id.x,
        source: 'pdf',
        fallbackTitle: 'catalogo',
        content: 'texto do pdf',
        fileName: 'catalogo.pdf',
      }),
    );
    expect(
      await refused(inX((tx) => updateDocument(tx, adminX(), pdf.id, { content: 'outro' }))),
    ).toBe('400 not_editable');
    const renamed = await inX((tx) =>
      updateDocument(tx, adminX(), pdf.id, { title: 'Catálogo 2027' }),
    );
    expect(renamed.title).toBe('Catálogo 2027');
    expect(await inX((tx) => searchKnowledge(tx, id.x, 'catálogo'))).toContain('Catálogo 2027');
    expect(await refused(inX((tx) => pageToRefresh(tx, adminX(), pdf.id)))).toBe('400 not_page');
  });

  it('a failed edit keeps the stored text', async () => {
    const { id: docId } = await addText('Horário', 'Abrimos às 9h.');
    expect(
      await refused(inX((tx) => updateDocument(tx, adminX(), docId, { title: 'Entrega' }))),
    ).toBe('409 title_taken');
    const d = await inX((tx) => getDocument(tx, adminX(), docId));
    expect([d.title, d.content]).toEqual(['Horário', 'Abrimos às 9h.']);
  });

  it('gives a derived title " (2)" instead of refusing', async () => {
    const make = () =>
      inX((tx) =>
        createDocument(tx, adminX(), {
          companyId: id.x,
          source: 'page',
          fallbackTitle: 'Loja',
          content: 'página da loja',
          url: 'https://loja.com/',
        }),
      );
    const a = await make();
    const b = await make();
    const ta = await inX((tx) => getDocument(tx, adminX(), a.id));
    const tb = await inX((tx) => getDocument(tx, adminX(), b.id));
    expect([ta.title, tb.title]).toEqual(['Loja', 'Loja (2)']);
    const r = await inX((tx) =>
      refreshDocument(tx, adminX(), b.id, { content: 'novo texto da loja', truncated: false }),
    );
    expect(r.content).toBe('novo texto da loja');
    // review notes: a long derived title with its suffix stays within 120 characters
    const long = 'L'.repeat(119);
    const makeLong = () =>
      inX((tx) =>
        createDocument(tx, adminX(), {
          companyId: id.x,
          source: 'page',
          fallbackTitle: long,
          content: 'página longa',
          url: 'https://loja.com/longa',
        }),
      );
    const c = await makeLong();
    const d = await makeLong();
    const td = await inX((tx) => getDocument(tx, adminX(), d.id));
    expect(td.title.length).toBeLessThanOrEqual(120);
    expect(td.title.endsWith(' (2)')).toBe(true);
    for (const x of [a, b, c, d]) await inX((tx) => deleteDocument(tx, adminX(), x.id));
  });

  it('deletes a document and its chunks', async () => {
    const { id: docId } = await addText('Temporário', 'palavra exclusiva zebra');
    expect(await inX((tx) => searchKnowledge(tx, id.x, 'zebra'))).toContain('zebra');
    await inX((tx) => deleteDocument(tx, adminX(), docId));
    expect(await inX((tx) => searchKnowledge(tx, id.x, 'zebra'))).toBe(NO_PASSAGE);
    const left = await sys((tx) =>
      tx.select().from(kbChunks).where(eq(kbChunks.documentId, docId)),
    );
    expect(left).toEqual([]);
  });
});

describe('limits (criterion 4)', () => {
  it('refuses past 2,000,000 characters and allows shrinking at the limit', async () => {
    const big = 'a '.repeat(KB_CONTENT_MAX / 2).trim();
    const used = (await inY((tx) => listDocuments(tx, actor({ [id.y]: 'admin' }), id.y))).usage
      .chars;
    let last = '';
    let n = 0;
    while (used + (n + 1) * big.length <= KB_CHARS_MAX) {
      last = (await addText(`Grande ${n}`, big, id.y)).id;
      n++;
    }
    expect(await refused(addText('Mais um', big, id.y))).toBe('409 kb_limit');
    const shrunk = await inY((tx) =>
      updateDocument(tx, actor({ [id.y]: 'admin' }), last, { content: 'pequeno' }),
    );
    expect(shrunk.chars).toBe(7);
  });

  it('refuses the 201st document', async () => {
    await sys(async (tx) => {
      const rows = Array.from({ length: 200 }, (_, i) => ({
        agencyId: id.other,
        companyId: id.z,
        title: `Doc ${i}`,
        source: 'text',
        content: 'x',
        chars: 1,
        chunks: 1,
      }));
      await tx.insert(kbDocuments).values(rows);
    });
    const r = await refused(
      withTenant(app.db, { agencyId: id.other, companyIds: [id.z] }, (tx) =>
        createDocument(
          tx,
          { ...actor({ [id.z]: 'admin' }), agencyId: id.other },
          { companyId: id.z, source: 'text', title: 'Outro', content: 'x' },
        ),
      ),
    );
    expect(r).toBe('409 kb_limit');
  });
});

describe('search_knowledge (criteria 8-13)', () => {
  it('finds a singular document with a plural query, accented or not', async () => {
    await addText('Promoção de Natal', 'Nesta promoção todos os produtos têm 20% de desconto.');
    await addText('Pagamento', 'Aceitamos pagamento no cartão e no Pix.');
    for (const q of ['tem promoções?', 'promocoes', 'PROMOÇÃO']) {
      expect(await inX((tx) => searchKnowledge(tx, id.x, q))).toMatch(
        /^Trecho 1 - Promoção de Natal:\nNesta promoção/,
      );
    }
    expect(await inX((tx) => searchKnowledge(tx, id.x, 'cartões'))).toContain('no cartão');
    expect(await inX((tx) => searchKnowledge(tx, id.x, 'Qual o prazo de TROCAS?'))).toMatch(
      /^Trecho 1 - Política de trocas:\nO prazo para troca/,
    );
  });

  it('answers no passage for stopwords, no match or nothing', async () => {
    expect(await inX((tx) => searchKnowledge(tx, id.x, 'o que é isso'))).toBe(NO_PASSAGE);
    expect(await inX((tx) => searchKnowledge(tx, id.x, 'hipopótamo'))).toBe(NO_PASSAGE);
    expect(await inX((tx) => searchKnowledge(tx, id.x, ''))).toBe(NO_PASSAGE);
  });

  it('returns at most 5 passages, ranked, numbered', async () => {
    for (let i = 0; i < 7; i++) await addText(`Garantia ${i}`, `garantia ${'garantia '.repeat(i)}`);
    const r = await inX((tx) => searchKnowledge(tx, id.x, 'garantia'));
    expect(r.match(/^Trecho \d/gm)).toHaveLength(5);
    expect(r).toMatch(/^Trecho 1 - Garantia 6:/);
  });

  it('searches only the given company', async () => {
    expect(await inY((tx) => searchKnowledge(tx, id.y, 'promoção'))).toBe(NO_PASSAGE);
    expect(await inX((tx) => searchKnowledge(tx, id.y, 'conteúdo'))).toBe(NO_PASSAGE);
  });

  it('is offered only when on and the company has documents, naming titles', async () => {
    const choice = {
      tools: ['search_knowledge'],
      toolsOff: ['date_time', 'calculator', 'read_page'],
    };
    const x = await inX((tx) => toolSetup(tx, id.x, choice, []));
    expect(x.offered).toEqual(['search_knowledge']);
    expect(x.specs[0]?.description).toContain('Documentos: Catálogo 2027, Entrega, Garantia 0');
    const titles = await inX((tx) => knowledgeTitles(tx, id.x));
    expect(titles.length).toBeLessThanOrEqual(20);
    const emptyCo = await sys(async (tx) => {
      const [co] = await tx
        .insert(companies)
        .values({ agencyId: id.agency, name: 'Vazia' })
        .returning();
      return co?.id as string;
    });
    const empty = await withTenant(app.db, { agencyId: id.agency, companyIds: [emptyCo] }, (tx) =>
      toolSetup(tx, emptyCo, { ...choice, toolsOff: ['calculator', 'read_page'] }, []),
    );
    expect(empty.offered).toEqual(['date_time']);
  });
});

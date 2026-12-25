import { and, asc, count, eq, gte, inArray, isNotNull, lt, ne, sql, sum } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { AiActor } from './ai.js';
import type { Tx } from './client.js';
import { CONTROL_CHARS } from './contacts.js';
import { InboxError } from './inbox.js';
import { CHUNKER_VERSION, chunkText } from './knowledge-chunks.js';
import { byMeaning } from './knowledge-vectors.js';
import { kbChunks, kbDocuments, kbSearch, users, workspaces } from './schema.js';

// Knowledge base of AI agents (36-knowledge-base, AD-053): a workspace's documents, split into
// passages (`knowledge-chunks.ts`) searched by the `search_knowledge` tool with Postgres full-text search,
// joined with the search by meaning where a workspace has it on (`knowledge-search.ts`, AD-152). Every rule
// that changes what a user or the model sees (cleaning, limits, the search form of a text, ranking, the
// result text) lives here, where the db tests reach it.

export const KB_TITLE_MAX = 120;
export const KB_CONTENT_MAX = 200_000;
export const KB_DOCUMENTS_MAX = 200;
export const KB_CHARS_MAX = 2_000_000;
/** Passages of a search, and what they may add up to: under `TOOL_RESULT_MAX` with their titles. */
export const SEARCH_RESULTS = 10;
export const SEARCH_CHARS = 6000;
export const QUERY_WORDS_MAX = 12;
/** Titles named in the tool's description (criterion 8). */
export const TITLES_IN_SPEC = 20;
export const NO_PASSAGE = 'nenhum trecho encontrado na base de conhecimento';

export type KbSource = 'text' | 'pdf' | 'page';

export interface KbDocumentItem {
  id: string;
  title: string;
  source: KbSource;
  fileName: string | null;
  url: string | null;
  chars: number;
  chunks: number;
  truncated: boolean;
  updatedAt: string;
  updatedBy: string | null;
}

export interface KbDocumentDetail extends KbDocumentItem {
  content: string;
}

export interface KbUsage {
  documents: number;
  chars: number;
  maxDocuments: number;
  maxChars: number;
}

function requireAdminOf(a: AiActor, workspaceId: string): void {
  const role = a.roleIn(workspaceId);
  if (!role) throw new InboxError(404, 'not_found');
  if (role !== 'admin') throw new InboxError(403, 'forbidden');
}

const invalid = () => new InboxError(400, 'invalid_document');

/** Characters as Postgres counts them (code points): an emoji is one (review finding 1). */
export const charCount = (s: string) => {
  let n = 0;
  for (const _ of s) n++;
  return n;
};

// ------------------------------------------------------------------ cleaning (criteria 2, 18)

/** A title as stored: one line of 1..120 characters. */
export function cleanTitle(raw: unknown): string {
  if (typeof raw !== 'string') throw invalid();
  // criterion 2: one line; a line break is refused, other runs of spaces become one
  if (/[\r\n]/.test(raw.trim())) throw invalid();
  const v = raw.trim().replace(/\s+/g, ' ');
  if (v.length < 1 || charCount(v) > KB_TITLE_MAX || CONTROL_CHARS.test(v)) throw invalid();
  return v;
}

/** Pasted text (criterion 2): 1..200,000 characters, no control characters. */
export function cleanContent(raw: unknown): string {
  if (typeof raw !== 'string') throw invalid();
  const v = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
  if (v.length < 1 || charCount(v) > KB_CONTENT_MAX || CONTROL_CHARS.test(v)) throw invalid();
  return v;
}

/**
 * Text read from a PDF or a page (criteria 16, 18, 19): control characters become spaces, runs of
 * blank lines become one, and the text is cut at 200,000 characters (at a space when possible).
 */
export function cleanExtracted(raw: string): { content: string; truncated: boolean } {
  let v = raw
    .replace(/\r\n?/g, '\n')
    .replace(new RegExp(CONTROL_CHARS.source, 'g'), ' ')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  let truncated = false;
  if (charCount(v) > KB_CONTENT_MAX) {
    truncated = true;
    // by code points, so an emoji is never split (review notes)
    const cut = Array.from(v).slice(0, KB_CONTENT_MAX).join('');
    const space = cut.lastIndexOf(' ');
    v = (space > KB_CONTENT_MAX - 200 ? cut.slice(0, space) : cut).trim();
  }
  return { content: v, truncated };
}

/** A derived title (file name or page title) cut to fit, with room for " (n)". */
export function derivedTitle(raw: string, fallback: string): string {
  const v = raw.replace(/\s+/g, ' ').replace(new RegExp(CONTROL_CHARS.source, 'g'), '').trim();
  const t = v || fallback;
  const cps = Array.from(t);
  return cps.length > KB_TITLE_MAX - 5
    ? cps
        .slice(0, KB_TITLE_MAX - 5)
        .join('')
        .trim()
    : t;
}

// ------------------------------------------------------------------ search form (criterion 9)

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

/** Singular of a folded Portuguese word of 4+ letters; the stemmer leaves these plurals apart. */
/** Words whose final "s" is not a plural (`mais` is not the plural of `mal`). */
const NOT_PLURAL = new Set([
  'mais',
  'menos',
  'pais',
  'seis',
  'tres',
  'depois',
  'apos',
  'antes',
  'simples',
  'lapis',
  'onibus',
  'virus',
  'atras',
  'jamais',
  'atraves',
]);

export function singular(w: string): string {
  if (w.length < 4 || !/^[a-z]+$/.test(w) || NOT_PLURAL.has(w)) return w;
  if (w.endsWith('coes')) return `${w.slice(0, -4)}cao`;
  if (w.endsWith('oes') || w.endsWith('aes')) return `${w.slice(0, -3)}ao`;
  if (w.endsWith('ais')) return `${w.slice(0, -3)}al`;
  if (w.endsWith('eis')) return `${w.slice(0, -3)}el`;
  if (w.endsWith('ns')) return `${w.slice(0, -2)}m`;
  if (w.endsWith('res') || w.endsWith('zes') || w.endsWith('ses')) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

/** The form a text is indexed and searched in: lower case, no diacritics, words singularized. */
export function searchForm(text: string): string {
  return fold(text).replace(/[a-z]+/g, singular);
}

/** Up to 12 distinct words of 2+ letters or digits of a query, in search form. */
export function queryWords(query: string): string[] {
  const words = searchForm(query).match(/[a-z0-9]{2,}/g) ?? [];
  return [...new Set(words)].slice(0, QUERY_WORDS_MAX);
}

const tsvOf = (title: string, text: string) =>
  sql`setweight(to_tsvector('portuguese', ${searchForm(title)}), 'A') || to_tsvector('portuguese', ${searchForm(text)})`;

// ------------------------------------------------------------------ reads

const itemColumns = {
  id: kbDocuments.id,
  title: kbDocuments.title,
  source: kbDocuments.source,
  fileName: kbDocuments.fileName,
  url: kbDocuments.url,
  chars: kbDocuments.chars,
  chunks: kbDocuments.chunks,
  truncated: kbDocuments.truncated,
  updatedAt: kbDocuments.updatedAt,
  updatedBy: users.name,
};

type ItemRow = {
  id: string;
  title: string;
  source: string;
  fileName: string | null;
  url: string | null;
  chars: number;
  chunks: number;
  truncated: boolean;
  updatedAt: Date;
  updatedBy: string | null;
};

const itemOf = (r: ItemRow): KbDocumentItem => ({
  ...r,
  source: r.source as KbSource,
  updatedAt: r.updatedAt.toISOString(),
});

async function usageOf(tx: Tx, workspaceId: string, except?: string): Promise<KbUsage> {
  const [row] = await tx
    .select({ n: count(), chars: sum(kbDocuments.chars) })
    .from(kbDocuments)
    .where(
      except
        ? and(eq(kbDocuments.workspaceId, workspaceId), ne(kbDocuments.id, except))
        : eq(kbDocuments.workspaceId, workspaceId),
    );
  return {
    documents: Number(row?.n ?? 0),
    chars: Number(row?.chars ?? 0),
    maxDocuments: KB_DOCUMENTS_MAX,
    maxChars: KB_CHARS_MAX,
  };
}

/** `GET /kb/documents` (criterion 1): title order, with the workspace's usage. */
export async function listDocuments(
  tx: Tx,
  a: AiActor,
  workspaceId: string,
): Promise<{ documents: KbDocumentItem[]; usage: KbUsage; byMeaning: boolean }> {
  requireAdminOf(a, workspaceId);
  const rows = await tx
    .select(itemColumns)
    .from(kbDocuments)
    .leftJoin(users, eq(users.id, kbDocuments.updatedBy))
    .where(eq(kbDocuments.workspaceId, workspaceId))
    .orderBy(sql`lower(${kbDocuments.title})`, asc(kbDocuments.id));
  const on = await tx
    .select({ workspaceId: kbSearch.workspaceId })
    .from(kbSearch)
    .where(eq(kbSearch.workspaceId, workspaceId));
  return {
    documents: rows.map(itemOf),
    usage: await usageOf(tx, workspaceId),
    byMeaning: on.length > 0,
  };
}

async function documentRow(tx: Tx, a: AiActor, id: string, lock = false) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new InboxError(404, 'not_found');
  const q = tx.select().from(kbDocuments).where(eq(kbDocuments.id, id));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw new InboxError(404, 'not_found');
  requireAdminOf(a, row.workspaceId);
  return row;
}

/** `GET /kb/documents/:id` (criterion 6): the item plus the full text. */
export async function getDocument(tx: Tx, a: AiActor, id: string): Promise<KbDocumentDetail> {
  await documentRow(tx, a, id);
  const [row] = await tx
    .select({ ...itemColumns, content: kbDocuments.content })
    .from(kbDocuments)
    .leftJoin(users, eq(users.id, kbDocuments.updatedBy))
    .where(eq(kbDocuments.id, id));
  if (!row) throw new InboxError(404, 'not_found');
  return { ...itemOf(row), content: row.content };
}

// ------------------------------------------------------------------ writes (criteria 2-7, 15)

async function lockWorkspace(tx: Tx, workspaceId: string) {
  const [co] = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for('update');
  if (!co) throw new InboxError(404, 'not_found');
  return co;
}

/** Criterion 4: under the workspace lock, the change keeps 200 documents and 2,000,000 characters. */
async function assertRoom(tx: Tx, workspaceId: string, chars: number, except?: string) {
  const u = await usageOf(tx, workspaceId, except);
  if (!except && u.documents + 1 > KB_DOCUMENTS_MAX) throw new InboxError(409, 'kb_limit');
  if (u.chars + chars > KB_CHARS_MAX) throw new InboxError(409, 'kb_limit');
}

async function titleTaken(tx: Tx, workspaceId: string, title: string, except?: string) {
  const rows = await tx
    .select({ id: kbDocuments.id })
    .from(kbDocuments)
    .where(
      and(
        eq(kbDocuments.workspaceId, workspaceId),
        sql`lower(${kbDocuments.title}) = lower(${title})`,
      ),
    );
  return rows.some((r) => r.id !== except);
}

/** A derived title not taken yet: "X", then "X (2)", "X (3)"... (criteria 16, 19). */
async function freeTitle(tx: Tx, workspaceId: string, base: string): Promise<string> {
  if (!(await titleTaken(tx, workspaceId, base))) return base;
  for (let n = 2; n <= KB_DOCUMENTS_MAX + 1; n++) {
    const suffix = ` (${n})`;
    // the title with its suffix stays within 120 characters (review notes)
    const room = KB_TITLE_MAX - suffix.length;
    const cps = Array.from(base);
    const t = `${cps.length > room ? cps.slice(0, room).join('').trim() : base}${suffix}`;
    if (!(await titleTaken(tx, workspaceId, t))) return t;
  }
  throw new InboxError(409, 'title_taken');
}

/**
 * Splits the text and stores its passages, each in the row of its position. A vector stays with its text
 * while the title is the same, because both were sent to make it.
 */
async function writeChunks(
  tx: Tx,
  doc: { id: string; workspaceId: string; title?: string },
  title: string,
  content: string,
): Promise<number> {
  const old =
    doc.title === title
      ? await tx
          .select({
            text: kbChunks.text,
            embedding: kbChunks.embedding,
            embeddingSpace: kbChunks.embeddingSpace,
          })
          .from(kbChunks)
          .where(and(eq(kbChunks.documentId, doc.id), isNotNull(kbChunks.embeddingSpace)))
      : [];
  const made = new Map(old.map((c) => [c.text, c]));
  const parts = chunkText(content);
  for (let i = 0; i < parts.length; i += 100) {
    await tx
      .insert(kbChunks)
      .values(
        parts.slice(i, i + 100).map((text, k) => ({
          workspaceId: doc.workspaceId,
          documentId: doc.id,
          position: i + k,
          text,
          tsv: tsvOf(title, text),
          chunker: CHUNKER_VERSION,
          embedding: made.get(text)?.embedding ?? null,
          embeddingSpace: made.get(text)?.embeddingSpace ?? null,
        })),
      )
      .onConflictDoUpdate({
        target: [kbChunks.documentId, kbChunks.position],
        set: {
          text: sql`excluded.text`,
          tsv: sql`excluded.tsv`,
          chunker: sql`excluded.chunker`,
          embedding: sql`excluded.embedding`,
          embeddingSpace: sql`excluded.embedding_space`,
        },
      });
  }
  await tx
    .delete(kbChunks)
    .where(and(eq(kbChunks.documentId, doc.id), gte(kbChunks.position, parts.length)));
  return parts.length;
}

/**
 * Splits again one document of older rules (132 criterion 4), with the locks of an edit; its text, date and
 * author stay. Returns whether there was one.
 */
export async function splitOldDocument(tx: Tx, workspaceId: string): Promise<boolean> {
  const oldOnes = and(eq(kbChunks.workspaceId, workspaceId), lt(kbChunks.chunker, CHUNKER_VERSION));
  const [any] = await tx.select({ id: kbChunks.id }).from(kbChunks).where(oldOnes).limit(1);
  if (!any) return false;
  await lockWorkspace(tx, workspaceId);
  const [next] = await tx
    .select({ id: kbChunks.documentId })
    .from(kbChunks)
    .where(oldOnes)
    .orderBy(kbChunks.documentId)
    .limit(1);
  if (!next) return false;
  const [doc] = await tx
    .select()
    .from(kbDocuments)
    .where(eq(kbDocuments.id, next.id))
    .for('update');
  if (!doc) return false;
  const chunks = await writeChunks(tx, doc, doc.title, doc.content);
  if (chunks !== doc.chunks) {
    await tx.update(kbDocuments).set({ chunks }).where(eq(kbDocuments.id, doc.id));
  }
  return true;
}

export interface NewDocument {
  workspaceId: string;
  source: KbSource;
  /** Typed by the admin: a taken one is 409 `title_taken`. */
  title?: string;
  /** From the file name or the page: a taken one gets " (n)". */
  fallbackTitle?: string;
  content: string;
  truncated?: boolean;
  fileName?: string;
  url?: string;
}

/** Stores a document and its chunks with the audit row (criteria 2, 4, 5, 15, 16, 19). */
export async function createDocument(
  tx: Tx,
  a: AiActor,
  input: NewDocument,
): Promise<{ id: string }> {
  requireAdminOf(a, input.workspaceId);
  const content = input.source === 'text' ? cleanContent(input.content) : input.content;
  if (content.length < 1 || charCount(content) > KB_CONTENT_MAX) throw invalid();
  const typed =
    input.title !== undefined && input.title.trim() !== '' ? cleanTitle(input.title) : null;
  if (!typed && !input.fallbackTitle) throw invalid();
  const co = await lockWorkspace(tx, input.workspaceId);
  await assertRoom(tx, co.id, charCount(content));
  let title: string;
  if (typed) {
    if (await titleTaken(tx, co.id, typed)) throw new InboxError(409, 'title_taken');
    title = typed;
  } else {
    title = await freeTitle(tx, co.id, cleanTitle(input.fallbackTitle));
  }
  const [row] = await tx
    .insert(kbDocuments)
    .values({
      workspaceId: co.id,
      title,
      source: input.source,
      fileName: input.fileName ?? null,
      url: input.url ?? null,
      content,
      chars: charCount(content),
      chunks: 1,
      truncated: input.truncated === true,
      createdBy: a.id,
      updatedBy: a.id,
    })
    .returning({ id: kbDocuments.id });
  if (!row) throw new Error('document not stored');
  const n = await writeChunks(tx, { id: row.id, workspaceId: co.id }, title, content);
  await tx.update(kbDocuments).set({ chunks: n }).where(eq(kbDocuments.id, row.id));
  await audit(tx, a, {
    workspaceId: co.id,
    action: 'kb_document.create',
    targetType: 'kb_document',
    targetId: row.id,
    detail: { title, source: input.source, chars: charCount(content) },
  });
  return row;
}

export interface DocumentPatch {
  title?: string;
  content?: string;
}

/**
 * `PATCH /kb/documents/:id` (criterion 6): title of any document, content of a "Text" only;
 * new content replaces the chunks in the same transaction.
 */
export async function updateDocument(
  tx: Tx,
  a: AiActor,
  id: string,
  patch: DocumentPatch,
): Promise<KbDocumentDetail> {
  const peek = await documentRow(tx, a, id);
  if (patch.content !== undefined && peek.source !== 'text') {
    throw new InboxError(400, 'not_editable');
  }
  const title = patch.title !== undefined ? cleanTitle(patch.title) : undefined;
  const content = patch.content !== undefined ? cleanContent(patch.content) : undefined;
  await lockWorkspace(tx, peek.workspaceId);
  const row = await documentRow(tx, a, id, true);
  const changed: string[] = [];
  if (title !== undefined && title !== row.title) changed.push('title');
  if (content !== undefined && content !== row.content) changed.push('content');
  if (changed.length === 0) return getDocument(tx, a, id);
  const nextTitle = title ?? row.title;
  const nextContent = content ?? row.content;
  if (changed.includes('title') && (await titleTaken(tx, row.workspaceId, nextTitle, id))) {
    throw new InboxError(409, 'title_taken');
  }
  if (changed.includes('content')) {
    await assertRoom(tx, row.workspaceId, charCount(nextContent), id);
  }
  // the title is in every chunk's index (door 1): a rename rewrites them too
  const n = await writeChunks(tx, row, nextTitle, nextContent);
  await tx
    .update(kbDocuments)
    .set({
      title: nextTitle,
      content: nextContent,
      chars: charCount(nextContent),
      chunks: n,
      updatedBy: a.id,
      updatedAt: new Date(),
    })
    .where(eq(kbDocuments.id, id));
  await audit(tx, a, {
    workspaceId: row.workspaceId,
    action: 'kb_document.update',
    targetType: 'kb_document',
    targetId: id,
    detail: { title: nextTitle, source: row.source, chars: charCount(nextContent), changed },
  });
  return getDocument(tx, a, id);
}

/** The URL of a "Page" to read again (criterion 20); 400 `not_page` for another source. */
export async function pageToRefresh(tx: Tx, a: AiActor, id: string): Promise<string> {
  const row = await documentRow(tx, a, id);
  if (row.source !== 'page' || !row.url) throw new InboxError(400, 'not_page');
  return row.url;
}

/** Criterion 20: the page's new text replaces content and chunks in one transaction. */
export async function refreshDocument(
  tx: Tx,
  a: AiActor,
  id: string,
  read: { content: string; truncated: boolean },
): Promise<KbDocumentDetail> {
  const peek = await documentRow(tx, a, id);
  if (peek.source !== 'page') throw new InboxError(400, 'not_page');
  if (read.content.length < 1 || charCount(read.content) > KB_CONTENT_MAX) throw invalid();
  await lockWorkspace(tx, peek.workspaceId);
  const row = await documentRow(tx, a, id, true);
  await assertRoom(tx, row.workspaceId, charCount(read.content), id);
  const n = await writeChunks(tx, row, row.title, read.content);
  await tx
    .update(kbDocuments)
    .set({
      content: read.content,
      chars: charCount(read.content),
      chunks: n,
      truncated: read.truncated,
      updatedBy: a.id,
      updatedAt: new Date(),
    })
    .where(eq(kbDocuments.id, id));
  await audit(tx, a, {
    workspaceId: row.workspaceId,
    action: 'kb_document.refresh',
    targetType: 'kb_document',
    targetId: id,
    detail: { title: row.title, source: row.source, chars: charCount(read.content) },
  });
  return getDocument(tx, a, id);
}

/** `DELETE /kb/documents/:id` (criterion 7): its chunks go with it (FK cascade). */
export async function deleteDocument(tx: Tx, a: AiActor, id: string): Promise<void> {
  const row = await documentRow(tx, a, id, true);
  await tx.delete(kbDocuments).where(eq(kbDocuments.id, id));
  await audit(tx, a, {
    workspaceId: row.workspaceId,
    action: 'kb_document.delete',
    targetType: 'kb_document',
    targetId: id,
    detail: { title: row.title, source: row.source, chars: row.chars },
  });
}

// ------------------------------------------------------------------ the tool (criteria 8-13)

/** Up to 20 document titles of the workspace, alphabetical; empty = the tool is not offered. */
export async function knowledgeTitles(tx: Tx, workspaceId: string): Promise<string[]> {
  const rows = await tx
    .select({ title: kbDocuments.title })
    .from(kbDocuments)
    .where(eq(kbDocuments.workspaceId, workspaceId))
    .orderBy(sql`lower(${kbDocuments.title})`)
    .limit(TITLES_IN_SPEC);
  return rows.map((r) => r.title);
}

/** Positions counted in a list before they are joined (reciprocal rank), and what the words weigh. */
const RANK_FROM = 5;
const WORDS_WEIGHT = 0.15;
const LIST_MAX = 20;
/** The first ones by words are always there: a code, or a passage that has no vector yet. */
const WORDS_KEPT = 2;
export const CLOSEST_NOTE =
  '(Estes são os trechos mais próximos da pergunta, e podem não ter a resposta. Se nenhum responder, diga que não tem essa informação.)';

/** Joins the two lists, best first (measured: 132-knowledge-by-meaning, "What was measured"). */
export function joinRanks(words: readonly string[], meaning: readonly string[]): string[] {
  if (meaning.length === 0) return words.slice(0, SEARCH_RESULTS);
  const score = new Map<string, number>();
  const add = (list: readonly string[], weight: number) =>
    list.forEach((id, i) => {
      score.set(id, (score.get(id) ?? 0) + weight / (RANK_FROM + i));
    });
  add(meaning, 1);
  add(words, WORDS_WEIGHT);
  const all = [...score].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  const kept = words.slice(0, WORDS_KEPT);
  const best = all.slice(0, WORDS_KEPT);
  const rest = all.slice(WORDS_KEPT);
  // right after the best ones, so that the limit of characters never leaves them out
  return [...new Set([...best, ...kept, ...rest])].slice(0, SEARCH_RESULTS);
}

/** Passages with any of the words, best first: a word that few passages have, as a code, weighs more. */
async function wordRanks(tx: Tx, workspaceId: string, words: string[]): Promise<string[]> {
  if (words.length === 0) return [];
  const rows = await tx.execute<{ id: string }>(sql`
    with mine as materialized (
      select id, document_id, position, tsv from kb_chunks where workspace_id = ${workspaceId}
    ), words as materialized (
      -- each word is counted once, and not again for every passage
      select q, ln(1 + (select count(*) from mine)::float
        / nullif((select count(*) from mine where tsv @@ q), 0)) as weight
      from (select to_tsquery('portuguese', w) as q from unnest(${sql.param(words)}::text[]) w) x
      where numnode(q) > 0
    )
    select m.id from mine m
      join words w on m.tsv @@ w.q
      join kb_documents d on d.id = m.document_id
    group by m.id, m.position, d.title
    order by sum(ts_rank_cd(m.tsv, w.q) * w.weight) desc,
      lower(d.title), m.position
    limit ${LIST_MAX}`);
  return rows.map((r) => r.id);
}

/**
 * `search_knowledge` (criteria 9, 12; 132 criteria 5, 13): the workspace's best passages for the query, as
 * the model reads them. Read only; the query is never stored or logged.
 */
export async function searchKnowledge(
  tx: Tx,
  workspaceId: string,
  query: string,
  meaning?: { space: string; vector: Buffer },
): Promise<string> {
  const byWords = await wordRanks(tx, workspaceId, queryWords(query));
  const near = meaning
    ? await byMeaning(tx, workspaceId, meaning.space, meaning.vector, LIST_MAX)
    : [];
  const ids = joinRanks(byWords, near);
  if (ids.length === 0) return NO_PASSAGE;
  const rows = await tx
    .select({ id: kbChunks.id, title: kbDocuments.title, text: kbChunks.text })
    .from(kbChunks)
    .innerJoin(kbDocuments, eq(kbDocuments.id, kbChunks.documentId))
    .where(and(eq(kbChunks.workspaceId, workspaceId), inArray(kbChunks.id, ids)));
  const found = new Map(rows.map((r) => [r.id, r]));
  const out: string[] = [];
  let chars = 0;
  for (const id of ids) {
    const r = found.get(id);
    if (!r) continue;
    chars += r.title.length + r.text.length;
    if (out.length > 0 && chars > SEARCH_CHARS) break;
    out.push(`Trecho ${out.length + 1} - ${r.title}:\n${r.text}`);
  }
  if (out.length === 0) return NO_PASSAGE;
  if (near.length > 0) out.push(CLOSEST_NOTE);
  return out.join('\n\n');
}

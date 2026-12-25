import { randomUUID } from 'node:crypto';
import { type Connection, presetOf } from '@superbaileys/ai/rules';
import { and, asc, countDistinct, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import {
  type AiActor,
  type AiConfig,
  holdConnection,
  openConnection,
  recordUsage,
  usedThisMonth,
} from './ai.js';
import type { Db, Tx } from './client.js';
import { InboxError } from './inbox.js';
import { searchKnowledge, splitOldDocument } from './knowledge.js';
import { CHUNKER_VERSION } from './knowledge-chunks.js';
import { packVector } from './knowledge-vectors.js';
import { aiConnections, kbChunks, kbDocuments, kbSearch } from './schema.js';
import { withTenant } from './tenant.js';
import type { AuthCipher } from './wa-crypto.js';

// The search of the knowledge base by meaning (132-knowledge-by-meaning, AD-152): the workspace's choice of
// connection and model, the vectors made in the background and the question of the agent. Whoever calls passes
// the function that asks the provider, always outside a transaction. While anything is missing or fails, the
// search by words answers.

/** How long an agent's question waits for the provider (criterion 14). */
export const QUESTION_TIMEOUT_MS = 4000;
/** Passages sent at once. */
export const EMBED_BATCH = 20;
const MODEL_MAX = 200;
const MINUTE = 60_000;
/** Minutes to the next try, by failures in a row. */
const PAUSES = [1, 5, 15, 60];
export const BUDGET_SPENT = 'budget_exhausted';

export type Embed = (
  conn: Connection,
  req: { model: string; input: string[]; timeoutMs?: number },
) => Promise<{ vectors: number[][]; tokens: number }>;

/** The code of a failed call; anything unknown reads as unreachable. */
export const embedErrorCode = (err: unknown): string => {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.startsWith('ai_') ? code : 'ai_unreachable';
};

// ------------------------------------------------------------------ the choice (criteria 6, 7, 9, 18)

export interface KnowledgeSearchSetting {
  workspaceId: string;
  /** Null: off, the search is by words. */
  connectionId: string | null;
  model: string;
  documents: number;
  /** Documents whose passages were all seen by the provider. */
  ready: number;
  error: string | null;
  retryAt: string | null;
}

function requireAdminOf(a: AiActor, workspaceId: string): void {
  const role = a.roleIn(workspaceId);
  if (!role) throw new InboxError(404, 'not_found');
  if (role !== 'admin') throw new InboxError(403, 'forbidden');
}

async function settingRow(tx: Tx, workspaceId: string, lock = false) {
  const q = tx.select().from(kbSearch).where(eq(kbSearch.workspaceId, workspaceId));
  const [row] = lock ? await q.for('update') : await q;
  return row ?? null;
}

/** A passage still to be sent for a space, or still to be split by the rules of now. */
const waiting = (space: string) =>
  or(
    sql`${kbChunks.embeddingSpace} is distinct from ${space}`,
    lt(kbChunks.chunker, CHUNKER_VERSION),
  );

async function viewOf(tx: Tx, workspaceId: string): Promise<KnowledgeSearchSetting> {
  const row = await settingRow(tx, workspaceId);
  const [all] = await tx
    .select({ n: sql<string>`count(*)` })
    .from(kbDocuments)
    .where(eq(kbDocuments.workspaceId, workspaceId));
  const documents = Number(all?.n ?? 0);
  const off = { connectionId: null, model: '', ready: 0, error: null, retryAt: null };
  if (!row) return { workspaceId, documents, ...off };
  const [left] = await tx
    .select({ n: countDistinct(kbChunks.documentId) })
    .from(kbChunks)
    .where(and(eq(kbChunks.workspaceId, workspaceId), waiting(row.space)));
  return {
    workspaceId,
    documents,
    connectionId: row.connectionId,
    model: row.model,
    ready: documents - Number(left?.n ?? 0),
    error: row.lastError,
    retryAt: row.retryAt?.toISOString() ?? null,
  };
}

export async function getKnowledgeSearch(
  tx: Tx,
  a: AiActor,
  workspaceId: string,
): Promise<KnowledgeSearchSetting> {
  requireAdminOf(a, workspaceId);
  return viewOf(tx, workspaceId);
}

export interface KnowledgeSearchInput {
  /** Null turns it off. */
  connectionId: string | null;
  model: string;
}

function cleanModel(raw: string): string {
  const model = raw.trim().replace(/\s+/g, ' ');
  if (!model) throw new InboxError(400, 'model_required');
  if (model.length > MODEL_MAX) throw new InboxError(400, 'invalid_model');
  return model;
}

/**
 * What to ask the provider before a new choice is stored, so that a wrong model or key is told at once
 * (criterion 6); null when the choice is the one stored, or none.
 */
export async function knowledgeSearchToTry(
  tx: Tx,
  a: AiActor,
  cfg: AiConfig,
  workspaceId: string,
  input: KnowledgeSearchInput,
): Promise<{ conn: Connection; model: string } | null> {
  requireAdminOf(a, workspaceId);
  if (!input.connectionId) return null;
  const model = cleanModel(input.model);
  const row = await holdConnection(tx, workspaceId, input.connectionId);
  if (!row) throw new InboxError(404, 'connection_not_found');
  if (presetOf(row.preset).embeddingModel === null) throw new InboxError(400, 'no_embeddings');
  const now = await settingRow(tx, workspaceId);
  if (now?.connectionId === row.id && now.model === model && now.baseUrl === row.baseUrl) {
    return null;
  }
  const conn = openConnection(cfg.cipher, row);
  if (!conn) throw new InboxError(400, 'ai_key_unreadable');
  return { conn, model };
}

/** Stores the choice, with one audit row when it changed. The same choice again asks for a new try. */
export async function putKnowledgeSearch(
  tx: Tx,
  a: AiActor,
  workspaceId: string,
  input: KnowledgeSearchInput,
): Promise<KnowledgeSearchSetting> {
  requireAdminOf(a, workspaceId);
  if (!input.connectionId) {
    const [gone] = await tx
      .delete(kbSearch)
      .where(eq(kbSearch.workspaceId, workspaceId))
      .returning({ workspaceId: kbSearch.workspaceId });
    if (gone) await auditChoice(tx, a, workspaceId, null);
    return viewOf(tx, workspaceId);
  }
  const model = cleanModel(input.model);
  // lock order: the connection, then the setting, as `release` of `ai.ts`
  const conn = await holdConnection(tx, workspaceId, input.connectionId);
  if (!conn) throw new InboxError(404, 'connection_not_found');
  const now = await settingRow(tx, workspaceId, true);
  const same = now?.connectionId === conn.id && now.model === model && now.baseUrl === conn.baseUrl;
  const next = {
    connectionId: conn.id,
    model,
    baseUrl: conn.baseUrl,
    space: same ? now.space : randomUUID(),
    failures: 0,
    retryAt: null,
    lastError: null,
    updatedAt: new Date(),
  };
  await tx
    .insert(kbSearch)
    .values({ workspaceId, ...next })
    .onConflictDoUpdate({ target: kbSearch.workspaceId, set: next });
  if (!same) await auditChoice(tx, a, workspaceId, conn.name);
  return viewOf(tx, workspaceId);
}

const auditChoice = (tx: Tx, a: AiActor, workspaceId: string, connection: string | null) =>
  audit(tx, a, {
    workspaceId,
    action: 'knowledge_search.update',
    targetType: 'workspace',
    targetId: workspaceId,
    detail: { enabled: connection !== null, connection },
  });

// ------------------------------------------------------------------ failures (criteria 12, 14, 15)

/** When to try again: a spent daily quota, after it is given again at 00:00 UTC. */
export function retryAfter(code: string, failures: number, now: Date): Date {
  if (code === 'ai_quota_exhausted') {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 5));
  }
  const minutes = PAUSES[Math.min(failures, PAUSES.length - 1)] as number;
  return new Date(now.getTime() + minutes * MINUTE);
}

/** Keeps a failure of the choice that was used, once while it waits, whoever else failed meanwhile. */
async function pause(tx: Tx, workspaceId: string, space: string, code: string): Promise<void> {
  const now = new Date();
  const row = await settingRow(tx, workspaceId, true);
  if (row?.space !== space || (row.retryAt && row.retryAt > now)) return;
  await tx
    .update(kbSearch)
    .set({
      failures: row.failures + 1,
      retryAt: retryAfter(code, row.failures, now),
      lastError: code,
    })
    .where(eq(kbSearch.workspaceId, workspaceId));
}

async function recovered(tx: Tx, use: Usable): Promise<void> {
  if (!use.failed) return;
  await tx
    .update(kbSearch)
    .set({ failures: 0, retryAt: null, lastError: null })
    .where(
      and(
        eq(kbSearch.workspaceId, use.workspaceId),
        eq(kbSearch.space, use.space),
        // one that failed after this call began still waits
        or(isNull(kbSearch.retryAt), lte(kbSearch.retryAt, new Date())),
      ),
    );
}

interface Usable {
  workspaceId: string;
  connectionId: string;
  conn: Connection;
  model: string;
  space: string;
  failed: boolean;
}

/** The choice of a workspace, ready to be used; null when it is off, waiting, or has nothing left to spend. */
async function usable(
  tx: Tx,
  cipher: AuthCipher,
  workspaceId: string,
  at: { background: boolean },
): Promise<Usable | null> {
  const row = await settingRow(tx, workspaceId, at.background);
  if (!row || (row.retryAt && row.retryAt > new Date())) return null;
  const [c] = await tx.select().from(aiConnections).where(eq(aiConnections.id, row.connectionId));
  if (!c) return null;
  let space = row.space;
  if (c.baseUrl !== row.baseUrl) {
    // the connection moved: what is stored may be of another model (criterion 9)
    if (!at.background) return null;
    space = randomUUID();
    await tx
      .update(kbSearch)
      .set({ space, baseUrl: c.baseUrl })
      .where(eq(kbSearch.workspaceId, workspaceId));
  }
  const conn = openConnection(cipher, c);
  if (!conn) {
    await pause(tx, workspaceId, space, 'ai_key_unreadable');
    return null;
  }
  // its own count against the same limit: it never takes from the bot (criterion 10)
  const used = await usedThisMonth(tx, workspaceId, c.id, new Date(), 'embed');
  if (used >= c.monthlyTokensPerWorkspace) {
    await pause(tx, workspaceId, space, BUDGET_SPENT);
    return null;
  }
  return {
    workspaceId,
    connectionId: c.id,
    conn,
    model: row.model,
    space,
    failed: row.failures > 0,
  };
}

const spent = (tx: Tx, use: Usable, tokens: number, durationMs: number, outcome: string) =>
  recordUsage(tx, {
    workspaceId: use.workspaceId,
    agentId: null,
    connectionId: use.connectionId,
    source: 'embed',
    model: use.model,
    promptTokens: tokens,
    completionTokens: 0,
    durationMs,
    outcome,
  });

// ------------------------------------------------------------------ the background (criteria 4, 8, 12)

/** Active workspaces with passages to split again or to send, and not waiting. */
export async function workspacesToIndex(db: Db): Promise<string[]> {
  const rows = await db.execute<{ workspace_id: string }>(
    sql`select workspace_id from workspaces_to_index(${CHUNKER_VERSION})`,
  );
  return rows.map((r) => r.workspace_id);
}

/** A refused batch goes one by one for about this long; the next turn goes on. */
const ONE_BY_ONE_MS = 30_000;

/** Documents of older rules split in one turn of a workspace. */
const SPLIT_TURN = 20;

export interface IndexTurn {
  /** `more`: something was done and there may be more; `stopped`: it failed and waits. */
  status: 'more' | 'done' | 'stopped';
  split: number;
  sent: number;
  refused: number;
  code?: string;
}

interface Passage {
  id: string;
  documentId: string;
  title: string;
  text: string;
}

const inputOf = (p: Passage) => `${p.title}\n${p.text}`;

/** The provider refused what it was given, not the connection, the model or the moment. */
function refusedInput(err: unknown): boolean {
  const e = err as { code?: unknown; status?: unknown } | null;
  return e?.code === 'ai_provider_error' && [400, 413, 422].includes(Number(e.status));
}

/** Stores the vectors whose passage and title are still what was sent (criterion 8). */
async function storeVectors(
  tx: Tx,
  space: string,
  made: { passage: Passage; vector: Buffer | null }[],
): Promise<void> {
  // an edit takes these rows first: either it waits for this, or this sees the new title
  const docs = await tx
    .select({ id: kbDocuments.id, title: kbDocuments.title })
    .from(kbDocuments)
    .where(inArray(kbDocuments.id, [...new Set(made.map((m) => m.passage.documentId))]))
    .orderBy(asc(kbDocuments.id))
    .for('share');
  const titles = new Map(docs.map((d) => [d.id, d.title]));
  for (const { passage, vector } of made) {
    if (titles.get(passage.documentId) !== passage.title) continue;
    await tx
      .update(kbChunks)
      .set({ embedding: vector, embeddingSpace: space })
      .where(and(eq(kbChunks.id, passage.id), eq(kbChunks.text, passage.text)));
  }
}

/** One turn of a workspace: old documents first, then one batch of passages. */
export async function indexWorkspace(
  db: Db,
  deps: { cipher: AuthCipher; embed: Embed; timeoutMs: number },
  workspaceId: string,
): Promise<IndexTurn> {
  const inside = <T>(fn: (tx: Tx) => Promise<T>) =>
    withTenant(db, { workspaceIds: [workspaceId] }, fn);
  const turn: IndexTurn = { status: 'done', split: 0, sent: 0, refused: 0 };
  while (turn.split < SPLIT_TURN && (await inside((tx) => splitOldDocument(tx, workspaceId)))) {
    turn.split += 1;
  }
  if (turn.split === SPLIT_TURN) return { ...turn, status: 'more' };

  const work = await inside(async (tx) => {
    const use = await usable(tx, deps.cipher, workspaceId, { background: true });
    if (!use) return null;
    const passages: Passage[] = await tx
      .select({
        id: kbChunks.id,
        documentId: kbChunks.documentId,
        title: kbDocuments.title,
        text: kbChunks.text,
      })
      .from(kbChunks)
      .innerJoin(kbDocuments, eq(kbDocuments.id, kbChunks.documentId))
      .where(and(eq(kbChunks.workspaceId, workspaceId), waiting(use.space)))
      .orderBy(asc(kbChunks.documentId), asc(kbChunks.position))
      .limit(EMBED_BATCH);
    return { use, passages };
  });
  if (!work || work.passages.length === 0) return turn;
  const { use, passages } = work;

  const ask = async (input: string[]) => {
    const started = Date.now();
    try {
      const r = await deps.embed(use.conn, {
        model: use.model,
        input,
        timeoutMs: deps.timeoutMs,
      });
      await inside((tx) => spent(tx, use, r.tokens, Date.now() - started, 'ok'));
      return r.vectors.map(packVector);
    } catch (err) {
      await inside((tx) => spent(tx, use, 0, Date.now() - started, embedErrorCode(err)));
      throw err;
    }
  };
  try {
    const made: { passage: Passage; vector: Buffer | null }[] = [];
    try {
      const vectors = await ask(passages.map(inputOf));
      passages.forEach((passage, i) => {
        made.push({ passage, vector: vectors[i] ?? null });
      });
    } catch (err) {
      if (!refusedInput(err)) throw err;
      // it takes anything else: then it is these texts, and not the model or the connection
      await ask(['ok']);
      const until = Date.now() + ONE_BY_ONE_MS;
      for (const passage of passages) {
        if (made.length > 0 && Date.now() > until) break;
        try {
          made.push({ passage, vector: (await ask([inputOf(passage)]))[0] ?? null });
        } catch (one) {
          if (!refusedInput(one)) throw one;
          made.push({ passage, vector: null });
        }
      }
    }
    await inside(async (tx) => {
      await storeVectors(tx, use.space, made);
      await recovered(tx, use);
    });
    turn.refused = made.filter((m) => !m.vector).length;
    turn.sent = made.length - turn.refused;
    return { ...turn, status: 'more' };
  } catch (err) {
    const code = embedErrorCode(err);
    await inside((tx) => pause(tx, workspaceId, use.space, code));
    return { ...turn, status: 'stopped', code };
  }
}

// ------------------------------------------------------------------ the question (criteria 13 to 17)

/**
 * `search_knowledge`: the best passages for the question, by words and, where it is on, by meaning. `run`
 * opens the tenant's transaction; the provider is asked between two of them.
 */
export async function findKnowledge(
  run: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>,
  deps: { cipher: AuthCipher; embed: Embed },
  workspaceId: string,
  query: string,
): Promise<string> {
  const question = query.trim().slice(0, 2000);
  const use = question
    ? await run((tx) => usable(tx, deps.cipher, workspaceId, { background: false }))
    : null;
  if (!use) return run((tx) => searchKnowledge(tx, workspaceId, query));
  const started = Date.now();
  let vector: Buffer | undefined;
  let tokens = 0;
  let outcome = 'ok';
  try {
    const r = await deps.embed(use.conn, {
      model: use.model,
      input: [question],
      timeoutMs: QUESTION_TIMEOUT_MS,
    });
    tokens = r.tokens;
    if (r.vectors[0]) vector = packVector(r.vectors[0]);
  } catch (err) {
    outcome = embedErrorCode(err);
    // a question it refuses says nothing about the next one
    if (!refusedInput(err)) await run((tx) => pause(tx, workspaceId, use.space, outcome));
  }
  const durationMs = Date.now() - started;
  return run(async (tx) => {
    await spent(tx, use, tokens, durationMs, outcome);
    if (vector) await recovered(tx, use);
    return searchKnowledge(
      tx,
      workspaceId,
      query,
      vector ? { space: use.space, vector } : undefined,
    );
  });
}

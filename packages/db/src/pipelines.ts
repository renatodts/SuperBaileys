import { and, asc, eq, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { Tx } from './client.js';
import { assertCanManage, assertMember, CONTROL_CHARS, canManageCrm } from './contacts.js';
import { type Actor, InboxError } from './inbox.js';
import { placeAfter } from './order.js';
import { botAgents, companies, deals, pipelines, stages } from './schema.js';

// Funnels and their stages (09-sales, 63-sales-pipelines, AD-029, AD-082). Deals are in `deals.ts`.

export const DEFAULT_PIPELINE_NAME = 'Funil de vendas';
export const DEFAULT_STAGES = ['Novo', 'Qualificação', 'Proposta', 'Negociação'] as const;
export const PIPELINE_LIMIT = 10;
export const PIPELINE_NAME_MAX = 40;
export const STAGE_LIMIT = 20;
export const STAGE_NAME_MAX = 40;

/** What a write changed, for the realtime event published after the commit (door 2). */
export interface DealChanged {
  agencyId: string;
  companyId: string;
  dealId?: string;
  contactId?: string;
}

/** Trimmed text of 1..max characters with no control character; 400 otherwise (criteria 12, 20a). */
export function cleanText(raw: string, max: number): string {
  const v = raw.trim();
  if (v.length === 0 || v.length > max || CONTROL_CHARS.test(v)) {
    throw new InboxError(400, 'invalid_request');
  }
  return v;
}

// ------------------------------------------------------------------ funnel

const byOrder = [asc(pipelines.position), asc(pipelines.createdAt), asc(pipelines.id)];

async function companyAgency(tx: Tx, companyId: string) {
  const [co] = await tx
    .select({ id: companies.id, agencyId: companies.agencyId })
    .from(companies)
    .where(eq(companies.id, companyId));
  if (!co) throw new InboxError(404, 'not_found');
  return co;
}

const addDefaultStages = (tx: Tx, p: typeof pipelines.$inferSelect) =>
  tx.insert(stages).values(
    DEFAULT_STAGES.map((name, i) => ({
      agencyId: p.agencyId,
      companyId: p.companyId,
      pipelineId: p.id,
      name,
      position: i,
    })),
  );

/**
 * The company's default funnel, created with its default stages on first use (criteria 2, 26).
 * Two first uses at once: the unique partial index makes the second insert wait and do nothing,
 * and it then reads the winner's funnel and stages.
 */
export async function ensurePipeline(tx: Tx, companyId: string) {
  const find = async () => {
    const [p] = await tx
      .select()
      .from(pipelines)
      .where(and(eq(pipelines.companyId, companyId), eq(pipelines.isDefault, true)));
    return p;
  };
  const found = await find();
  if (found) return found;
  const co = await companyAgency(tx, companyId);
  const [created] = await tx
    .insert(pipelines)
    .values({ agencyId: co.agencyId, companyId, name: DEFAULT_PIPELINE_NAME, isDefault: true })
    .onConflictDoNothing()
    .returning();
  if (!created) {
    const winner = await find();
    if (!winner) throw new InboxError(404, 'not_found');
    return winner;
  }
  await addDefaultStages(tx, created);
  return created;
}

/** A funnel with its stages, both in order. */
export interface Funnel {
  id: string;
  name: string;
  isDefault: boolean;
  stages: { id: string; name: string }[];
}

/** Every funnel of the company, the default one created when there is none yet. */
export async function companyFunnels(tx: Tx, companyId: string): Promise<Funnel[]> {
  await ensurePipeline(tx, companyId);
  const list = await tx
    .select()
    .from(pipelines)
    .where(eq(pipelines.companyId, companyId))
    .orderBy(...byOrder);
  const all = await tx
    .select()
    .from(stages)
    .where(eq(stages.companyId, companyId))
    .orderBy(asc(stages.position), asc(stages.id));
  return list.map((p) => ({
    id: p.id,
    name: p.name,
    isDefault: p.isDefault,
    stages: all.filter((s) => s.pipelineId === p.id).map((s) => ({ id: s.id, name: s.name })),
  }));
}

/** `GET /companies/:id/pipelines` (63-sales-pipelines): the funnels, for every screen that picks one. */
export async function listPipelines(tx: Tx, actor: Actor, companyId: string) {
  assertMember(actor, companyId);
  return {
    pipelines: await companyFunnels(tx, companyId),
    canManage: canManageCrm(actor, companyId),
  };
}

/** `GET /companies/:id/stages`: the default funnel's, read by the panel of the previous release. */
export async function listStages(tx: Tx, actor: Actor, companyId: string) {
  const { pipelines: all } = await listPipelines(tx, actor, companyId);
  return { stages: all.find((p) => p.isDefault)?.stages ?? [] };
}

async function lockPipeline(tx: Tx, pipelineId: string) {
  const [p] = await tx.select().from(pipelines).where(eq(pipelines.id, pipelineId)).for('update');
  if (!p) throw new InboxError(404, 'not_found');
  return p;
}

export async function stagesOf(tx: Tx, pipelineId: string) {
  return tx
    .select()
    .from(stages)
    .where(eq(stages.pipelineId, pipelineId))
    .orderBy(asc(stages.position), asc(stages.id));
}

/**
 * Locks a stage's row: every write of a position in that stage takes it first, before any deal
 * row, so two moves or a move and a renumber never wait on each other in a cycle (AD-064). False
 * when the stage is gone: it may have been deleted while this waited (63-sales-pipelines 10).
 */
export async function lockStage(tx: Tx, stageId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: stages.id })
    .from(stages)
    .where(eq(stages.id, stageId))
    .for('update');
  return rows.length > 0;
}

// ------------------------------------------------------------------ funnels (63-sales-pipelines S1)

/** One change to a company's funnels at a time: their number, order and default (criterion 3). */
const lockFunnels = (tx: Tx, companyId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`pipelines:${companyId}`}))`);

export type PipelineChanged = DealChanged & { pipelineId: string };

/** `POST /pipelines` (criterion 2): the new last funnel, with the default stages. */
export async function createPipeline(
  tx: Tx,
  actor: Actor,
  input: { companyId: string; name: string },
): Promise<PipelineChanged> {
  assertCanManage(actor, input.companyId);
  const name = cleanText(input.name, PIPELINE_NAME_MAX);
  const co = await companyAgency(tx, input.companyId);
  await lockFunnels(tx, co.id);
  await ensurePipeline(tx, co.id);
  const list = await tx.select().from(pipelines).where(eq(pipelines.companyId, co.id));
  if (list.length >= PIPELINE_LIMIT) {
    throw new InboxError(422, 'limit_reached', { limit: 'pipelines' });
  }
  const position = list.reduce((m, p) => Math.max(m, p.position), -1) + 1;
  const [p] = await uniqueName(tx, 'pipeline_exists', (sp) =>
    sp
      .insert(pipelines)
      .values({ agencyId: co.agencyId, companyId: co.id, name, position })
      .returning(),
  );
  if (!p) throw new Error('funnel insert returned nothing');
  await addDefaultStages(tx, p);
  await audit(tx, actor, {
    agencyId: co.agencyId,
    companyId: co.id,
    action: 'pipeline.create',
    targetType: 'pipeline',
    targetId: p.id,
    detail: { name },
  });
  return { agencyId: co.agencyId, companyId: co.id, pipelineId: p.id };
}

/** The funnel of a manager's change, read again under the company's lock. */
async function loadPipelineLocked(tx: Tx, actor: Actor, id: string) {
  const [seen] = await tx.select().from(pipelines).where(eq(pipelines.id, id));
  if (!seen) throw new InboxError(404, 'not_found');
  assertCanManage(actor, seen.companyId);
  await lockFunnels(tx, seen.companyId);
  return lockPipeline(tx, id);
}

/** `PATCH /pipelines/:id` (criterion 3): name, place after another funnel, or the default one. */
export async function updatePipeline(
  tx: Tx,
  actor: Actor,
  id: string,
  patch: { name?: string; after?: string | null; isDefault?: true },
): Promise<DealChanged | null> {
  const p = await loadPipelineLocked(tx, actor, id);
  const details: Record<string, unknown>[] = [];
  let name = p.name;
  if (patch.name !== undefined) {
    name = cleanText(patch.name, PIPELINE_NAME_MAX);
    if (name !== p.name) {
      await uniqueName(tx, 'pipeline_exists', (sp) =>
        sp.update(pipelines).set({ name }).where(eq(pipelines.id, id)),
      );
      details.push({ from: p.name, to: name });
    }
  }
  if (patch.after !== undefined) {
    const list = await tx
      .select()
      .from(pipelines)
      .where(eq(pipelines.companyId, p.companyId))
      .orderBy(...byOrder);
    const order = placeAfter(
      list.map((x) => x.id),
      id,
      patch.after,
    );
    if (order) {
      for (const [k, pid] of order.entries()) {
        if (list.find((x) => x.id === pid)?.position !== k)
          await tx.update(pipelines).set({ position: k }).where(eq(pipelines.id, pid));
      }
      details.push({ name, after: list.find((x) => x.id === patch.after)?.name ?? null });
    }
  }
  if (patch.isDefault && !p.isDefault) {
    // off first: the index allows one default per company, and nobody else sees the gap
    await tx
      .update(pipelines)
      .set({ isDefault: false })
      .where(and(eq(pipelines.companyId, p.companyId), eq(pipelines.isDefault, true)));
    await tx.update(pipelines).set({ isDefault: true }).where(eq(pipelines.id, id));
    details.push({ name, isDefault: true });
  }
  for (const detail of details) {
    await audit(tx, actor, {
      agencyId: p.agencyId,
      companyId: p.companyId,
      action: 'pipeline.update',
      targetType: 'pipeline',
      targetId: id,
      detail,
    });
  }
  return details.length > 0 ? { agencyId: p.agencyId, companyId: p.companyId } : null;
}

async function dealCounts(tx: Tx, pipelineId: string) {
  const [n] = await tx
    .select({
      open: sql<number>`(count(*) filter (where ${deals.status} = 'open'))::int`,
      won: sql<number>`(count(*) filter (where ${deals.status} = 'won'))::int`,
      lost: sql<number>`(count(*) filter (where ${deals.status} = 'lost'))::int`,
    })
    .from(deals)
    .where(eq(deals.pipelineId, pipelineId));
  return n ?? { open: 0, won: 0, lost: 0 };
}

/**
 * `GET /pipelines/:id/usage` (criteria 4, 4a): what the question before a deletion says. A flow uses
 * the funnel when its deal step names it or one of its stages.
 */
export async function pipelineUsage(tx: Tx, actor: Actor, id: string) {
  const [p] = await tx.select().from(pipelines).where(eq(pipelines.id, id));
  if (!p) throw new InboxError(404, 'not_found');
  assertCanManage(actor, p.companyId);
  const refs = [id, ...(await stagesOf(tx, id)).map((s) => s.id)];
  const flows = await tx
    .select({ name: botAgents.name, flow: botAgents.flow })
    .from(botAgents)
    .where(eq(botAgents.companyId, p.companyId))
    .orderBy(sql`lower(${botAgents.name})`);
  return {
    deals: await dealCounts(tx, id),
    flows: flows
      .filter((f) => {
        const text = JSON.stringify(f.flow);
        return refs.some((ref) => text.includes(ref));
      })
      .map((f) => f.name),
  };
}

/** `DELETE /pipelines/:id` (criterion 4): only without deals, never the default one. */
export async function deletePipeline(tx: Tx, actor: Actor, id: string): Promise<DealChanged> {
  const p = await loadPipelineLocked(tx, actor, id);
  if (p.isDefault) throw new InboxError(409, 'default_pipeline');
  // a deal being created holds its stage: wait for it, then count
  await tx
    .select({ id: stages.id })
    .from(stages)
    .where(eq(stages.pipelineId, id))
    .orderBy(asc(stages.id))
    .for('update');
  const n = await dealCounts(tx, id);
  if (n.open + n.won + n.lost > 0) throw new InboxError(409, 'pipeline_not_empty', n);
  await tx.delete(pipelines).where(eq(pipelines.id, id));
  await audit(tx, actor, {
    agencyId: p.agencyId,
    companyId: p.companyId,
    action: 'pipeline.delete',
    targetType: 'pipeline',
    targetId: id,
    detail: { name: p.name },
  });
  return { agencyId: p.agencyId, companyId: p.companyId };
}

// ------------------------------------------------------------------ stages (S4)

const isUnique = (err: unknown) =>
  (err as { code?: string })?.code === '23505' ||
  (err as { cause?: { code?: string } })?.cause?.code === '23505';

async function uniqueName<T>(tx: Tx, code: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await tx.transaction(fn);
  } catch (err) {
    if (isUnique(err)) throw new InboxError(409, code);
    throw err;
  }
}

/** `POST /stages` (criteria 27, 28, 28a): the new last column; the funnel row lock serialises. */
export async function createStage(
  tx: Tx,
  actor: Actor,
  input: { pipelineId: string; name: string },
): Promise<DealChanged & { stageId: string }> {
  const [visible] = await tx.select().from(pipelines).where(eq(pipelines.id, input.pipelineId));
  if (!visible) throw new InboxError(404, 'not_found');
  assertCanManage(actor, visible.companyId);
  const name = cleanText(input.name, STAGE_NAME_MAX);
  const p = await lockPipeline(tx, input.pipelineId);
  const list = await stagesOf(tx, p.id);
  if (list.length >= STAGE_LIMIT) throw new InboxError(422, 'limit_reached', { limit: 'stages' });
  const position = list.reduce((m, s) => Math.max(m, s.position), -1) + 1;
  const [s] = await uniqueName(tx, 'stage_exists', (sp) =>
    sp
      .insert(stages)
      .values({ agencyId: p.agencyId, companyId: p.companyId, pipelineId: p.id, name, position })
      .returning({ id: stages.id }),
  );
  if (!s) throw new Error('stage insert returned nothing');
  await audit(tx, actor, {
    agencyId: p.agencyId,
    companyId: p.companyId,
    action: 'stage.create',
    targetType: 'stage',
    targetId: s.id,
    detail: { name },
  });
  return { agencyId: p.agencyId, companyId: p.companyId, stageId: s.id };
}

async function loadStageLocked(tx: Tx, actor: Actor, id: string) {
  const [s] = await tx.select().from(stages).where(eq(stages.id, id));
  if (!s) throw new InboxError(404, 'not_found');
  assertCanManage(actor, s.companyId);
  const p = await lockPipeline(tx, s.pipelineId);
  // re-read under the lock: a concurrent delete or move may have changed it
  const list = await stagesOf(tx, p.id);
  const stage = list.find((x) => x.id === id);
  if (!stage) throw new InboxError(404, 'not_found');
  return { p, list, stage };
}

/**
 * `PATCH /stages/:id` (criterion 28): rename, swap with the neighbour on the left or right
 * (`move`, kept for old callers), or place right after another stage (`after`, 41-base-components
 * criterion 5, AD-057).
 */
export async function updateStage(
  tx: Tx,
  actor: Actor,
  id: string,
  patch: { name?: string; move?: 'left' | 'right'; after?: string | null },
): Promise<DealChanged | null> {
  if (patch.move !== undefined && patch.after !== undefined)
    throw new InboxError(400, 'invalid_request');
  const { p, list, stage } = await loadStageLocked(tx, actor, id);
  let changed = false;
  if (patch.name !== undefined) {
    const name = cleanText(patch.name, STAGE_NAME_MAX);
    if (name !== stage.name) {
      await uniqueName(tx, 'stage_exists', (sp) =>
        sp.update(stages).set({ name }).where(eq(stages.id, id)),
      );
      await audit(tx, actor, {
        agencyId: p.agencyId,
        companyId: p.companyId,
        action: 'stage.update',
        targetType: 'stage',
        targetId: id,
        detail: { from: stage.name, to: name },
      });
      changed = true;
    }
  }
  if (patch.move) {
    const i = list.findIndex((x) => x.id === id);
    const j = patch.move === 'left' ? i - 1 : i + 1;
    const other = list[j];
    if (other) {
      // positions may tie after old data; renumber the whole order with the swap applied
      const order = [...list];
      order[i] = other;
      order[j] = stage;
      for (const [k, s] of order.entries()) {
        if (s.position !== k)
          await tx.update(stages).set({ position: k }).where(eq(stages.id, s.id));
      }
      await audit(tx, actor, {
        agencyId: p.agencyId,
        companyId: p.companyId,
        action: 'stage.update',
        targetType: 'stage',
        targetId: id,
        detail: { name: stage.name, move: patch.move },
      });
      changed = true;
    }
  }
  if (patch.after !== undefined) {
    const order = placeAfter(
      list.map((x) => x.id),
      id,
      patch.after,
    );
    if (order) {
      for (const [k, sid] of order.entries()) {
        if (list.find((x) => x.id === sid)?.position !== k)
          await tx.update(stages).set({ position: k }).where(eq(stages.id, sid));
      }
      const before =
        patch.after === null ? null : (list.find((x) => x.id === patch.after)?.name ?? null);
      await audit(tx, actor, {
        agencyId: p.agencyId,
        companyId: p.companyId,
        action: 'stage.update',
        targetType: 'stage',
        targetId: id,
        detail: { name: stage.name, after: before },
      });
      changed = true;
    }
  }
  return changed ? { agencyId: p.agencyId, companyId: p.companyId } : null;
}

/** `DELETE /stages/:id` (criteria 29, 28a): only an empty stage, never the last one. */
export async function deleteStage(tx: Tx, actor: Actor, id: string): Promise<DealChanged> {
  const { p, list, stage } = await loadStageLocked(tx, actor, id);
  // a deal being created in it or moved to it holds the stage: wait for it, then count (63 criterion 10)
  await lockStage(tx, id);
  const [n] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(deals)
    .where(eq(deals.stageId, id));
  if ((n?.n ?? 0) > 0) throw new InboxError(409, 'stage_not_empty', { count: n?.n ?? 0 });
  if (list.length <= 1) throw new InboxError(409, 'last_stage');
  await tx.delete(stages).where(eq(stages.id, id));
  await audit(tx, actor, {
    agencyId: p.agencyId,
    companyId: p.companyId,
    action: 'stage.delete',
    targetType: 'stage',
    targetId: id,
    detail: { name: stage.name },
  });
  return { agencyId: p.agencyId, companyId: p.companyId };
}

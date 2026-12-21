import { type DealEffect, type Effect, foldName, pickStage } from '@superbaileys/bot-engine';
import { and, asc, count, eq } from 'drizzle-orm';
import { audit } from './accounts.js';
import { type BotEvent, event } from './bot.js';
import type { Tx } from './client.js';
import { ensurePipeline, lockStage, topPosition } from './deals.js';
import { contacts, type conversations, deals, stages } from './schema.js';

// Deals a bot creates (57-flow-deal-step, AD-073): the one insert shared by the "Negócio" step of a
// flow and the AI's `criar_negocio` (18-ai-tools), so both follow the same caps and stage rules.

/** Deals one run may create, by the flow and its AI together (18-ai-tools criterion 17). */
export const DEALS_PER_RUN = 3;

type Contact = typeof contacts.$inferSelect;
type Conversation = typeof conversations.$inferSelect;

export interface BotDeal {
  contact: Pick<Contact, 'id' | 'agencyId' | 'companyId'>;
  conversationId: string;
  runId: string;
  actor: { id: null; name: string };
  title: string;
  valueCents: number | null;
  stage: DealEffect['stage'];
}
export type BotDealResult =
  /** `stageMissed`: the stage asked for is not there, the funnel's first took its place. */
  | { ok: true; dealId: string; stage: string; stageMissed: boolean }
  | { ok: false; why: 'limit' | 'no_stage' }
  | { ok: false; why: 'duplicate'; title: string };

/**
 * Creates an open deal with no owner on top of its stage, audited as the bot (criteria 5, 6, 10).
 * The caller holds the locks of the conversation and the contact.
 */
export async function insertBotDeal(tx: Tx, d: BotDeal): Promise<BotDealResult> {
  const c = d.contact;
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(deals)
    .where(eq(deals.createdByRunId, d.runId));
  if (Number(n) >= DEALS_PER_RUN) return { ok: false, why: 'limit' };
  const open = await tx
    .select({ title: deals.title })
    .from(deals)
    .where(and(eq(deals.contactId, c.id), eq(deals.status, 'open')))
    .orderBy(asc(deals.createdAt));
  const same = open.find((x) => foldName(x.title) === foldName(d.title));
  if (same) return { ok: false, why: 'duplicate', title: same.title };
  const p = await ensurePipeline(tx, c.companyId);
  const pick = async () =>
    pickStage(
      await tx
        .select()
        .from(stages)
        .where(eq(stages.pipelineId, p.id))
        .orderBy(asc(stages.position), asc(stages.id)),
      d.stage,
    );
  let picked = await pick();
  if (!picked.stage) return { ok: false, why: 'no_stage' };
  await lockStage(tx, picked.stage.id);
  // the stage may have been deleted while this waited for its lock
  const locked = picked.stage.id;
  picked = await pick();
  if (!picked.stage) return { ok: false, why: 'no_stage' };
  if (picked.stage.id !== locked) await lockStage(tx, picked.stage.id);
  const stage = picked.stage;
  const [row] = await tx
    .insert(deals)
    .values({
      agencyId: c.agencyId,
      companyId: c.companyId,
      pipelineId: p.id,
      stageId: stage.id,
      contactId: c.id,
      conversationId: d.conversationId,
      title: d.title,
      valueCents: d.valueCents,
      ownerUserId: null,
      createdBy: null,
      createdByRunId: d.runId,
      // 48-screen-layout criterion 25: a new deal goes to the top of its stage
      position: await topPosition(tx, stage.id),
    })
    .returning({ id: deals.id });
  if (!row) throw new Error('deal insert returned nothing');
  await audit(tx, d.actor, {
    agencyId: c.agencyId,
    companyId: c.companyId,
    action: 'deal.create',
    targetType: 'deal',
    targetId: row.id,
    detail: { title: d.title, stage: stage.name, valueCents: d.valueCents },
  });
  return { ok: true, dealId: row.id, stage: stage.name, stageMissed: picked.missed };
}

/** The line of a created deal among the run's actions (18-ai-tools criterion 17a). */
export const dealActionText = (title: string, stage: string) =>
  `Negócio criado: ${title} (etapa ${stage})`;

const sqlCode = (err: unknown): string | undefined => {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code ?? e?.cause?.code;
};
/** Deadlock, serialization, lock or statement timeout: the whole job runs again, not this deal. */
const RETRY_CODES = ['40P01', '40001', '55P03', '57014'];

export interface AppliedDeals {
  created: { dealId: string; contactId: string }[];
  /** For the run's `aiActions`, which the AI reads later (criterion 10). */
  actions: string[];
}

/**
 * Creates the deals of a turn's effects, one history line each (criteria 5, 10, 12). Each runs in
 * a savepoint: a deal that cannot be stored never undoes the turn or its message (criterion 8a).
 */
export async function applyDeals(
  tx: Tx,
  c: Conversation,
  run: { id: string; agentName: string },
  effects: readonly Effect[],
): Promise<AppliedDeals> {
  const out: AppliedDeals = { created: [], actions: [] };
  const wanted = effects.filter((e): e is DealEffect => e.type === 'createDeal');
  if (wanted.length === 0 || c.groupId || !c.contactId) return out;
  // the contact's lock makes "same open title" hold against the AI and another run
  const [contact] = await tx
    .select()
    .from(contacts)
    .where(eq(contacts.id, c.contactId))
    .for('update');
  if (!contact) return out;
  for (const e of wanted) {
    const base = { event: 'bot_deal' as const, agentName: run.agentName, title: e.title };
    let line: BotEvent;
    try {
      const r = await tx.transaction((sp) =>
        insertBotDeal(sp, {
          contact,
          conversationId: c.id,
          runId: run.id,
          actor: { id: null, name: `Bot ${run.agentName}` },
          title: e.title,
          valueCents: e.valueCents,
          stage: e.stage,
        }),
      );
      if (r.ok) {
        out.created.push({ dealId: r.dealId, contactId: contact.id });
        out.actions.push(dealActionText(e.title, r.stage));
        const notes = r.stageMissed ? [...e.notes, 'stage'] : e.notes;
        line = {
          ...base,
          dealId: r.dealId,
          stage: r.stage,
          ...(e.valueCents !== null ? { valueCents: e.valueCents } : {}),
          ...(notes.length > 0 ? { notes } : {}),
        };
      } else {
        line = { ...base, skipped: r.why, ...(e.notes.length > 0 ? { notes: e.notes } : {}) };
      }
    } catch (err) {
      const code = sqlCode(err);
      if (code && RETRY_CODES.includes(code)) throw err;
      line = { ...base, skipped: 'failed', ...(code ? { code } : {}) };
    }
    await event(tx, c, line);
  }
  return out;
}

import { type DealEffect, type Effect, foldName, pickPlace } from '@superbaileys/bot-engine';
import { and, asc, count, eq } from 'drizzle-orm';
import { audit } from './accounts.js';
import { type BotEvent, event } from './bot.js';
import { filledText, type ReadDealData, readDealData } from './bot-deal-data.js';
import type { Tx } from './client.js';
import { topPosition } from './deals.js';
import { companyFunnels, lockStage } from './pipelines.js';
import { contacts, type conversations, deals } from './schema.js';

// Deals a bot creates (57-flow-deal-step, AD-073): the one insert shared by the "Negócio" step of a
// flow and the AI's `criar_negocio` (18-ai-tools), so both follow the same caps and stage rules.

/** Deals one run may create, by the flow and its AI together (18-ai-tools criterion 17). */
export const DEALS_PER_RUN = 3;

type Contact = typeof contacts.$inferSelect;
type Conversation = typeof conversations.$inferSelect;

export interface BotDeal {
  /** Set when the deal was tried before and rolled back; absent: a new one. */
  id?: string | undefined;
  contact: Pick<Contact, 'id' | 'agencyId' | 'companyId'>;
  conversationId: string;
  runId: string;
  actor: { id: null; name: string };
  title: string;
  valueCents: number | null;
  stage: DealEffect['stage'];
  /** Absent: the company's default funnel. */
  pipelineId?: string | undefined;
  /** Owner, date and fields already read for this company (87-bot-deal-fields). */
  data?: ReadDealData | undefined;
}
export type BotDealResult =
  | {
      ok: true;
      dealId: string;
      pipelineId: string;
      stage: string;
      /** The funnel's name, when the company has two or more. */
      pipeline?: string;
      /** What was asked for and is not there; the default funnel or the first stage took its place. */
      missed: ('pipeline' | 'stage')[];
    }
  | { ok: false; why: 'limit' | 'no_stage' }
  | { ok: false; why: 'duplicate'; title: string };

/**
 * The stage a bot's deal goes to, locked. The stage or its funnel may be deleted while this waits for
 * the lock: it then picks again from what is left (criterion 11).
 */
async function holdPlace(tx: Tx, companyId: string, wanted: Pick<BotDeal, 'stage' | 'pipelineId'>) {
  for (let round = 0; round < 5; round++) {
    const funnels = await companyFunnels(tx, companyId);
    const { stage, pipelineId } = wanted;
    const place = pickPlace(funnels, { stage, ...(pipelineId ? { pipelineId } : {}) });
    if (!place?.stage) return null;
    if (await lockStage(tx, place.stage.id)) {
      return { ...place, stage: place.stage, several: funnels.length > 1 };
    }
  }
  return null;
}

/**
 * Creates an open deal on top of its stage, audited as the bot (criteria 5, 6, 10).
 * The caller holds the locks of the conversation and the contact.
 */
export async function insertBotDeal(tx: Tx, d: BotDeal): Promise<BotDealResult> {
  const c = d.contact;
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(deals)
    .where(eq(deals.createdByRunId, d.runId));
  if (Number(n) >= DEALS_PER_RUN) return { ok: false, why: 'limit' };
  const place = await holdPlace(tx, c.companyId, d);
  if (!place) return { ok: false, why: 'no_stage' };
  const { funnel, stage, several } = place;
  // the same open title counts inside the funnel (63-sales-pipelines criterion 17)
  const open = await tx
    .select({ title: deals.title })
    .from(deals)
    .where(
      and(eq(deals.contactId, c.id), eq(deals.pipelineId, funnel.id), eq(deals.status, 'open')),
    )
    .orderBy(asc(deals.createdAt));
  const same = open.find((x) => foldName(x.title) === foldName(d.title));
  if (same) return { ok: false, why: 'duplicate', title: same.title };
  const filled = d.data?.fields ?? [];
  const [row] = await tx
    .insert(deals)
    .values({
      ...(d.id ? { id: d.id } : {}),
      agencyId: c.agencyId,
      companyId: c.companyId,
      pipelineId: funnel.id,
      stageId: stage.id,
      contactId: c.id,
      conversationId: d.conversationId,
      title: d.title,
      valueCents: d.valueCents,
      ownerUserId: d.data?.owner?.id ?? null,
      expectedCloseOn: d.data?.closeOn ?? null,
      ...(filled.length > 0
        ? { customFields: Object.fromEntries(filled.map((f) => [f.key, f.value])) }
        : {}),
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
    detail: {
      title: d.title,
      stage: stage.name,
      valueCents: d.valueCents,
      ...(several ? { pipeline: funnel.name } : {}),
      ...(filled.length > 0 ? { fields: filled.map((f) => f.label) } : {}),
      contactId: c.id,
    },
  });
  return {
    ok: true,
    dealId: row.id,
    pipelineId: funnel.id,
    stage: stage.name,
    ...(several ? { pipeline: funnel.name } : {}),
    missed: place.missed,
  };
}

/** The line of a created deal among the run's actions (18-ai-tools criterion 17a). */
export const dealActionText = (
  title: string,
  stage: string,
  pipeline?: string,
  data?: ReadDealData,
) =>
  `Negócio criado: ${title} (${pipeline ? `funil ${pipeline}, ` : ''}etapa ${stage})${data ? filledText(data) : ''}`;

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
      const { r, data } = await tx.transaction(async (sp) => {
        const data = await readDealData(sp, c.companyId, e.data);
        const r = await insertBotDeal(sp, {
          contact,
          conversationId: c.id,
          runId: run.id,
          actor: { id: null, name: `Bot ${run.agentName}` },
          title: e.title,
          valueCents: e.valueCents,
          stage: e.stage,
          pipelineId: e.pipelineId,
          data,
        });
        return { r, data };
      });
      if (r.ok) {
        out.created.push({ dealId: r.dealId, contactId: contact.id });
        out.actions.push(dealActionText(e.title, r.stage, r.pipeline, data));
        const notes = [...e.notes, ...r.missed, ...data.missed];
        line = {
          ...base,
          dealId: r.dealId,
          stage: r.stage,
          ...(r.pipeline ? { pipeline: r.pipeline } : {}),
          ...(e.valueCents !== null ? { valueCents: e.valueCents } : {}),
          ...(data.owner ? { owner: data.owner.name } : {}),
          ...(data.closeOn ? { closeOn: data.closeOn } : {}),
          // names only: the values are the deal's
          ...(data.fields.length > 0 ? { fields: data.fields.map((f) => f.label) } : {}),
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

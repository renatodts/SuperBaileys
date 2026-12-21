import {
  ACTIONS_KEPT,
  AI_NEW_TAGS_PER_RUN,
  AI_NOTE_MAX,
  AI_NOTES_PER_RUN,
  AUTOFILL_TOOLS,
  type CrmTool,
  clip,
  foldName,
  type RunState,
  type ToolOutcome,
  WRITE_TOOLS,
} from '@superbaileys/bot-engine';
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import { NAME_FIELD } from './ai-tools.js';
import { activeRun, isOneToOne, lockConversation } from './bot.js';
import type { AiCall, AiTurnRef } from './bot-ai.js';
import type { Db, Tx } from './client.js';
import {
  AUDIT_VALUE_MAX,
  CONTROL_CHARS,
  NAME_MAX,
  parseFieldValue,
  TAG_LIMIT,
  TAG_NAME_MAX,
} from './contacts.js';
import { DEAL_TITLE_MAX, DEAL_VALUE_MAX, ensurePipeline } from './deals.js';
import { NIL_UUID } from './groups.js';
import {
  botRuns,
  companies,
  contacts,
  contactTags,
  customFields,
  deals,
  messages,
  stages,
  tags,
} from './schema.js';
import { withTenant } from './tenant.js';

// The CRM and sales tools of an AI turn (18-ai-tools S2, criteria 13-18, 38, 41). They act only
// on the conversation's contact, only on the fields and tags the agent picked, never clear a value
// and never close a deal. Every write re-checks the run under the conversation's lock (criterion
// 14) and records what it did in the run (criterion 17a) in the same transaction.

/** Deals one run's AI may create (criterion 17). */
export const DEALS_PER_RUN = 3;

/**
 * A CRM tool's result; `contactChanged` asks the worker for a realtime `contact` event and
 * `noteAdded` for the conversation's `message` event (34-ai-extra-tools criterion 4).
 */
export type CrmOutcome = ToolOutcome & { contactChanged?: boolean; noteAdded?: boolean };

/** Answer of an auto-fill tool on a contact or company that switched it off (criterion 10). */
export const AUTOFILL_OFF = 'erro: preenchimento automático desligado para este contato';

const STOP: CrmOutcome = { content: 'erro: a conversa mudou', ok: false, stop: true };
const err = (content: string): CrmOutcome => ({ content, ok: false });

/** Reais as cents: "349,90", "349.9", "R$ 10" (criterion 17); null when not a valid amount. */
export function parseReais(raw: string): number | null {
  const v = raw.replace(/^R\$\s*/i, '').trim();
  if (!/^\d{1,12}([.,]\d{1,2})?$/.test(v)) return null;
  const [int, dec = ''] = v.split(/[.,]/);
  const cents = Number(int) * 100 + Number(dec.padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents <= DEAL_VALUE_MAX ? cents : null;
}

const cutAudit = (v: unknown) => (typeof v === 'string' ? clip(v, AUDIT_VALUE_MAX + 1) : v);

const ctxOf = (r: AiTurnRef) => ({ agencyId: r.agencyId, companyIds: [r.companyId] });

type Contact = typeof contacts.$inferSelect;

async function pickedFields(tx: Tx, companyId: string, keys: readonly string[]) {
  const wanted = keys.filter((k) => k !== NAME_FIELD);
  if (wanted.length === 0) return [];
  return tx
    .select()
    .from(customFields)
    .where(and(eq(customFields.companyId, companyId), inArray(customFields.key, wanted)))
    .orderBy(asc(customFields.position));
}

async function pickedTags(tx: Tx, companyId: string, ids: readonly string[]) {
  if (ids.length === 0) return [];
  return tx
    .select()
    .from(tags)
    .where(and(eq(tags.companyId, companyId), inArray(tags.id, [...ids])))
    .orderBy(asc(tags.name));
}

/** Labels of the picked fields ("Nome" for the name) and names of the picked tags, for the prompt. */
export async function pickedNames(
  tx: Tx,
  companyId: string,
  crm: { fields: readonly string[]; tags: readonly string[] },
) {
  const fields = (await pickedFields(tx, companyId, crm.fields)).map((f) => f.label);
  if (crm.fields.includes(NAME_FIELD) && !fields.some((l) => l.toLowerCase() === 'nome')) {
    fields.unshift('Nome');
  }
  const tagNames = (await pickedTags(tx, companyId, crm.tags)).map((t) => t.name);
  return { fields, tags: tagNames };
}

async function openDeals(tx: Tx, contactId: string) {
  return tx
    .select({
      id: deals.id,
      title: deals.title,
      pipelineId: deals.pipelineId,
      stageId: deals.stageId,
      stage: stages.name,
    })
    .from(deals)
    .innerJoin(stages, eq(stages.id, deals.stageId))
    .where(and(eq(deals.contactId, contactId), eq(deals.status, 'open')))
    .orderBy(asc(deals.createdAt));
}

const showValue = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

/** `ler_contato` (criteria 13, 38, 41): only picked fields and tags, deals without values. */
async function readContact(tx: Tx, ref: AiTurnRef, call: AiCall): Promise<CrmOutcome> {
  if (!call.contactId) return err('erro: contato não encontrado');
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, call.contactId));
  if (!c) return err('erro: contato não encontrado');
  const lines = [`Nome: ${c.name ?? '(sem nome)'}`];
  if (c.phone) lines.push(`Telefone: +${c.phone}`);
  const tagDefs = await pickedTags(tx, c.companyId, call.crm.tags);
  if (tagDefs.length > 0) {
    const on = await tx
      .select({ tagId: contactTags.tagId })
      .from(contactTags)
      .where(eq(contactTags.contactId, c.id));
    const has = new Set(on.map((t) => t.tagId));
    const names = tagDefs.filter((t) => has.has(t.id)).map((t) => t.name);
    lines.push(`Etiquetas: ${names.length > 0 ? names.join(', ') : '(nenhuma)'}`);
  }
  const fieldDefs = await pickedFields(tx, c.companyId, call.crm.fields);
  if (fieldDefs.length > 0) {
    const values = c.customFields as Record<string, unknown>;
    lines.push('Campos:');
    for (const f of fieldDefs) {
      const v = values[f.key];
      lines.push(`- ${f.label}: ${v === undefined || v === null ? '(vazio)' : showValue(v)}`);
    }
  }
  if (call.offered.includes('criar_negocio') || call.offered.includes('mover_negocio')) {
    const open = await openDeals(tx, c.id);
    lines.push('Negócios abertos:');
    if (open.length === 0) lines.push('- (nenhum)');
    for (const d of open) lines.push(`- ${d.title} (etapa ${d.stage})`);
  }
  const run = await activeRun(tx, ref.conversationId);
  const actions = run?.id === ref.runId ? ((run.state as RunState).aiActions ?? []) : [];
  if (actions.length > 0) {
    lines.push('Ações já feitas nesta conversa:');
    for (const a of actions) lines.push(`- ${a}`);
  }
  return { content: lines.join('\n'), ok: true };
}

interface WriteCtx {
  tx: Tx;
  call: AiCall;
  contact: Contact;
  runId: string;
  turn: number;
  /** The run's flow (bot agent) name, signed on AI notes (criterion 2). */
  flowName: string;
  conversationId: string;
  waNumberId: string;
  actor: { id: null; name: string };
}

/** `salvar_campo` (criteria 15, 38): a picked field or "nome", never cleared. */
async function saveField(w: WriteCtx, args: Record<string, string>): Promise<CrmOutcome> {
  const { tx, contact: c, call } = w;
  const campo = foldName(args.campo ?? '');
  const defs = await pickedFields(tx, c.companyId, call.crm.fields);
  const nameOk = call.crm.fields.includes(NAME_FIELD);
  const labels = [...(nameOk ? ['Nome'] : []), ...defs.map((d) => d.label)];
  const unavailable = () =>
    err(
      `erro: campo não disponível. Campos: ${labels.length > 0 ? labels.join(', ') : '(nenhum)'}`,
    );
  const valor = (args.valor ?? '').trim();
  if (campo === NAME_FIELD) {
    if (!nameOk) return unavailable();
    if (!valor || valor.length > NAME_MAX || CONTROL_CHARS.test(valor)) {
      return err('erro: valor inválido para Nome');
    }
    if (valor !== c.name) {
      await tx
        .update(contacts)
        .set({ name: valor, updatedAt: new Date() })
        .where(eq(contacts.id, c.id));
      await audit(tx, w.actor, {
        agencyId: c.agencyId,
        companyId: c.companyId,
        action: 'contact.update',
        targetType: 'contact',
        targetId: c.id,
        detail: { changes: [{ field: 'Nome', from: cutAudit(c.name), to: cutAudit(valor) }] },
      });
    }
    return done(w, `Campo Nome: ${valor}`, true);
  }
  const def = defs.find((d) => foldName(d.label) === campo || foldName(d.key) === campo);
  if (!def) return unavailable();
  const parsed = parseFieldValue(
    { type: def.type, options: Array.isArray(def.options) ? (def.options as string[]) : [] },
    valor,
  );
  if (!parsed.ok || parsed.value === null) return err(`erro: valor inválido para ${def.label}`);
  const fields = { ...(c.customFields as Record<string, unknown>) };
  if (fields[def.key] !== parsed.value) {
    const from = fields[def.key] ?? null;
    fields[def.key] = parsed.value;
    await tx
      .update(contacts)
      .set({ customFields: fields, updatedAt: new Date() })
      .where(eq(contacts.id, c.id));
    await audit(tx, w.actor, {
      agencyId: c.agencyId,
      companyId: c.companyId,
      action: 'contact.update',
      targetType: 'contact',
      targetId: c.id,
      detail: { changes: [{ field: def.label, from: cutAudit(from), to: cutAudit(parsed.value) }] },
    });
  }
  return done(w, `Campo ${def.label}: ${showValue(parsed.value)}`, true);
}

/**
 * `adicionar_etiqueta` / `remover_etiqueta` (criterion 16): picked tags only. With the agent's
 * `newTags` (34-ai-extra-tools S4, criterion 14) an add may attach any company tag of the same
 * folded name or create one, at most 3 per run.
 */
async function setTag(w: WriteCtx, args: Record<string, string>, on: boolean): Promise<CrmOutcome> {
  const { tx, contact: c, call } = w;
  const defs = await pickedTags(tx, c.companyId, call.crm.tags);
  let t: { id: string; name: string } | undefined = defs.find(
    (d) => foldName(d.name) === foldName(args.etiqueta ?? ''),
  );
  let created = false;
  if (!t && on && call.crm.newTags) {
    const made = await findOrCreateTag(w, args.etiqueta ?? '');
    if ('error' in made) return err(made.error);
    t = made.tag;
    created = made.created;
  }
  if (!t) {
    const names = defs.map((d) => d.name);
    return err(
      `erro: etiqueta não disponível. Etiquetas: ${names.length > 0 ? names.join(', ') : '(nenhuma)'}`,
    );
  }
  const rows = on
    ? await tx
        .insert(contactTags)
        .values({ contactId: c.id, tagId: t.id, agencyId: c.agencyId, companyId: c.companyId })
        .onConflictDoNothing()
        .returning({ tagId: contactTags.tagId })
    : await tx
        .delete(contactTags)
        .where(and(eq(contactTags.contactId, c.id), eq(contactTags.tagId, t.id)))
        .returning({ tagId: contactTags.tagId });
  if (rows.length > 0) {
    await audit(tx, w.actor, {
      agencyId: c.agencyId,
      companyId: c.companyId,
      action: on ? 'contact.tag_add' : 'contact.tag_remove',
      targetType: 'contact',
      targetId: c.id,
      detail: { tag: t.name },
    });
  }
  const text = created
    ? `Etiqueta criada e adicionada: ${t.name}`
    : `${on ? 'Etiqueta adicionada' : 'Etiqueta removida'}: ${t.name}`;
  return done(w, text, true, created ? { newTag: true } : {});
}

/**
 * A company tag with the folded name, or a new one (S4, criterion 14) under the same company lock
 * and `TAG_LIMIT` as `createTag`; a name an attendant takes meanwhile is re-read, never thrown.
 */
async function findOrCreateTag(
  w: WriteCtx,
  raw: string,
): Promise<{ tag: { id: string; name: string }; created: boolean } | { error: string }> {
  const { tx, contact: c } = w;
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length < 1 || name.length > TAG_NAME_MAX || CONTROL_CHARS.test(name)) {
    return { error: 'erro: nome de etiqueta inválido (até 40 caracteres)' };
  }
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`tags:${c.companyId}`}))`);
  const all = await tx
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(eq(tags.companyId, c.companyId));
  const same = all.find((d) => foldName(d.name) === foldName(name));
  if (same) return { tag: same, created: false };
  const [run] = await tx.select().from(botRuns).where(eq(botRuns.id, w.runId));
  if (((run?.state as RunState | undefined)?.aiNewTags ?? 0) >= AI_NEW_TAGS_PER_RUN) {
    return { error: 'erro: limite de etiquetas novas desta conversa atingido' };
  }
  if (all.length >= TAG_LIMIT) return { error: 'erro: a empresa já tem o máximo de etiquetas' };
  const [made] = await tx
    .insert(tags)
    .values({ agencyId: c.agencyId, companyId: c.companyId, name, color: 'gray' })
    .onConflictDoNothing()
    .returning({ id: tags.id, name: tags.name });
  if (!made) {
    const [again] = await tx
      .select({ id: tags.id, name: tags.name })
      .from(tags)
      .where(and(eq(tags.companyId, c.companyId), sql`lower(${tags.name}) = lower(${name})`));
    if (!again) return { error: 'erro: não foi possível criar a etiqueta' };
    return { tag: again, created: false };
  }
  await audit(tx, w.actor, {
    agencyId: c.agencyId,
    companyId: c.companyId,
    action: 'tag.create',
    targetType: 'tag',
    targetId: made.id,
    detail: { name, color: 'gray' },
  });
  return { tag: made, created: true };
}

/**
 * `nota_interna` (34-ai-extra-tools criteria 2-3b): an internal note signed with the AI agent and
 * the flow, one per turn and 3 per run; it touches no `conversations` column (AD-015).
 */
async function writeNote(w: WriteCtx, args: Record<string, string>): Promise<CrmOutcome> {
  const { tx, contact: c } = w;
  const text = (args.texto ?? '').trim();
  if (!text || text.length > AI_NOTE_MAX || CONTROL_CHARS.test(text)) {
    return err(`erro: texto inválido (até ${AI_NOTE_MAX} caracteres)`);
  }
  const mine = await tx
    .select({ turn: sql<string | null>`${messages.payload}->>'turn'` })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, w.conversationId),
        eq(messages.direction, 'internal'),
        eq(messages.kind, 'note'),
        sql`${messages.payload}->>'botRunId' = ${w.runId}`,
        sql`${messages.payload}->>'aiNote' = 'true'`,
      ),
    );
  // a retried job runs the same turn again: its note is already there (break C1)
  if (mine.some((m) => m.turn === String(w.turn))) {
    return { content: 'feito: nota já registrada neste turno', ok: true };
  }
  if (mine.length >= AI_NOTES_PER_RUN) return err('erro: limite de notas desta conversa atingido');
  await tx.insert(messages).values({
    agencyId: c.agencyId,
    companyId: c.companyId,
    conversationId: w.conversationId,
    waNumberId: w.waNumberId,
    direction: 'internal',
    authorType: 'bot',
    kind: 'note',
    text,
    payload: {
      botRunId: w.runId,
      turn: w.turn,
      aiNote: true,
      aiAgentName: w.call.aiAgentName,
      flowName: w.flowName,
    },
  });
  const out = await done(w, 'Nota interna registrada', false);
  return { ...out, noteAdded: true };
}

/** `criar_negocio` (criterion 17): first stage, no owner, 3 per run, no duplicate open title. */
async function createDeal(w: WriteCtx, args: Record<string, string>): Promise<CrmOutcome> {
  const { tx, contact: c } = w;
  const title = (args.titulo ?? '').trim();
  if (!title || title.length > DEAL_TITLE_MAX || CONTROL_CHARS.test(title)) {
    return err('erro: título inválido');
  }
  let valueCents: number | null = null;
  if (args.valor?.trim()) {
    valueCents = parseReais(args.valor);
    if (valueCents === null) return err('erro: valor inválido');
  }
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(deals)
    .where(eq(deals.createdByRunId, w.runId));
  if (Number(n) >= DEALS_PER_RUN) return err('erro: limite de negócios desta conversa atingido');
  const open = await openDeals(tx, c.id);
  const same = open.find((d) => foldName(d.title) === foldName(title));
  if (same) return err(`erro: já existe o negócio aberto ${same.title}`);
  const p = await ensurePipeline(tx, c.companyId);
  const [stage] = await tx
    .select()
    .from(stages)
    .where(eq(stages.pipelineId, p.id))
    .orderBy(asc(stages.position), asc(stages.id))
    .limit(1);
  if (!stage) return err('erro: o funil não tem etapas');
  const [d] = await tx
    .insert(deals)
    .values({
      agencyId: c.agencyId,
      companyId: c.companyId,
      pipelineId: p.id,
      stageId: stage.id,
      contactId: c.id,
      conversationId: w.conversationId,
      title,
      valueCents,
      ownerUserId: null,
      createdBy: null,
      createdByRunId: w.runId,
    })
    .returning({ id: deals.id });
  if (!d) throw new Error('deal insert returned nothing');
  await audit(tx, w.actor, {
    agencyId: c.agencyId,
    companyId: c.companyId,
    action: 'deal.create',
    targetType: 'deal',
    targetId: d.id,
    detail: { title, stage: stage.name, valueCents },
  });
  return done(w, `Negócio criado: ${title} (etapa ${stage.name})`, true);
}

/** `mover_negocio` (criterion 18): an open deal to another stage; never won or lost. */
async function moveDeal(w: WriteCtx, args: Record<string, string>): Promise<CrmOutcome> {
  const { tx, contact: c } = w;
  const open = await openDeals(tx, c.id);
  if (open.length === 0) return err('erro: o cliente não tem negócio aberto');
  const wanted = foldName(args.negocio ?? '');
  const deal = wanted
    ? open.find((d) => foldName(d.title) === wanted)
    : open.length === 1
      ? open[0]
      : undefined;
  if (!deal) {
    return err(`erro: diga qual negócio. Abertos: ${open.map((d) => d.title).join(', ')}`);
  }
  const all = await tx
    .select()
    .from(stages)
    .where(eq(stages.pipelineId, deal.pipelineId))
    .orderBy(asc(stages.position), asc(stages.id));
  const to = all.find((s) => foldName(s.name) === foldName(args.etapa ?? ''));
  if (!to) return err(`erro: etapa não existe. Etapas: ${all.map((s) => s.name).join(', ')}`);
  if (to.id !== deal.stageId) {
    await tx
      .update(deals)
      .set({ stageId: to.id, updatedAt: new Date() })
      .where(eq(deals.id, deal.id));
    await audit(tx, w.actor, {
      agencyId: c.agencyId,
      companyId: c.companyId,
      action: 'deal.move',
      targetType: 'deal',
      targetId: deal.id,
      detail: { from: deal.stage, to: to.name },
    });
  }
  return done(w, `Negócio ${deal.title} movido para ${to.name}`, false);
}

/** Records the action in the run (criterion 17a) and answers it. */
async function done(
  w: WriteCtx,
  text: string,
  contactChanged: boolean,
  options: { newTag?: boolean } = {},
): Promise<CrmOutcome> {
  const [run] = await w.tx.select().from(botRuns).where(eq(botRuns.id, w.runId));
  if (run) {
    const state = run.state as RunState;
    const aiActions = [...(state.aiActions ?? []), text].slice(-ACTIONS_KEPT);
    const next: RunState = { ...state, aiActions };
    if (options.newTag) next.aiNewTags = (state.aiNewTags ?? 0) + 1;
    await w.tx.update(botRuns).set({ state: next }).where(eq(botRuns.id, w.runId));
  }
  return { content: `feito: ${text}`, ok: true, contactChanged };
}

/**
 * Runs one CRM tool of a worker AI turn. A write whose run re-check fails writes nothing and
 * answers `stop` (criterion 14); an `erro:` result writes nothing either.
 */
export async function runCrmTool(
  appDb: Db,
  ref: AiTurnRef,
  call: AiCall,
  tool: CrmTool,
  args: Record<string, string>,
): Promise<CrmOutcome> {
  return withTenant(appDb, ctxOf(ref), async (tx) => {
    if (tool === 'ler_contato') return readContact(tx, ref, call);
    if (!WRITE_TOOLS.includes(tool)) return err('erro: ferramenta indisponível');
    const c = await lockConversation(tx, ref.conversationId);
    if (!c || c.ownerType !== 'bot' || c.botOff) return STOP;
    const run = await activeRun(tx, c.id);
    if (!run || run.id !== ref.runId || run.turn !== ref.turn) return STOP;
    const [contact] = await tx
      .select()
      .from(contacts)
      .where(eq(contacts.id, c.contactId ?? NIL_UUID))
      .for('update');
    if (!contact || contact.botDisabled || !isOneToOne(contact)) return STOP;
    // a switch turned off after the turn was prepared (34-ai-extra-tools criterion 10)
    if (AUTOFILL_TOOLS.includes(tool)) {
      const [co] = await tx
        .select({ on: companies.aiAutofill })
        .from(companies)
        .where(eq(companies.id, contact.companyId));
      if (contact.aiAutofillOff || co?.on === false) return err(AUTOFILL_OFF);
    }
    const w: WriteCtx = {
      tx,
      call,
      contact,
      runId: run.id,
      turn: run.turn,
      flowName: run.agentName,
      conversationId: c.id,
      waNumberId: c.waNumberId,
      actor: { id: null, name: `Bot ${call.aiAgentName}` },
    };
    switch (tool) {
      case 'salvar_campo':
        return saveField(w, args);
      case 'adicionar_etiqueta':
        return setTag(w, args, true);
      case 'remover_etiqueta':
        return setTag(w, args, false);
      case 'criar_negocio':
        return createDeal(w, args);
      case 'mover_negocio':
        return moveDeal(w, args);
      case 'nota_interna':
        return writeNote(w, args);
      default: {
        const never: never = tool;
        throw new Error(`unknown CRM tool ${String(never)}`);
      }
    }
  });
}

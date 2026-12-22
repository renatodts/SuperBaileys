import {
  ACTIONS_KEPT,
  AI_NOTE_MAX,
  AI_NOTES_PER_RUN,
  AUTOFILL_TOOLS,
  type CrmTool,
  clip,
  DEAL_TITLE_MAX,
  foldName,
  parseMoney,
  type RunState,
  shownText,
  storedText,
  type ToolOutcome,
  WRITE_TOOLS,
} from '@superbaileys/bot-engine';
import { and, asc, eq, inArray, sql, TransactionRollbackError } from 'drizzle-orm';
import { audit } from './accounts.js';
import { NAME_FIELD } from './ai-tools.js';
import { activeRun, isOneToOne, lockConversation } from './bot.js';
import type { AiCall, AiTurnRef } from './bot-ai.js';
import { dealActionText, insertBotDeal } from './bot-deal.js';
import type { Db, Tx } from './client.js';
import { AUDIT_VALUE_MAX, CONTROL_CHARS, NAME_MAX } from './contacts.js';
import { lockStage, topPosition } from './deals.js';
import { fieldHint, optionsOf, parseFieldValue, sameValue } from './field-values.js';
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
import { SUGGESTION_REASON_MAX, SUGGESTIONS_PER_RUN, suggestTag } from './tag-suggestions.js';
import { withTenant } from './tenant.js';

// The CRM and sales tools of an AI turn (18-ai-tools S2, criteria 13-18, 38, 41). They act only
// on the conversation's contact, only on the fields and tags the agent picked, never clear a value
// and never close a deal. Every write re-checks the run under the conversation's lock (criterion
// 14) and records what it did in the run (criterion 17a) in the same transaction.

/**
 * A CRM tool's result; `contactChanged` asks the worker for a realtime `contact` event and
 * `noteAdded` for the conversation's `message` event (34-ai-extra-tools criterion 4).
 */
export type CrmOutcome = ToolOutcome & { contactChanged?: boolean; noteAdded?: boolean };

/** Answer of an auto-fill tool on a contact or company that switched it off (criterion 10). */
export const AUTOFILL_OFF = 'erro: preenchimento automático desligado para este contato';

const STOP: CrmOutcome = { content: 'erro: a conversa mudou', ok: false, stop: true };

/** What a CRM write reads of the turn's call; kept in a pending turn (56-bot-reevaluate). */
export type CrmCall = Pick<AiCall, 'contactId' | 'crm' | 'offered' | 'aiAgentName' | 'flowName'>;

/** A CRM write deferred until the turn's messages are sent (56-bot-reevaluate criterion 11). */
export interface DeferredCrm {
  tool: CrmTool;
  args: Record<string, string>;
}
const err = (content: string): CrmOutcome => ({ content, ok: false });

const cutAudit = (raw: unknown) => {
  const v = Array.isArray(raw) ? shownText(raw) : raw;
  return typeof v === 'string' ? clip(v, AUDIT_VALUE_MAX + 1) : v;
};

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

/**
 * Labels of the picked fields ("Nome" for the name) and names of the picked tags, for the prompt,
 * with what each field accepts and the choices the contact already has (61-crm-tools criteria 18, 20).
 */
export async function pickedNames(
  tx: Tx,
  companyId: string,
  crm: { fields: readonly string[]; tags: readonly string[] },
  values: Record<string, unknown> = {},
) {
  const defs = await pickedFields(tx, companyId, crm.fields);
  const fields = defs.map((f) => f.label);
  const formats = defs.flatMap((f) => {
    const hint = fieldHint({ type: f.type, options: optionsOf(f) });
    if (!hint) return [];
    const now = f.type === 'multiselect' ? storedText(values[f.key]) : '';
    return [`${f.label}: ${hint}${now ? ` (hoje: ${now})` : ''}`];
  });
  if (crm.fields.includes(NAME_FIELD) && !fields.some((l) => l.toLowerCase() === 'nome')) {
    fields.unshift('Nome');
  }
  const tagNames = (await pickedTags(tx, companyId, crm.tags)).map((t) => t.name);
  return { fields, formats, tags: tagNames };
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
      lines.push(`- ${f.label}: ${v === undefined || v === null ? '(vazio)' : storedText(v)}`);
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
  call: CrmCall;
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
  const shape = { type: def.type, options: optionsOf(def) };
  const fields = { ...(c.customFields as Record<string, unknown>) };
  const parsed = parseFieldValue(shape, valor, fields[def.key]);
  if (!parsed.ok || parsed.value === null) {
    const hint = fieldHint(shape);
    return err(`erro: valor inválido para ${def.label}${hint ? `. Use ${hint}` : ''}`);
  }
  if (!sameValue(fields[def.key], parsed.value)) {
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
  return done(w, `Campo ${def.label}: ${storedText(parsed.value)}`, true);
}

/** `adicionar_etiqueta` / `remover_etiqueta` (criterion 16): picked tags only, none created. */
async function setTag(w: WriteCtx, args: Record<string, string>, on: boolean): Promise<CrmOutcome> {
  const { tx, contact: c, call } = w;
  const defs = await pickedTags(tx, c.companyId, call.crm.tags);
  const t = defs.find((d) => foldName(d.name) === foldName(args.etiqueta ?? ''));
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
  return done(w, `${on ? 'Etiqueta adicionada' : 'Etiqueta removida'}: ${t.name}`, true);
}

/**
 * `nota_interna` (34-ai-extra-tools criteria 2-3b): an internal note signed with the AI agent and
 * the flow, one per turn and 3 per run; it touches no `conversations` column (AD-015).
 */
async function writeNote(w: WriteCtx, args: Record<string, string>): Promise<CrmOutcome> {
  const { tx } = w;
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
        // a suggested tag's note has its own limit (64-tag-suggestions criterion 4)
        sql`${messages.payload}->>'tagSuggestion' is null`,
      ),
    );
  // a retried job runs the same turn again: its note is already there (break C1)
  if (mine.some((m) => m.turn === String(w.turn))) {
    return { content: 'feito: nota já registrada neste turno', ok: true };
  }
  if (mine.length >= AI_NOTES_PER_RUN) return err('erro: limite de notas desta conversa atingido');
  await insertNote(w, text);
  const out = await done(w, 'Nota interna registrada', false);
  return { ...out, noteAdded: true };
}

/** An internal note signed with the AI agent and the flow; no `conversations` column changes. */
async function insertNote(w: WriteCtx, text: string, extra: Record<string, unknown> = {}) {
  await w.tx.insert(messages).values({
    agencyId: w.contact.agencyId,
    companyId: w.contact.companyId,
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
      ...extra,
    },
  });
}

/** `sugerir_etiqueta` (64-tag-suggestions S1): a note and a suggestion; an admin decides. */
async function suggest(w: WriteCtx, args: Record<string, string>): Promise<CrmOutcome> {
  const reason = (args.motivo ?? '').trim().replace(/\s+/g, ' ');
  if (reason.length > SUGGESTION_REASON_MAX || CONTROL_CHARS.test(reason)) {
    return err(`erro: motivo inválido (até ${SUGGESTION_REASON_MAX} caracteres)`);
  }
  let tooMany = false;
  const r = await suggestTag(w.tx, w.contact, args.etiqueta ?? '', async () => {
    const mine = await w.tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, w.conversationId),
          eq(messages.direction, 'internal'),
          sql`${messages.payload}->>'botRunId' = ${w.runId}`,
          sql`${messages.payload}->>'tagSuggestion' = 'true'`,
        ),
      );
    tooMany = mine.length >= SUGGESTIONS_PER_RUN;
    return !tooMany;
  });
  switch (r.kind) {
    case 'invalid':
      return err(
        'erro: nome inválido. Use uma categoria curta que sirva para vários clientes, sem dados pessoais',
      );
    case 'dismissed':
      return err('erro: a equipe já descartou esta etiqueta; não sugira de novo');
    case 'full':
      return err(
        tooMany
          ? 'erro: limite de sugestões desta conversa atingido'
          : 'erro: há sugestões demais esperando a equipe',
      );
    case 'exists':
      return w.call.offered.includes('adicionar_etiqueta') && w.call.crm.tags.includes(r.tag.id)
        ? err(`erro: a etiqueta ${r.tag.name} já existe; use adicionar_etiqueta`)
        : err('erro: já existe uma etiqueta igual ou parecida');
    case 'already':
      return { content: 'feito: etiqueta já sugerida para este cliente', ok: true };
  }
  await insertNote(w, `Etiqueta sugerida: ${r.name}${reason ? `\nMotivo: ${reason}` : ''}`, {
    tagSuggestion: true,
  });
  const out = await done(w, `Etiqueta sugerida à equipe: ${r.name}`, true);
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
    valueCents = parseMoney(args.valor);
    if (valueCents === null) return err('erro: valor inválido');
  }
  const r = await insertBotDeal(tx, {
    contact: c,
    conversationId: w.conversationId,
    runId: w.runId,
    actor: w.actor,
    title,
    valueCents,
    stage: null,
  });
  if (!r.ok) {
    if (r.why === 'limit') return err('erro: limite de negócios desta conversa atingido');
    if (r.why === 'duplicate') return err(`erro: já existe o negócio aberto ${r.title}`);
    return err('erro: o funil não tem etapas');
  }
  return done(w, dealActionText(title, r.stage), true);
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
    await lockStage(tx, to.id);
    await tx
      .update(deals)
      // 48-screen-layout criterion 27: a move by the AI lands on top of the new stage
      .set({
        stageId: to.id,
        position: await topPosition(tx, to.id, deal.id),
        updatedAt: new Date(),
      })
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
async function done(w: WriteCtx, text: string, contactChanged: boolean): Promise<CrmOutcome> {
  const [run] = await w.tx.select().from(botRuns).where(eq(botRuns.id, w.runId));
  if (run) {
    const state = run.state as RunState;
    const aiActions = [...(state.aiActions ?? []), text].slice(-ACTIONS_KEPT);
    await w.tx
      .update(botRuns)
      .set({ state: { ...state, aiActions } })
      .where(eq(botRuns.id, w.runId));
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
    return writeIn(tx, ref, call, tool, args, 'turn');
  });
}

/**
 * A CRM write of a turn that will be planned (56-bot-reevaluate criterion 11): the turn's earlier
 * deferred writes and this one run in one savepoint that is rolled back, so the model gets the
 * answer (and the errors and caps) it would get, and nothing is written. Read tools run as usual.
 */
export async function dryRunCrmTool(
  appDb: Db,
  ref: AiTurnRef,
  call: AiCall,
  tool: CrmTool,
  args: Record<string, string>,
  earlier: readonly DeferredCrm[],
): Promise<CrmOutcome> {
  if (tool === 'ler_contato' || !WRITE_TOOLS.includes(tool)) {
    return runCrmTool(appDb, ref, call, tool, args);
  }
  return withTenant(appDb, ctxOf(ref), async (tx) => {
    let out: CrmOutcome = STOP;
    try {
      await tx.transaction(async (sp) => {
        for (const e of earlier) await writeIn(sp, ref, call, e.tool, e.args, 'turn');
        out = await writeIn(sp, ref, call, tool, args, 'turn');
        sp.rollback();
      });
    } catch (e) {
      // a failed statement rolled the savepoint back: answer it as an error (review 5)
      if (!(e instanceof TransactionRollbackError)) return err('erro: não foi possível concluir');
    }
    return out;
  });
}

/**
 * Applies one deferred CRM write when its turn's last message is queued (criterion 11), inside
 * the caller's locked transaction, in a savepoint undone when the write fails. The run is no
 * longer on the turn the call was made in, so only the run itself is checked.
 */
export async function commitCrmCall(
  tx: Tx,
  ref: AiTurnRef,
  call: CrmCall,
  d: DeferredCrm,
): Promise<CrmOutcome> {
  let out: CrmOutcome = STOP;
  try {
    await tx.transaction(async (sp) => {
      out = await writeIn(sp, ref, call, d.tool, d.args, 'commit');
      if (!out.ok) sp.rollback();
    });
  } catch (e) {
    // a failed statement rolled the savepoint back; the send step goes on (review 5)
    if (!(e instanceof TransactionRollbackError)) return err('erro: não foi possível concluir');
  }
  return out;
}

async function writeIn(
  tx: Tx,
  ref: AiTurnRef,
  call: CrmCall,
  tool: CrmTool,
  args: Record<string, string>,
  mode: 'turn' | 'commit',
): Promise<CrmOutcome> {
  {
    const c = await lockConversation(tx, ref.conversationId);
    if (!c || c.ownerType !== 'bot' || c.botOff) return STOP;
    const run = await activeRun(tx, c.id);
    if (!run || run.id !== ref.runId || (mode === 'turn' && run.turn !== ref.turn)) return STOP;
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
      flowName: call.flowName,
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
      case 'sugerir_etiqueta':
        return suggest(w, args);
      default:
        return err('erro: ferramenta indisponível');
    }
  }
}

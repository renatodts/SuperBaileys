import {
  ACTIONS_KEPT,
  AI_NOTE_MAX,
  AI_NOTES_PER_RUN,
  AUTOFILL_TOOLS,
  type CrmTool,
  clip,
  currentArgs,
  currentToolId,
  DEAL_TITLE_MAX,
  DEAL_TOOLS,
  type DealData,
  ERR_ARGS,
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
import {
  CLOSE_ON_PICK,
  companyToday,
  dataOfArgs,
  datumName,
  filledText,
  picksOf,
  type ReadDealData,
  readDealData,
} from './bot-deal-data.js';
import type { Db, Tx } from './client.js';
import { customerName } from './contact-names.js';
import { AUDIT_VALUE_MAX, CONTROL_CHARS, cut, NAME_MAX, tryDealFieldsLock } from './contacts.js';
import { getCurrency } from './currency.js';
import { hideSaleLinks } from './deal-sales.js';
import { dealFieldRows, moveDetail, topPosition } from './deals.js';
import { fieldHint, optionsOf, parseFieldValue, sameValue } from './field-values.js';
import { NIL_UUID } from './groups.js';
import { listCompanyAssignees } from './inbox.js';
import { companyFunnels, type Funnel, lockStage } from './pipelines.js';
import {
  botRuns,
  companies,
  contacts,
  contactTags,
  customFields,
  deals,
  messages,
  pipelines,
  stages,
  tags,
  users,
} from './schema.js';
import {
  joinedTag,
  lockSuggestions,
  SUGGESTION_REASON_MAX,
  SUGGESTIONS_PER_RUN,
  suggestTag,
} from './tag-suggestions.js';
import { withTenant } from './tenant.js';

// The CRM and sales tools of an AI turn (18-ai-tools S2, criteria 13-18, 38, 41). They act only
// on the conversation's contact, only on the fields and tags the agent picked, never clear a value
// and never close a deal. Every write re-checks the run under the conversation's lock (criterion
// 14) and records what it did in the run (criterion 17a) in the same transaction.

/**
 * A CRM tool's result; `contactChanged` asks the worker for a realtime `contact` event and
 * `noteAdded` for the conversation's `message` event (34-ai-extra-tools criterion 4).
 */
export type CrmOutcome = ToolOutcome & {
  contactChanged?: boolean;
  noteAdded?: boolean;
  /** The funnel a deal write went to, kept with a deferred one (63-sales-pipelines 18a). */
  pipelineId?: string;
  /** The deal created or moved, and the stage a move found it in; kept with a deferred write. */
  deal?: SeenDeal;
  /** What a committed write left out of a deal, by name (87-bot-deal-fields criterion 13). */
  leftOut?: string[];
};

interface SeenDeal {
  id: string;
  stageId?: string;
  /** The person the AI named, whatever their name is by the commit. */
  ownerId?: string;
  /** The data the write replaces, as they were in the dry run (87-bot-deal-fields criterion 13). */
  was?: DealValues;
}

/** A deal's date and fields as text, by `$closeOn` or the field's key; '' = empty. */
type DealValues = Record<string, string>;
/** What the AI read of each deal in this turn: only that may be replaced (criterion 11). */
export type DealsRead = Record<string, DealValues>;

/** Answer of an auto-fill tool on a contact or company that switched it off (criterion 10). */
export const AUTOFILL_OFF = 'erro: preenchimento automático desligado para este contato';

const STOP: CrmOutcome = { content: 'erro: a conversa mudou', ok: false, stop: true };

/** What a CRM write reads of the turn's call; kept in a pending turn (56-bot-reevaluate). */
export type CrmCall = Pick<
  AiCall,
  'contactId' | 'crm' | 'offered' | 'aiAgentName' | 'flowName' | 'dealsRead'
>;

/** A CRM write deferred until the turn's messages are sent (56-bot-reevaluate criterion 11). */
export interface DeferredCrm {
  tool: CrmTool;
  args: Record<string, string>;
  /** The funnel the dry run found, so a rename before the commit does not lose the write. */
  pipelineId?: string;
  /**
   * The deal the dry run created or found: the commit writes on that one, whatever its name is by
   * then, and only while it is still where the AI saw it (63-sales-pipelines criterion 18b).
   */
  deal?: SeenDeal;
}
/** A stored write by the names of now (95-english-terms criterion 4). */
export const currentWrite = (d: DeferredCrm): DeferredCrm => ({
  ...d,
  tool: currentToolId(d.tool) as CrmTool,
  args: currentArgs(d.args),
});
/** The deal a tool wrote, for the boards open (87-bot-deal-fields criterion 15). */
export const dealTouched = (tool: string, r: CrmOutcome): string | undefined =>
  r.ok && DEAL_TOOLS.includes(tool as CrmTool) ? r.deal?.id : undefined;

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
 * Labels of the picked fields (with the one of the name) and names of the picked tags, for the prompt,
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
  const currency = await getCurrency(tx);
  const formats = defs.flatMap((f) => {
    const hint = fieldHint({ type: f.type, options: optionsOf(f) }, currency);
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

/** The contact's open deals, oldest first; `nth` tells apart those with one title in one stage. */
async function openDeals(tx: Tx, contactId: string) {
  const rows = await tx
    .select({
      id: deals.id,
      title: deals.title,
      pipelineId: deals.pipelineId,
      pipeline: pipelines.name,
      stageId: deals.stageId,
      stage: stages.name,
      owner: users.name,
      closeOn: deals.expectedCloseOn,
      values: deals.customFields,
    })
    .from(deals)
    .innerJoin(stages, eq(stages.id, deals.stageId))
    .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
    .leftJoin(users, eq(users.id, deals.ownerUserId))
    .where(and(eq(deals.contactId, contactId), eq(deals.status, 'open')))
    .orderBy(asc(deals.createdAt), asc(deals.id));
  const alike = (a: (typeof rows)[number]) =>
    rows.filter((b) => b.stageId === a.stageId && foldName(b.title) === foldName(a.title));
  return rows.map((d) => {
    const same = alike(d);
    return { ...d, nth: same.length > 1 ? same.indexOf(d) + 1 : null };
  });
}

type OpenDeal = Awaited<ReturnType<typeof openDeals>>[number];

/** An open deal as the AI reads it and may name it back (63-sales-pipelines criterion 18). */
const dealLabel = (d: OpenDeal, several: boolean) =>
  `${d.title} (${several ? `funil ${d.pipeline}, ` : ''}etapa ${d.stage}${d.nth ? `, ${d.nth}º` : ''})`;

/** A stored datum of a deal, to compare and to show. */
const storedOf = (d: { closeOn: string | null; values: unknown }, key: string) =>
  key === CLOSE_ON_PICK
    ? (d.closeOn ?? '')
    : storedText((d.values as Record<string, unknown>)[key] ?? '');

/** The picked data of an open deal, one per line (87-bot-deal-fields criterion 12). */
async function dealLines(tx: Tx, call: AiCall, companyId: string, open: OpenDeal[]) {
  const want = picksOf(call.crm.dealFields ?? []);
  const keys = new Set(want.fields.map((f) => f.key));
  const defs = keys.size > 0 ? await dealFieldRows(tx, companyId) : [];
  const shown = [
    ...(want.closeOn ? [{ key: CLOSE_ON_PICK, label: 'Previsão' }] : []),
    ...defs.filter((f) => keys.has(f.key)),
  ];
  const lines = open.map((d) => {
    const read: DealValues = {};
    for (const f of shown) read[f.key] = storedOf(d, f.key);
    noteRead(call, d.id, read);
    return [
      ...(want.owner ? [`  Responsável: ${d.owner ?? '(ninguém)'}`] : []),
      ...shown.map((f) => `  ${f.label}: ${read[f.key] || '(vazio)'}`),
    ];
  });
  // a purchase link pasted in a field never reaches the model
  return hideSaleLinks(tx, companyId, lines);
}

const noteRead = (call: CrmCall, dealId: string, read: DealValues) => {
  if (call.dealsRead) call.dealsRead[dealId] = { ...call.dealsRead[dealId], ...read };
};

/** `read_contact` (criteria 13, 38, 41): only picked fields, tags and deal data, never a value in reais of a deal. */
async function readContact(tx: Tx, ref: AiTurnRef, call: AiCall): Promise<CrmOutcome> {
  if (!call.contactId) return err('erro: contato não encontrado');
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, call.contactId));
  if (!c) return err('erro: contato não encontrado');
  const lines = [`Nome: ${customerName(c) ?? '(sem nome)'}`];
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
  if (call.offered.includes('create_deal') || call.offered.includes('move_deal')) {
    const open = await openDeals(tx, c.id);
    lines.push('Negócios abertos:');
    if (open.length === 0) lines.push('- (nenhum)');
    const several = open.length > 0 && (await companyFunnels(tx, c.companyId)).length > 1;
    const data = await dealLines(tx, call, c.companyId, open);
    for (const [i, d] of open.entries()) {
      lines.push(`- ${dealLabel(d, several)}`, ...(data[i] ?? []));
    }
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
  mode: 'turn' | 'commit';
  /** The funnel a deferred write was dry run with. */
  pipelineId: string | undefined;
  /** The deal a deferred write was dry run with. */
  deal: SeenDeal | undefined;
}

/** `save_field` (criteria 15, 38): a picked field or the name, never cleared. */
async function saveField(w: WriteCtx, args: Record<string, string>): Promise<CrmOutcome> {
  const { tx, contact: c, call } = w;
  const wanted = foldName(args.field ?? '');
  const defs = await pickedFields(tx, c.companyId, call.crm.fields);
  const nameOk = call.crm.fields.includes(NAME_FIELD);
  const labels = [...(nameOk ? ['Nome'] : []), ...defs.map((d) => d.label)];
  const unavailable = () =>
    err(
      `erro: campo não disponível. Campos: ${labels.length > 0 ? labels.join(', ') : '(nenhum)'}`,
    );
  const value = (args.value ?? '').trim();
  if (wanted === NAME_FIELD) {
    if (!nameOk) return unavailable();
    if (!value || value.length > NAME_MAX || CONTROL_CHARS.test(value)) {
      return err('erro: valor inválido para Nome');
    }
    // the customer said it: from now on it is a name to use with them (68 criterion 9)
    if (value === c.name && c.savedName) {
      await tx.update(contacts).set({ savedName: null }).where(eq(contacts.id, c.id));
    }
    if (value !== c.name) {
      await tx
        .update(contacts)
        .set({ name: value, updatedAt: new Date() })
        .where(eq(contacts.id, c.id));
      await audit(tx, w.actor, {
        agencyId: c.agencyId,
        companyId: c.companyId,
        action: 'contact.update',
        targetType: 'contact',
        targetId: c.id,
        detail: { changes: [{ field: 'Nome', from: cutAudit(c.name), to: cutAudit(value) }] },
      });
    }
    return done(w, `Campo Nome: ${value}`, true);
  }
  const def = defs.find((d) => foldName(d.label) === wanted || foldName(d.key) === wanted);
  if (!def) return unavailable();
  const shape = { type: def.type, options: optionsOf(def) };
  const currency = await getCurrency(tx);
  const fields = { ...(c.customFields as Record<string, unknown>) };
  const parsed = parseFieldValue(shape, value, currency, fields[def.key]);
  if (!parsed.ok || parsed.value === null) {
    const hint = fieldHint(shape, currency);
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

/** `add_tag` / `remove_tag` (criterion 16): picked tags only, none created. */
async function setTag(w: WriteCtx, args: Record<string, string>, on: boolean): Promise<CrmOutcome> {
  const { tx, contact: c, call } = w;
  const defs = await pickedTags(tx, c.companyId, call.crm.tags);
  const t =
    defs.find((d) => foldName(d.name) === foldName(args.tag ?? '')) ??
    (defs.length < call.crm.tags.length
      ? await joinedTag(tx, c.companyId, call.aiAgentName, args.tag ?? '')
      : undefined);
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
 * `internal_note` (34-ai-extra-tools criteria 2-3b): an internal note signed with the AI agent and
 * the flow, one per turn and 3 per run; it touches no `conversations` column (AD-015).
 */
async function writeNote(w: WriteCtx, args: Record<string, string>): Promise<CrmOutcome> {
  const { tx } = w;
  const text = (args.text ?? '').trim();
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

/** `suggest_tag` (64-tag-suggestions S1): a note and a suggestion; an admin decides. */
async function suggest(w: WriteCtx, args: Record<string, string>): Promise<CrmOutcome> {
  const reason = (args.reason ?? '').trim().replace(/\s+/g, ' ');
  if (reason.length > SUGGESTION_REASON_MAX || CONTROL_CHARS.test(reason)) {
    return err(`erro: motivo inválido (até ${SUGGESTION_REASON_MAX} caracteres)`);
  }
  let tooMany = false;
  const r = await suggestTag(w.tx, w.contact, args.tag ?? '', async () => {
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
      return w.call.offered.includes('add_tag') && w.call.crm.tags.includes(r.tag.id)
        ? err(`erro: a etiqueta ${r.tag.name} já existe; use add_tag`)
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

/**
 * The funnel a deal tool names (63-sales-pipelines criteria 18, 18a); `none` = no funnel named, or
 * a company with a single one. The model can correct a wrong name only while its turn runs.
 */
function namedFunnel(
  w: WriteCtx,
  funnels: Funnel[],
  name: string | undefined,
): { kind: 'found'; funnel: Funnel } | { kind: 'none' | 'gone' } {
  if (funnels.length < 2 && !w.pipelineId) return { kind: 'none' };
  if (w.pipelineId) {
    const funnel = funnels.find((f) => f.id === w.pipelineId);
    return funnel ? { kind: 'found', funnel } : { kind: 'gone' };
  }
  if (!name?.trim()) return { kind: 'none' };
  const funnel = funnels.find((f) => foldName(f.name) === foldName(name));
  return funnel ? { kind: 'found', funnel } : { kind: 'gone' };
}
const noFunnel = (funnels: Funnel[]) =>
  err(`erro: funil não existe. Funis: ${funnels.map((f) => f.name).join(', ')}`);

const picksIn = (w: WriteCtx) => w.call.crm.dealFields ?? [];

/** The call's owner, date and fields, or the error of one the agent did not pick (criterion 10). */
function dataAsked(w: WriteCtx, args: Record<string, string>): DealData | CrmOutcome {
  // with nothing picked the arguments do not exist, as any other the model makes up
  if (picksIn(w).length === 0) return {};
  const { data, refused } = dataOfArgs(picksIn(w), args);
  if (refused.length > 0) {
    return err(`erro: dado não disponível: ${refused.join(', ')}. Nada foi salvo; repita sem ele`);
  }
  // the person the dry run found, by id: a rename meanwhile changes nothing
  if (data.owner && w.deal?.ownerId) data.owner = { id: w.deal.ownerId };
  return data;
}

/** What each refused datum accepts, for the model to correct or leave out (criterion 10). */
async function misfit(w: WriteCtx, missed: readonly string[]): Promise<CrmOutcome> {
  const { tx, contact: c } = w;
  const defs = await dealFieldRows(tx, c.companyId);
  const currency = await getCurrency(tx);
  const why: string[] = [];
  for (const note of missed) {
    if (note === 'owner') {
      const people = await listCompanyAssignees(tx, c.companyId);
      why.push(`responsável não encontrado. Pessoas: ${people.map((p) => p.name).join(', ')}`);
    } else if (note === 'closeOn') {
      const today = await companyToday(tx, c.companyId);
      why.push(`previsão inválida. Use uma data AAAA-MM-DD, de ${today} em diante`);
    } else {
      const def = defs.find((d) => d.label === datumName(note));
      const hint = def ? fieldHint({ type: def.type, options: optionsOf(def) }, currency) : '';
      why.push(
        def
          ? `valor inválido para ${def.label}${hint ? `. Use ${hint}` : ''}`
          : `campo não existe mais: ${datumName(note)}`,
      );
    }
  }
  return err(`erro: ${why.join('; ')}. Nada foi salvo; corrija ou repita sem esse dado`);
}

/** The result of a deal write, with what the next writes of the turn and the commit need. */
const leftOutOf = (read: ReadDealData) =>
  read.missed.length > 0 ? { leftOut: read.missed.map(datumName) } : {};

const valuesOf = (read: ReadDealData): DealValues => ({
  ...(read.closeOn ? { [CLOSE_ON_PICK]: read.closeOn } : {}),
  ...Object.fromEntries(read.fields.map((f) => [f.key, storedText(f.value)])),
});

/** `create_deal` (criterion 17): first stage, 3 per run, no duplicate open title. */
async function createDeal(w: WriteCtx, args: Record<string, string>): Promise<CrmOutcome> {
  const { tx, contact: c } = w;
  const title = (args.title ?? '').trim();
  if (!title || title.length > DEAL_TITLE_MAX || CONTROL_CHARS.test(title)) {
    return err('erro: título inválido');
  }
  let valueCents: number | null = null;
  if (args.value?.trim()) {
    valueCents = parseMoney(args.value, await getCurrency(tx));
    if (valueCents === null) return err('erro: valor inválido');
  }
  const asked = dataAsked(w, args);
  if ('content' in asked) return asked;
  const data = await readDealData(tx, c.companyId, asked);
  if (data.missed.length > 0 && w.mode === 'turn') return misfit(w, data.missed);
  const funnels = await companyFunnels(tx, c.companyId);
  const named = namedFunnel(w, funnels, args.pipeline);
  // a deferred write lands in the default funnel when its own is gone: the customer was told
  if (named.kind === 'gone' && w.mode === 'turn') return noFunnel(funnels);
  const r = await insertBotDeal(tx, {
    // one id from the dry run on, so a later write of the turn can move this deal
    id: w.deal?.id,
    contact: c,
    conversationId: w.conversationId,
    runId: w.runId,
    actor: w.actor,
    title,
    valueCents,
    stage: null,
    pipelineId: named.kind === 'found' ? named.funnel.id : undefined,
    data,
  });
  if (!r.ok) {
    if (r.why === 'limit') return err('erro: limite de negócios desta conversa atingido');
    if (r.why === 'duplicate') return err(`erro: já existe o negócio aberto ${r.title}`);
    return err('erro: o funil não tem etapas');
  }
  noteRead(w.call, r.dealId, valuesOf(data));
  const out = await done(w, dealActionText(title, r.stage, r.pipeline, data), true);
  return {
    ...out,
    ...leftOutOf(data),
    pipelineId: r.pipelineId,
    deal: { id: r.dealId, ...(data.owner ? { ownerId: data.owner.id } : {}) },
  };
}

/**
 * Writes the data of an open deal, its row locked (87-bot-deal-fields criteria 11, 13), or answers why
 * nothing was written. An owner is only given to a deal that has none, and a filled date or field
 * changes only when the AI read what is there.
 */
async function fillDeal(
  w: WriteCtx,
  deal: OpenDeal,
  now: typeof deals.$inferSelect,
  asked: DealData,
  changed: () => CrmOutcome,
): Promise<{ refused: CrmOutcome } | { read: ReadDealData; was: DealValues }> {
  const { tx, contact: c } = w;
  const values = { ...(now.customFields as Record<string, unknown>) };
  const read = await readDealData(tx, c.companyId, asked, values);
  if (read.missed.length > 0 && w.mode === 'turn') {
    return { refused: await misfit(w, read.missed) };
  }
  const { owner, closeOn, fields } = read;
  if (owner && now.ownerUserId && now.ownerUserId !== owner.id) {
    if (w.deal) return { refused: changed() };
    return {
      refused: err(
        `erro: o negócio já tem responsável${deal.owner ? `, ${deal.owner}` : ''}. Nada foi salvo; repita sem o responsável`,
      ),
    };
  }
  const present = { closeOn: now.expectedCloseOn, values };
  const next = valuesOf(read);
  const labels = new Map([
    [CLOSE_ON_PICK, 'Previsão'],
    ...fields.map((f) => [f.key, f.label] as const),
  ]);
  const was: DealValues = {};
  const unread: string[] = [];
  for (const [key, value] of Object.entries(next)) {
    const here = storedOf(present, key);
    was[key] = here;
    if (w.deal) {
      // written over what the dry run saw, or not at all
      if (here !== (w.deal.was?.[key] ?? '')) return { refused: changed() };
    } else if (here && here !== value && w.call.dealsRead?.[deal.id]?.[key] !== here) {
      unread.push(key);
    }
  }
  if (unread.length > 0) {
    noteRead(w.call, deal.id, Object.fromEntries(unread.map((k) => [k, was[k] ?? ''])));
    const list = unread.map((k) => `${labels.get(k)}: ${was[k]}`).join('; ');
    return {
      refused: err(
        `erro: já preenchido: ${await hideSaleLinks(tx, c.companyId, list)}. Nada foi salvo; se o cliente mudou de ideia, repita (numa lista, inclua o que continua valendo)`,
      ),
    };
  }
  const set: Partial<typeof deals.$inferInsert> = {};
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  if (owner && !now.ownerUserId) {
    set.ownerUserId = owner.id;
    changes.owner = { from: null, to: owner.name };
  }
  if (closeOn && closeOn !== now.expectedCloseOn) {
    set.expectedCloseOn = closeOn;
    changes.expectedCloseOn = { from: now.expectedCloseOn, to: closeOn };
  }
  const details: Record<string, unknown>[] = Object.keys(changes).length > 0 ? [{ changes }] : [];
  for (const f of fields) {
    const before = values[f.key] ?? null;
    if (sameValue(before, f.value)) continue;
    values[f.key] = f.value;
    set.customFields = values;
    details.push({ field: f.label, type: f.type, from: cut(before), to: cut(f.value) });
  }
  if (details.length > 0) {
    await tx
      .update(deals)
      .set({ ...set, updatedAt: new Date() })
      .where(eq(deals.id, deal.id));
  }
  for (const detail of details) {
    await audit(tx, w.actor, {
      agencyId: c.agencyId,
      companyId: c.companyId,
      action: 'deal.update',
      targetType: 'deal',
      targetId: deal.id,
      detail,
    });
  }
  noteRead(w.call, deal.id, next);
  return { read, was };
}

/**
 * `move_deal` (criterion 18): an open deal to another stage, never won or lost, and the data the
 * agent may fill, with or without a stage (87-bot-deal-fields criterion 11).
 */
async function moveDeal(w: WriteCtx, args: Record<string, string>): Promise<CrmOutcome> {
  const { tx, contact: c } = w;
  const asked = dataAsked(w, args);
  if ('content' in asked) return asked;
  const fills = Object.keys(asked).length > 0;
  const stays = fills && !args.stage?.trim() && !args.pipeline?.trim();
  if (!fills && !args.stage?.trim()) return err(ERR_ARGS);
  // before any stage or deal, as every save of a deal's fields
  if (asked.fields) await tryDealFieldsLock(tx, c.companyId);
  const open = await openDeals(tx, c.id);
  const seen = w.deal;
  if (open.length === 0 && !seen) return err('erro: o cliente não tem negócio aberto');
  const wanted = foldName(args.deal ?? '');
  const funnels = await companyFunnels(tx, c.companyId);
  const several = funnels.length > 1;
  // a person moved or closed it after the AI saw it: never undo that (63 criterion 18b)
  const changed = (place: OpenDeal | undefined) =>
    err(
      `erro: a equipe acabou de mudar este negócio${place ? `: ${dealLabel(place, several)}` : ', ele não está mais aberto'}`,
    );
  const named = (d: OpenDeal) =>
    !wanted || foldName(d.title) === wanted || foldName(dealLabel(d, several)) === wanted;
  const found = open.filter(seen ? (d) => d.id === seen.id : named);
  // data alone do not care where the deal is by now
  if (seen && (!found[0] || (!stays && found[0].stageId !== seen.stageId)))
    return changed(found[0]);
  // several answer to the name: the AI must say which, by the label it is given (63 criterion 18)
  if (found.length > 1) {
    return err(
      `erro: diga qual negócio, com o texto exato. Abertos: ${found.map((d) => dealLabel(d, several)).join('; ')}`,
    );
  }
  const [deal] = found;
  if (!deal) {
    return err(`erro: diga qual negócio. Abertos: ${open.map((d) => d.title).join(', ')}`);
  }
  // data alone are written where the deal is by now, not in the funnel of the dry run
  const into = stays ? { kind: 'none' as const } : namedFunnel(w, funnels, args.pipeline);
  if (into.kind === 'gone') return noFunnel(funnels);
  const funnel =
    into.kind === 'found' ? into.funnel : funnels.find((f) => f.id === deal.pipelineId);
  const stageErr = () =>
    err(
      `erro: etapa não existe${several && funnel ? ` no funil ${funnel.name}` : ''}. Etapas: ${(funnel?.stages ?? []).map((s) => s.name).join(', ')}`,
    );
  const to = funnel?.stages.find((s) =>
    stays ? s.id === deal.stageId : foldName(s.name) === foldName(args.stage ?? ''),
  );
  if (!funnel || !to) return stageErr();
  const moves = to.id !== deal.stageId;
  if (moves && !(await lockStage(tx, to.id))) {
    return err('erro: a etapa foi excluída, confira as etapas');
  }
  let filled: { read: ReadDealData; was: DealValues } | null = null;
  if (moves || fills) {
    // the same may have happened while this waited for the stage
    const [now] = await tx.select().from(deals).where(eq(deals.id, deal.id)).for('update');
    if (now?.status !== 'open' || (moves && now.stageId !== deal.stageId)) {
      return changed((await openDeals(tx, c.id)).find((d) => d.id === deal.id));
    }
    // the data first: when one is refused the deal does not move either
    const r = fills ? await fillDeal(w, deal, now, asked, () => changed(deal)) : null;
    if (r && 'refused' in r) return r.refused;
    filled = r;
  }
  if (moves) {
    await tx
      .update(deals)
      // 48-screen-layout criterion 27: a move by the AI lands on top of the new stage
      .set({
        stageId: to.id,
        pipelineId: funnel.id,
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
      detail: moveDetail(
        { name: deal.stage, pipelineId: deal.pipelineId, pipelineName: deal.pipeline },
        { name: to.name, pipelineId: funnel.id, pipelineName: funnel.name },
      ),
    });
  }
  const where = funnel.id === deal.pipelineId ? to.name : `${to.name}, no funil ${funnel.name}`;
  const what = stays ? 'atualizado' : `movido para ${where}`;
  const data = filled ? filledText(filled.read) : '';
  const out = await done(w, `Negócio ${deal.title} ${what}${data}`, false);
  return {
    ...out,
    ...(filled ? leftOutOf(filled.read) : {}),
    pipelineId: funnel.id,
    deal: {
      id: deal.id,
      stageId: deal.stageId,
      ...(filled?.read.owner ? { ownerId: filled.read.owner.id } : {}),
      ...(filled ? { was: filled.was } : {}),
    },
  };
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
 * answers `stop` (criterion 14); a result that starts as an error writes nothing either.
 */
export async function runCrmTool(
  appDb: Db,
  ref: AiTurnRef,
  call: AiCall,
  tool: CrmTool,
  args: Record<string, string>,
): Promise<CrmOutcome> {
  return withTenant(appDb, ctxOf(ref), async (tx) => {
    if (tool === 'read_contact') return readContact(tx, ref, call);
    if (!WRITE_TOOLS.includes(tool)) return err('erro: ferramenta indisponível');
    return writeIn(tx, ref, call, tool, args, 'turn');
  });
}

/**
 * Several writes in one transaction with a suggested tag among them: the suggestions lock comes
 * before the first write, because putting a tag on a contact holds the tag's row and a join waits
 * for that row with the suggestions lock in hand (64-tag-suggestions, AD-083). The contact is
 * locked before it, as everywhere.
 */
export async function lockForWrites(
  tx: Tx,
  ref: Pick<AiTurnRef, 'companyId' | 'conversationId'>,
  crm: readonly { tool: CrmTool }[],
): Promise<void> {
  if (crm.length < 2 || !crm.some((d) => d.tool === 'suggest_tag')) return;
  const c = await lockConversation(tx, ref.conversationId);
  if (!c?.contactId) return;
  await activeRun(tx, c.id);
  await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(eq(contacts.id, c.contactId))
    .for('update');
  await lockSuggestions(tx, ref.companyId);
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
  if (tool === 'read_contact' || !WRITE_TOOLS.includes(tool)) {
    return runCrmTool(appDb, ref, call, tool, args);
  }
  return withTenant(appDb, ctxOf(ref), async (tx) => {
    let out: CrmOutcome = STOP;
    await lockForWrites(tx, ref, [...earlier, { tool }]);
    try {
      await tx.transaction(async (sp) => {
        for (const e of earlier) await writeIn(sp, ref, call, e.tool, e.args, 'turn', e);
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
      out = await writeIn(sp, ref, call, d.tool, d.args, 'commit', d);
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
  dry?: Pick<DeferredCrm, 'pipelineId' | 'deal'>,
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
      mode,
      pipelineId: dry?.pipelineId,
      deal: dry?.deal,
    };
    switch (tool) {
      case 'save_field':
        return saveField(w, args);
      case 'add_tag':
        return setTag(w, args, true);
      case 'remove_tag':
        return setTag(w, args, false);
      case 'create_deal':
        return createDeal(w, args);
      case 'move_deal':
        return moveDeal(w, args);
      case 'internal_note':
        return writeNote(w, args);
      case 'suggest_tag':
        return suggest(w, args);
      default:
        return err('erro: ferramenta indisponível');
    }
  }
}

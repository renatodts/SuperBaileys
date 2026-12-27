import { AiError, type Connection, presetOf } from '@superbaileys/ai/rules';
import type { Currency } from '@superbaileys/bot-engine';
import {
  AI_CONTEXT_MAX,
  type AiChoice,
  type AiPromptMessage,
  type AiStep,
  type AiToolSpec,
  aiMessages,
  aiStepOf,
  aiTurn,
  type ContextMessage,
  choosePhotos,
  clip,
  crmMemoryOf,
  type DealStep,
  dealStepOf,
  type Flow,
  linksIn,
  maskSecrets,
  maxTurnsOf,
  PHOTOS_PER_ANSWER,
  type RunContext,
  type RunState,
  routeTools,
  type TurnResult,
  toolLabel,
  URLS_KEPT,
} from '@superbaileys/bot-engine';
import { and, count, desc, eq, inArray, lt, ne, or, sql } from 'drizzle-orm';
import {
  type AiActor,
  type AiConfig,
  assertWithinBudget,
  checkTokensLeft,
  countedCalls,
  MESSAGE_MAX,
  openConnection,
  readsImages,
  TRANSCRIPT_MAX,
  useConnection,
  usedThisMonth,
} from './ai.js';
import { type CrmCall, type DealsRead, type DeferredCrm, pickedNames } from './ai-crm.js';
import { agentMcpPicks, type McpEntry, mcpSetup } from './ai-mcp.js';
import { aiIsOff } from './ai-off.js';
import {
  type AgentCrmIn,
  type AiSettingsRow,
  agentCrmOf,
  agentSkills,
  type LoadedSkill,
  toolSetup,
} from './ai-tools.js';
import { isAutomatic, notAutomatic } from './automatic.js';
import {
  activeRun,
  agentServes,
  applyTurn,
  type BotEndReason,
  type BotEvent,
  type BotOutcome,
  changedOf,
  commitDeferred,
  endRun,
  event,
  flowOfRun,
  type GroupWho,
  goesOn,
  groupAgentServes,
  groupRunContext,
  isOneToOne,
  lockConversation,
  none,
  runContext,
  servingBot,
  simulationOf,
  stateNow,
  type TurnPhoto,
} from './bot.js';
import { AI_CHAIN_MAX, type SimInput, type SimState, simFlow, simSecrets } from './bot-agents.js';
import { type FillCall, fillAgent, fillRequest, prepareFill } from './bot-deal-ai.js';
import { dealPrivacy } from './bot-deal-data.js';
import type { DeferredMcp } from './bot-pending.js';
import { notStruck } from './bot-say.js';
import { lastSummary } from './bot-summary.js';
import type { Db, Tx } from './client.js';
import { getCurrency } from './currency.js';
import { hideSaleLinks } from './deal-sales.js';
import {
  aiCallsSpent,
  groupContextRows,
  messagesLeft,
  participantName,
  participantPhone,
} from './group-bots.js';
import { NIL_UUID } from './groups.js';
import { InboxError, type InboxTenant } from './inbox.js';
import {
  aiAgents,
  aiConnections,
  aiUsage,
  botAgents,
  contacts,
  messages,
  waGroupParticipants,
  waGroups,
  waNumbers,
} from './schema.js';
import { type Earlier, earlierOf } from './service-border.js';
import { withTenant } from './tenant.js';
import { audioNotReady, transcriptText } from './transcription.js';
import type { AuthCipher } from './wa-crypto.js';

// The "AI chat" turn (16-ai-step, AD-036). The worker's `bot-ai` job calls `prepareAiTurn`,
// then the model outside any transaction, then `recordBotUsage` and `applyAiTurn`, which applies
// the answer only if the run is still where the job found it (criteria 14-17, 39).

/** Model calls per run, discarded answers included (criterion 20a, break H2). */
export const AI_CALLS_PER_RUN = 60;
/** The most one turn may use of them (`TURN_LIMITS.modelCalls` of the AI package). */
const AI_CALLS_OF_A_TURN = 6;
/** Past this share of the month's tokens photos stay out of the calls (76-ai-vision criterion 8). */
export const PHOTO_BUDGET_SHARE = 0.9;
/** How long after its arrival a photo still downloading holds the turn (76-ai-vision criterion 6). */
export const PHOTO_WAIT_MS = 30_000;
/** A larger file keeps its marker (76-ai-vision criterion 5). */
export const PHOTO_MAX_BYTES = 16 * 1024 * 1024;
/** `ai_usage` rows older than this are deleted on write (criterion 23). */
export const AI_USAGE_KEEP_DAYS = 90;

/** Texts of AI failure codes for the summary note (criterion 18); the web shows the same. */
export const AI_ERROR_TEXT: Record<string, string> = {
  ai_auth: 'A chave foi recusada pelo provedor.',
  ai_model_not_found: 'Modelo não encontrado nesta conexão.',
  ai_rate_limited: 'O provedor recusou por limite de uso ou de crédito.',
  ai_quota_exhausted: 'A cota gratuita do provedor acabou por hoje.',
  ai_timeout: 'O provedor não respondeu a tempo.',
  ai_unreachable: 'Não foi possível conectar ao provedor.',
  ai_provider_error: 'O provedor recusou o pedido.',
  ai_bad_response: 'O provedor respondeu num formato inesperado.',
  ai_key_unreadable: 'A chave desta conexão não pode ser lida.',
  blocked_url: 'O endereço da conexão aponta para uma rede interna.',
  invalid_url: 'O endereço da conexão é inválido.',
  no_model: 'O agente de IA não tem modelo.',
  empty_answer: 'O modelo não respondeu.',
  ai_off: 'O contato está marcado para não enviar à IA.',
};

export interface AiTurnRef extends InboxTenant {
  conversationId: string;
  runId: string;
  turn: number;
}

export interface AiCall {
  conn: Connection;
  connectionId: string;
  aiAgentId: string;
  aiAgentName: string;
  /** The flow the run is in now (after bridges), signed on AI notes (34-ai-extra-tools review 2). */
  flowName: string;
  stepId: string;
  step: AiStep;
  model: string;
  temperature?: number;
  maxTokens: number;
  messages: AiPromptMessage[];
  tools: AiToolSpec[];
  /** 18-ai-tools: what the turn's executor may run (criteria 4, 7, 24). */
  offered: string[];
  skills: LoadedSkill[];
  timeZone: string;
  currency: Currency;
  /** `dealFields` is absent in a turn kept from before 87-bot-deal-fields. */
  crm: AgentCrmIn;
  /** The deal data the AI has read in this turn, filled as it reads. */
  dealsRead?: DealsRead;
  /** Links the customer sent in the context plus the run's search results (criterion 26a). */
  links: string[];
  contactId: string | null;
  /** The contact's phone and field values a web search must not carry (criterion 39). */
  privacy: { phone: string | null; values: string[] } | null;
  settings: AiSettingsRow;
  /** 35-mcp-servers: the MCP tools offered, by model name (criterion 13). */
  mcp: McpEntry[];
  /** "Simulate an attendant" is on: tool writes wait for the reply (56-bot-reevaluate S3). */
  simulate?: boolean;
  /**
   * 76-ai-vision criterion 8: how many more tokens the workspace may spend this month before its
   * photos stay out of the calls; `messages` name the photos in `image`.
   */
  photoTokensLeft: number;
  /** 114-check-before-answer: absent when the agent's switch is off; its tokens left (criterion 6). */
  checkTokensLeft?: number;
  /** Photos of the store that still fit in a real turn, and the number they leave from (AD-150). */
  photos?: { max: number; numberId: string };
}

/** What "Test" shows of what the AI was asked: its own texts, never the whole prompt (116). */
export interface SimAsked {
  model: string;
  /** Absent in the fill of a "Deal" step, which asks with neither. */
  instructions?: string;
  goal?: string;
  /** Messages of the conversation it read. */
  messages: number;
}

export type Prepared =
  | { kind: 'skip' }
  /** A customer audio is not transcribed yet (27 criterion 19), or a photo not stored (76 criterion 6). */
  | { kind: 'wait' }
  | { kind: 'done'; outcome: BotOutcome }
  | { kind: 'call'; call: AiCall }
  /** 57-flow-deal-step criterion 7: the AI fills a deal's fields and says nothing. */
  | { kind: 'fill'; call: FillCall };

type Conversation = Awaited<ReturnType<typeof lockConversation>> & object;
type Run = Awaited<ReturnType<typeof activeRun>> & object;

const ctxOf = (r: InboxTenant) => ({ workspaceIds: [r.workspaceId] });

/** Locks the conversation and answers the run if it is still on the job's turn. */
export async function loadTurn(tx: Tx, ref: AiTurnRef) {
  const c = await lockConversation(tx, ref.conversationId);
  if (!c || c.ownerType !== 'bot' || c.botOff) return null;
  const run = await activeRun(tx, c.id);
  if (!run || run.id !== ref.runId || run.turn !== ref.turn) return null;
  return { c, run };
}

/** Whether the turn is still the conversation's current one; `applyAiTurn` asks again under lock. */
export const turnIsCurrent = (appDb: Db, ref: AiTurnRef): Promise<boolean> =>
  withTenant(appDb, ctxOf(ref), async (tx) => (await loadTurn(tx, ref)) !== null);

/** Ends the run through the "Attendant" route (criteria 18, 19), the error in the summary. */
async function endThroughAttendant(
  tx: Tx,
  c: Conversation,
  run: Run,
  reason: BotEndReason,
  errorCode?: string,
): Promise<BotOutcome> {
  const state = await stateNow(tx, run);
  const answers = errorCode
    ? [...state.answers, { question: 'Erro da IA', answer: AI_ERROR_TEXT[errorCode] ?? errorCode }]
    : state.answers;
  await endRun(tx, c, run, reason, { state: { ...state, stepId: null, answers } });
  return { ...none(), changed: changedOf(c) };
}

type AiAgentRow = typeof aiAgents.$inferSelect;

/** The agent's connection with its key open, or the code of what stops the call (criterion 18). */
export async function agentConnection(
  tx: Tx,
  cipher: AuthCipher,
  workspaceId: string,
  aiAgent: AiAgentRow,
): Promise<
  | { conn: Connection; photoTokensLeft: number; checkTokensLeft: number; readsImages: boolean }
  | { code: string }
> {
  const [conn] = await tx
    .select()
    .from(aiConnections)
    .where(eq(aiConnections.id, aiAgent.connectionId));
  if (!conn) return { code: 'ai_unreachable' };
  if (!aiAgent.model.trim()) return { code: 'no_model' };
  const opened = openConnection(cipher, conn);
  if (!opened) return { code: 'ai_key_unreadable' };
  const budget = conn.monthlyTokensPerWorkspace;
  const used = budget > 0 ? await usedThisMonth(tx, workspaceId, conn.id) : 0;
  if (used >= budget) return { code: 'ai_budget' };
  return {
    conn: opened,
    photoTokensLeft: Math.ceil(budget * PHOTO_BUDGET_SHARE) - used,
    checkTokensLeft: checkTokensLeft(budget, used),
    readsImages: readsImages(aiAgent, conn),
  };
}

/** The agent's temperature within what the provider takes; nothing when it uses the default. */
export const agentTemperature = (
  aiAgent: AiAgentRow,
  preset: Connection['preset'],
): { temperature?: number } =>
  aiAgent.temperature !== null
    ? { temperature: Math.min(Number(aiAgent.temperature), presetOf(preset).temperatureMax) }
    : {};

/** The tools, skills and prompt extras of one AI turn (18-ai-tools criteria 4, 7, 17a, 24, 29). */
export async function turnTools(
  tx: Tx,
  aiAgent: AiAgentRow,
  workspaceId: string,
  state: RunState,
  options: { group?: boolean; contactAutofillOff?: boolean; values?: unknown } = {},
) {
  const skills = await agentSkills(tx, aiAgent.id);
  const crm = agentCrmOf(aiAgent.crm);
  const setup = await toolSetup(tx, workspaceId, aiAgent, skills, {
    noCrm: options.group === true,
    contactAutofillOff: options.contactAutofillOff === true,
    dealFields: crm.dealFields,
  });
  // a group turn never gets MCP tools either (35-mcp-servers criterion 18)
  const mcp = options.group
    ? { specs: [], entries: [] }
    : await mcpSetup(tx, aiAgent, await agentMcpPicks(tx, aiAgent.id));
  setup.specs.push(...mcp.specs);
  setup.offered.push(...mcp.entries.map((e) => e.modelName));
  return {
    ...setup,
    mcp: mcp.entries,
    crm,
    extras: {
      memory: crmMemoryOf(
        setup.offered,
        await pickedNames(tx, workspaceId, crm, (options.values ?? {}) as Record<string, unknown>),
      ),
      skills: setup.skills.map((sk) => ({ name: sk.name, when: sk.when })),
      actions: state.aiActions ?? [],
      tools: setup.offered.length > 0,
    },
  };
}

/** What `search_web` must not send: the phone and every field value (criterion 39). */
export function privacyOf(contact: typeof contacts.$inferSelect) {
  const values = Object.values((contact.customFields ?? {}) as Record<string, unknown>)
    .flat()
    .filter((v) => typeof v === 'string' || typeof v === 'number')
    .map(String);
  return { phone: contact.phone, values };
}

/** Links in the customer's messages of the context (criteria 26a, 43). */
export const customerLinks = (context: ContextMessage[]) =>
  context
    .filter((m) => m.direction === 'in')
    .flatMap((m) => linksIn(`${m.text ?? ''} ${m.caption ?? ''}`));

/** Who a run's AI turn talks to: the 1:1 contact, or one group participant (25-group-bots). */
type Counterpart =
  | { kind: 'skip' }
  | { kind: 'agent_off' }
  | {
      kind: 'ok';
      agent: typeof botAgents.$inferSelect;
      contact: typeof contacts.$inferSelect | null;
      group?: GroupWho;
      ctx: RunContext;
      privacy: { phone: string | null; values: string[] };
    };

export async function counterpartOf(tx: Tx, c: Conversation, run: Run): Promise<Counterpart> {
  if (c.groupId) {
    const [g] = await tx.select().from(waGroups).where(eq(waGroups.id, c.groupId));
    if (!g || !run.participant) return { kind: 'skip' };
    const [agent] = g.botAgentId
      ? await tx.select().from(botAgents).where(eq(botAgents.id, g.botAgentId))
      : [];
    if (!groupAgentServes(agent ?? null, g) || !agent || run.agentId !== agent.id) {
      return { kind: 'agent_off' };
    }
    const name = await participantName(tx, g, run.participant);
    return {
      kind: 'ok',
      agent,
      contact: null,
      group: { group: g, participant: run.participant, name },
      ctx: groupRunContext(name, await getCurrency(tx)),
      privacy: { phone: await participantPhone(tx, g, run.participant), values: [] },
    };
  }
  const [number] = await tx.select().from(waNumbers).where(eq(waNumbers.id, c.waNumberId));
  const [contact] = await tx
    .select()
    .from(contacts)
    .where(eq(contacts.id, c.contactId ?? NIL_UUID));
  if (!number || !contact || !isOneToOne(contact)) return { kind: 'skip' };
  const agent = (await servingBot(tx, c, number, run))?.agent;
  if (!agent || !agentServes(agent, contact) || run.agentId !== agent.id) {
    return { kind: 'agent_off' };
  }
  return {
    kind: 'ok',
    agent,
    contact,
    ctx: await runContext(tx, contact),
    privacy: privacyOf(contact),
  };
}

/**
 * Reads everything an AI turn needs (criteria 6, 10, 17-21): ends the run without a call when
 * a check or limit fails, follows "No decision" when the step's replies are used up.
 */
export async function prepareAiTurn(
  appDb: Db,
  cipher: AuthCipher,
  ref: AiTurnRef,
): Promise<Prepared> {
  return withTenant(appDb, ctxOf(ref), async (tx): Promise<Prepared> => {
    const loaded = await loadTurn(tx, ref);
    if (!loaded) return { kind: 'skip' };
    const { c, run } = loaded;
    const done = (outcome: BotOutcome): Prepared => ({ kind: 'done', outcome });
    const who = await counterpartOf(tx, c, run);
    if (who.kind === 'skip') return { kind: 'skip' };
    if (who.kind === 'agent_off') {
      await endRun(tx, c, run, 'agent_off');
      return done({ ...none(), changed: changedOf(c) });
    }
    const { agent, contact, group } = who;
    // before anything of theirs is waited for or read (93-privacy criterion 30)
    const person = group ? { waIds: [group.participant] } : { contactId: c.contactId };
    const off = await aiIsOff(tx, c.workspaceId, person);
    const current = await flowOfRun(tx, run, agent);
    const state = run.state as RunState;
    const deal = current && !group ? dealStepOf(current.flow, state) : null;
    if (off && !(current && deal)) {
      return done(await endThroughAttendant(tx, c, run, 'ai_error', 'ai_off'));
    }
    // wait for what the customer said in an audio, at most 30 s from its arrival (criterion 19)
    if (!off && (await audioNotReady(tx, c.workspaceId, c.id))) return { kind: 'wait' };
    const groupPart = group ? { group } : {};
    // a "Deal" step whose fields the AI fills (57-flow-deal-step criterion 7)
    if (current && deal) return prepareFill(tx, cipher, { c, run, who, current }, deal, off);
    const step = current ? aiStepOf(current.flow, state) : null;
    if (!current || !step) {
      await endRun(tx, c, run, 'flow_changed');
      return done({ ...none(), changed: changedOf(c) });
    }
    const [aiAgent] = await tx
      .select()
      .from(aiAgents)
      .where(and(eq(aiAgents.id, step.agentId), eq(aiAgents.workspaceId, c.workspaceId)));
    if (!aiAgent) {
      await endRun(tx, c, run, 'agent_off');
      return done({ ...none(), changed: changedOf(c) });
    }
    const ctx = who.ctx;
    if ((state.ai?.turns ?? 0) >= maxTurnsOf(step)) {
      // "No decision" (criterion 9): no call
      const result = aiTurn(current.flow, state, { kind: 'no_decision' }, ctx, aiAgent.name);
      await event(tx, c, {
        event: 'bot_route',
        agentName: current.name,
        aiAgentName: aiAgent.name,
        route: 'sem_decisao',
      });
      return done(
        await applyTurn(tx, {
          c,
          run,
          agent,
          contact,
          ...groupPart,
          result,
          inputId: null,
          ctx,
          flowName: current.name,
        }),
      );
    }
    if ((state.ai?.chain ?? 0) >= AI_CHAIN_MAX) {
      await endRun(tx, c, run, 'loop');
      return done({ ...none(), changed: changedOf(c) });
    }
    const [{ n } = { n: 0 }] = await tx
      .select({ n: count() })
      .from(aiUsage)
      .where(and(eq(aiUsage.botRunId, run.id), countedCalls()));
    if (Number(n) >= AI_CALLS_PER_RUN) {
      // the customer waits for this answer
      await endRun(tx, c, run, 'limit', { cut: true });
      return done({ ...none(), changed: changedOf(c) });
    }
    // a group's runs share 100 model calls a day (25-group-bots criterion 24)
    if (group && (await aiCallsSpent(tx, c, new Date()))) {
      return done(await endThroughAttendant(tx, c, run, 'ai_budget'));
    }
    const link = await agentConnection(tx, cipher, c.workspaceId, aiAgent);
    if ('code' in link) {
      return done(
        link.code === 'ai_budget'
          ? await endThroughAttendant(tx, c, run, 'ai_budget')
          : await endThroughAttendant(tx, c, run, 'ai_error', link.code),
      );
    }
    const rows = group ? await groupContextRows(tx, c, run) : await contextRows(tx, c.id);
    const earlier = await earlierOf(tx, c.id, run, rows, goesOn(agent, run));
    const photos =
      link.readsImages && link.photoTokensLeft > 0
        ? await photosOf(
            tx,
            c.id,
            // a photo of an earlier service is only its marker (115-service-border criterion 7)
            rows.filter((m) => !earlier.has(m.id)),
            { wait: !group },
          )
        : new Map<string, string>();
    if (!photos) return { kind: 'wait' };
    const context = await contextFrom(tx, c.workspaceId, rows, { photos, earlier });
    const summary = goesOn(agent, run) ? await lastSummary(tx, c, run.startedAt) : null;
    const t = await turnTools(tx, aiAgent, c.workspaceId, state, {
      group: !!group,
      contactAutofillOff: contact?.aiAutofillOff === true,
      values: contact?.customFields,
    });
    return {
      kind: 'call',
      call: {
        conn: link.conn,
        connectionId: aiAgent.connectionId,
        aiAgentId: aiAgent.id,
        aiAgentName: aiAgent.name,
        flowName: current.name,
        stepId: state.stepId as string,
        step,
        model: aiAgent.model,
        ...agentTemperature(aiAgent, link.conn.preset),
        maxTokens: aiAgent.maxTokens,
        messages: aiMessages(
          aiAgent.instructions,
          step,
          await hideSaleLinks(tx, c.workspaceId, state.vars),
          context,
          { ...t.extras, images: photos.size > 0, ...(summary ? { summary } : {}) },
        ),
        tools: [...routeTools(step), ...t.specs],
        offered: t.offered,
        skills: t.skills,
        timeZone: t.timeZone,
        currency: t.currency,
        crm: t.crm,
        links: [...customerLinks(context), ...(state.aiUrls ?? [])],
        contactId: contact?.id ?? null,
        dealsRead: {},
        privacy: {
          ...who.privacy,
          values: [
            ...who.privacy.values,
            ...(contact ? await dealPrivacy(tx, contact.id, t.crm.dealFields) : []),
          ],
        },
        settings: t.settings,
        mcp: t.mcp,
        photos: {
          // one place is the answer's
          max: group ? Math.max(0, (await messagesLeft(tx, c, new Date())) - 1) : PHOTOS_PER_ANSWER,
          numberId: c.waNumberId,
        },
        simulate: (await simulationOf(tx, agent, state)) !== null,
        photoTokensLeft: link.photoTokensLeft,
        ...(aiAgent.checkReplies ? { checkTokensLeft: link.checkTokensLeft } : {}),
      },
    };
  });
}

/** One stored message for the model; a deleted one says only that (62-special-messages criterion 10). */
function asContext(
  m: Pick<
    typeof messages.$inferSelect,
    'authorType' | 'direction' | 'kind' | 'text' | 'payload' | 'deletedAt' | 'status'
  >,
): ContextMessage {
  const direction = m.direction as 'in' | 'out';
  if (m.deletedAt) return { direction, kind: 'text', text: '[mensagem apagada]' };
  const p = m.payload as { caption?: string; location?: ContextMessage['location'] } | null;
  if (m.authorType === 'bot' && m.kind === 'image' && m.status === 'failed') {
    return {
      direction,
      kind: 'text',
      text: `[foto que não chegou ao cliente] ${p?.caption ?? ''}`.trim(),
    };
  }
  return {
    direction,
    kind: m.kind,
    text: m.text,
    caption: p?.caption ?? null,
    transcript: transcriptText(m.kind, m.payload, false),
    ...(p?.location ? { location: p.location } : {}),
  };
}

/**
 * The conversation as the model may see it (criteria 10, 11): only this conversation's
 * customer-visible messages (`in`, `out`; never `internal`), the last 30, oldest first, each marked
 * when it was said before the service `run` is in (115-service-border).
 */
export async function contextOf(
  tx: Tx,
  conversationId: string,
  run: Pick<Run, 'startedAt'>,
  continuous = false,
): Promise<ContextMessage[]> {
  const rows = await contextRows(tx, conversationId);
  if (!rows[0]) return [];
  const earlier = await earlierOf(tx, conversationId, run, rows, continuous);
  return contextFrom(tx, rows[0].workspaceId, rows, { earlier });
}

type ContextRow = Pick<
  typeof messages.$inferSelect,
  | 'id'
  | 'authorType'
  | 'direction'
  | 'kind'
  | 'text'
  | 'payload'
  | 'deletedAt'
  | 'createdAt'
  | 'status'
>;

/** The rows as the model reads them; `photos` are the storage keys of the ones it also sees. */
export async function contextFrom(
  tx: Tx,
  workspaceId: string,
  rows: ContextRow[],
  o: { photos?: ReadonlyMap<string, string>; earlier: ReadonlyMap<string, Earlier> },
): Promise<ContextMessage[]> {
  const context = rows.map((m) => {
    const image = o.photos?.get(m.id);
    const earlier = o.earlier.get(m.id);
    return { ...asContext(m), ...(image ? { image } : {}), ...(earlier ? { earlier } : {}) };
  });
  // a purchase link opens the purchase to whoever has it (70-store-sale-link criterion 27)
  return hideSaleLinks(tx, workspaceId, context);
}

/**
 * Storage keys of the photos this turn sends, by message (76-ai-vision criteria 4 to 6); null
 * while one of them is still downloading and `wait` is on. One that cannot be read is left out
 * and keeps its marker.
 */
async function photosOf(
  tx: Tx,
  conversationId: string,
  rows: ContextRow[],
  o: { wait: boolean },
  now = new Date(),
): Promise<Map<string, string> | null> {
  const keys = new Map<string, string>();
  const isPhoto = (m: ContextRow) => m.direction === 'in' && m.kind === 'image' && !m.deletedAt;
  if (!rows.some(isPhoto)) return keys;
  // whoever writes and is not the bot is a person, on the panel or on the phone; a group's rows
  // hold only the participant and the bot, so the conversation itself is asked
  const [person] = await tx
    .select({ at: messages.createdAt })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        eq(messages.direction, 'out'),
        ne(messages.authorType, 'bot'),
        notAutomatic(),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  const chosen = choosePhotos(
    rows.map((m) => ({
      id: m.id,
      from: m.direction === 'in' ? 'customer' : m.authorType === 'bot' ? 'bot' : 'other',
      photo: isPhoto(m),
      at: m.createdAt,
    })),
    { now, personAt: person?.at ?? null },
  );
  for (const m of rows.filter((r) => chosen.includes(r.id))) {
    const { media } = m.payload as { media?: { status?: string; key?: string; size?: number } };
    if (media?.status === 'pending') {
      if (o.wait && now.getTime() - m.createdAt.getTime() < PHOTO_WAIT_MS) return null;
    } else if (
      media?.status === 'stored' &&
      typeof media.key === 'string' &&
      (media.size ?? 0) <= PHOTO_MAX_BYTES
    ) {
      keys.set(m.id, media.key);
    }
  }
  return keys;
}

async function contextRows(tx: Tx, conversationId: string) {
  const rows = await tx
    .select({
      id: messages.id,
      authorType: messages.authorType,
      createdAt: messages.createdAt,
      botTurnAt: messages.botTurnAt,
      status: messages.status,
      workspaceId: messages.workspaceId,
      direction: messages.direction,
      kind: messages.kind,
      text: messages.text,
      payload: messages.payload,
      deletedAt: messages.deletedAt,
    })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        inArray(messages.direction, ['in', 'out']),
        notStruck(),
      ),
    )
    // customer messages carry WhatsApp's whole second: the time the bot consumed each one keeps
    // the order of messages sent within the same second
    .orderBy(
      desc(messages.createdAt),
      desc(sql`coalesce(${messages.botTurnAt}, ${messages.createdAt})`),
      desc(messages.id),
    )
    .limit(30);
  return beforeTheirWords(rows.reverse());
}

/**
 * A greeting the Business app sent right after the customer wrote answers nothing: it goes before
 * the customer's last messages, so the model still sees them waiting (67-automatic-replies
 * criterion 5).
 */
function beforeTheirWords<T extends { direction: string; payload: unknown }>(rows: T[]): T[] {
  let turn = rows.length;
  while (turn > 0 && (rows[turn - 1]?.direction === 'in' || isAutomatic(rows[turn - 1]?.payload))) {
    turn--;
  }
  const tail = rows.slice(turn);
  return [
    ...rows.slice(0, turn),
    ...tail.filter((m) => isAutomatic(m.payload)),
    ...tail.filter((m) => !isAutomatic(m.payload)),
  ];
}

export interface BotUsage {
  workspaceId: string;
  aiAgentId: string;
  connectionId: string;
  runId: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  outcome: string;
}

/** One `ai_usage` row per call (criterion 23), and the workspace's rows past 90 days go. */
export async function recordBotUsage(
  appDb: Db,
  u: BotUsage,
  now = new Date(),
  source: 'bot' | 'check' = 'bot',
): Promise<void> {
  await withTenant(appDb, ctxOf(u), async (tx) => {
    await tx.insert(aiUsage).values({
      workspaceId: u.workspaceId,
      agentId: u.aiAgentId,
      connectionId: u.connectionId,
      source,
      model: u.model,
      promptTokens: u.promptTokens,
      completionTokens: u.completionTokens,
      durationMs: u.durationMs,
      outcome: u.outcome,
      botRunId: u.runId,
    });
    const cutoff = new Date(now.getTime() - AI_USAGE_KEEP_DAYS * 86_400_000);
    await tx
      .delete(aiUsage)
      .where(and(eq(aiUsage.workspaceId, u.workspaceId), lt(aiUsage.createdAt, cutoff)));
  });
}

export interface AiTurnExtras {
  /** Names of the tools the turn ran, in order (criterion 11). */
  toolsUsed?: string[];
  /** URLs the turn's searches returned (criterion 26a). */
  urls?: string[];
  /** Photos of the store that go before the answer (AD-150). */
  photos?: TurnPhoto[];
}

export type AiResult = ({ choice: AiChoice } | { error: string }) & AiTurnExtras;

/**
 * Applies the model's answer (criteria 7-8, 14-17, 24, 39-40) in one transaction that locks the
 * conversation and re-checks the owner, the run, the turn, the switches, 1:1 and the step;
 * anything changed means the answer is discarded and nothing is sent.
 */
export async function applyAiTurn(
  appDb: Db,
  ref: AiTurnRef,
  call: Pick<AiCall, 'aiAgentName' | 'stepId'> & { mcp?: McpEntry[] },
  result: AiResult,
  deferred?: { crm: DeferredCrm[]; mcp: DeferredMcp[]; call: CrmCall },
): Promise<BotOutcome> {
  return withTenant(appDb, ctxOf(ref), async (tx) => {
    const loaded = await loadTurn(tx, ref);
    if (!loaded) return none();
    const { c, run } = loaded;
    const state = run.state as RunState;
    if (state.stepId !== call.stepId) return none();
    const who = await counterpartOf(tx, c, run);
    if (who.kind === 'skip') return none();
    if (who.kind === 'agent_off') {
      await endRun(tx, c, run, 'agent_off');
      return { ...none(), changed: changedOf(c) };
    }
    const { agent, contact, group } = who;
    const current = await flowOfRun(tx, run, agent);
    if (!current || !aiStepOf(current.flow, state)) {
      await endRun(tx, c, run, 'flow_changed');
      return { ...none(), changed: changedOf(c) };
    }
    const tools = toolsEvent(
      current.name,
      call.aiAgentName,
      result.toolsUsed ?? [],
      call.mcp ?? [],
    );
    if ('error' in result) {
      // nothing is planned: the turn's writes apply now (56-bot-reevaluate criterion 11a)
      if (tools) await event(tx, c, tools);
      const early = none();
      if (deferred) await commitDeferred(tx, c, run, deferred, early);
      const ended = await endThroughAttendant(tx, c, run, 'ai_error', result.error);
      return {
        ...ended,
        contactId: ended.contactId ?? early.contactId,
        ...(early.deals ? { deals: [...early.deals, ...(ended.deals ?? [])] } : {}),
        schedule: { ...ended.schedule, ...early.schedule },
      };
    }
    const ctx = who.ctx;
    const choice = result.choice;
    const withUrls: RunState = result.urls?.length
      ? { ...state, aiUrls: [...(state.aiUrls ?? []), ...result.urls].slice(-URLS_KEPT) }
      : state;
    const turn = aiTurn(current.flow, withUrls, choice, ctx, call.aiAgentName);
    // history of the turn: written with its actions, when its messages leave (56 criterion 1)
    const events: BotEvent[] = tools ? [tools] : [];
    if (choice.kind !== 'reply') {
      events.push({
        event: 'bot_route',
        agentName: current.name,
        aiAgentName: call.aiAgentName,
        route: choice.kind === 'route' ? choice.name : 'atendente',
      });
    }
    return applyTurn(tx, {
      c,
      run,
      agent,
      contact,
      ...(group ? { group } : {}),
      result: turn,
      inputId: null,
      ctx,
      flowName: current.name,
      ...(choice.kind === 'reply' ? { aiAgentName: call.aiAgentName } : {}),
      ...(choice.kind === 'reply' &&
      !group &&
      (await isLastAnswer(tx, agent, run, current.flow, turn))
        ? { last: true }
        : {}),
      origin: 'ai',
      events,
      ...(result.photos?.length ? { photos: result.photos } : {}),
      ...(deferred && (deferred.crm.length > 0 || deferred.mcp.length > 0) ? { deferred } : {}),
    });
  });
}

/**
 * With "Continuous service", whether this answer uses up the chat or the run's model calls: the
 * service closes with it, so that the next message starts another instead of finding a bot that
 * can no longer answer (134-continuous-bot criterion 3). A "No decision" that leads to anything but
 * a person is the flow's to follow.
 */
async function isLastAnswer(
  tx: Tx,
  agent: typeof botAgents.$inferSelect,
  run: Run,
  flow: Flow,
  turn: TurnResult,
): Promise<boolean> {
  if (!goesOn(agent, run)) return false;
  const step = aiStepOf(flow, turn.state);
  if (!step) return false;
  if ((turn.state.ai?.turns ?? 0) >= maxTurnsOf(step)) {
    return !step.noDecision || flow.steps[step.noDecision]?.type === 'handoff';
  }
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(aiUsage)
    .where(and(eq(aiUsage.botRunId, run.id), countedCalls()));
  return Number(n) > AI_CALLS_PER_RUN - AI_CALLS_OF_A_TURN;
}

/** One `bot_tools` history event with the labels of the tools a turn used (criterion 11). */
function toolsEvent(
  flowName: string,
  aiAgentName: string,
  used: string[],
  mcp: McpEntry[],
): BotEvent | null {
  // MCP tools by "MCP <server>: <tool>"; a write call was already listed before its request
  // (35-mcp-servers criteria 16a, 19)
  const byName = new Map(mcp.map((e) => [e.modelName, e]));
  const labels = [
    ...new Set(
      used.flatMap((name) => {
        const e = byName.get(name);
        if (!e) return [toolLabel(name)];
        return e.readOnly ? [e.label] : [];
      }),
    ),
  ];
  if (labels.length === 0) return null;
  return { event: 'bot_tools', agentName: flowName, aiAgentName, tools: labels };
}

// ------------------------------------------------------------------ flow "Test" (criterion 32)

export interface SimTranscriptLine {
  role: 'customer' | 'bot';
  text: string;
}

/**
 * The model request of a simulated AI turn: the draft flow (or the saved flow a bridge moved it
 * to), the saved AI agent of the step, the tester's transcript as the conversation. Budget and
 * connection rules are the agent "Test"'s (AD-034).
 */
export async function prepareSimAi(
  tx: Tx,
  a: AiActor,
  cfg: AiConfig,
  input: SimInput & { state: SimState; transcript: SimTranscriptLine[] },
): Promise<
  | (AiCall & { asked: SimAsked })
  | { exhausted: true; aiAgentName: string }
  /** The AI acted too many times in a row: the run ends as a loop (117-flow-loops criterion 6). */
  | { looped: true; aiAgentName: string }
  /** A "Deal" step: the call that fills it, or why there is none (57 criterion 13). */
  | { fill: FillCall; asked: SimAsked }
  | { noFill: string; aiAgentName: string }
> {
  if (input.transcript.length > TRANSCRIPT_MAX) throw new InboxError(400, 'invalid_messages');
  const flow = await simFlow(tx, input, input.state);
  const context: ContextMessage[] = input.transcript.map((l) => ({
    direction: l.role === 'customer' ? 'in' : 'out',
    kind: 'text',
    text: clip(l.text, MESSAGE_MAX),
  }));
  const deal = dealStepOf(flow, input.state.run);
  if (deal) return simFill(tx, a, cfg, { ...input, step: deal, context });
  const step = aiStepOf(flow, input.state.run);
  if (!step) throw new InboxError(409, 'not_waiting_ai');
  const [aiAgent] = await tx
    .select()
    .from(aiAgents)
    .where(and(eq(aiAgents.id, step.agentId), eq(aiAgents.workspaceId, input.workspaceId)));
  if (!aiAgent) {
    throw new InboxError(422, 'invalid_flow', {
      problems: [{ stepId: input.state.run.stepId, code: 'missing_agent' }],
    });
  }
  // "Maximum AI answers" reached: "No decision", without a call, as the real run does
  if ((input.state.run.ai?.turns ?? 0) >= maxTurnsOf(step)) {
    return { exhausted: true, aiAgentName: aiAgent.name };
  }
  if ((input.state.run.ai?.chain ?? 0) >= AI_CHAIN_MAX) {
    return { looped: true, aiAgentName: aiAgent.name };
  }
  if (!aiAgent.model.trim()) throw new AiError('ai_model_not_found');
  const used = await useConnection(tx, a, cfg, aiAgent.connectionId, [input.workspaceId]);
  await assertWithinBudget(tx, input.workspaceId, aiAgent.connectionId, used.budget);
  const t = await turnTools(tx, aiAgent, input.workspaceId, input.state.run, {
    values: input.state.fields,
  });
  return {
    conn: used.conn,
    connectionId: aiAgent.connectionId,
    aiAgentId: aiAgent.id,
    aiAgentName: aiAgent.name,
    // "Test" simulates the CRM tools, so no note is ever signed here
    flowName: '',
    stepId: input.state.run.stepId as string,
    step,
    model: aiAgent.model,
    ...agentTemperature(aiAgent, used.conn.preset),
    maxTokens: aiAgent.maxTokens,
    messages: aiMessages(aiAgent.instructions, step, input.state.run.vars, context, t.extras),
    tools: [...routeTools(step), ...t.specs],
    offered: t.offered,
    skills: t.skills,
    timeZone: t.timeZone,
    currency: t.currency,
    crm: t.crm,
    links: [...customerLinks(context), ...(input.state.run.aiUrls ?? [])],
    contactId: null,
    privacy: null,
    settings: t.settings,
    mcp: t.mcp,
    // "Test" takes text only
    photoTokensLeft: 0,
    ...(aiAgent.checkReplies
      ? {
          checkTokensLeft: checkTokensLeft(
            used.budget,
            await usedThisMonth(tx, input.workspaceId, aiAgent.connectionId),
          ),
        }
      : {}),
    asked: maskSecrets(
      {
        model: aiAgent.model,
        instructions: aiAgent.instructions,
        goal: step.goal,
        messages: Math.min(context.length, AI_CONTEXT_MAX),
      },
      simSecrets(input.state),
    ),
  };
}

/** The fill of a "Deal" step in "Test"; a refusal is a note, never an error (criterion 13). */
async function simFill(
  tx: Tx,
  a: AiActor,
  cfg: AiConfig,
  o: SimInput & {
    state: SimState;
    step: DealStep;
    context: ContextMessage[];
  },
) {
  const aiAgent = await fillAgent(tx, o.workspaceId, o.step);
  if (!aiAgent) return { noFill: 'missing_agent', aiAgentName: '' };
  const without = (code: string) => ({ noFill: code, aiAgentName: aiAgent.name });
  if (!aiAgent.model.trim()) return without('no_model');
  try {
    const used = await useConnection(tx, a, cfg, aiAgent.connectionId, [o.workspaceId]);
    await assertWithinBudget(tx, o.workspaceId, aiAgent.connectionId, used.budget);
    return {
      fill: await fillRequest(tx, {
        step: o.step,
        stepId: o.state.run.stepId as string,
        aiAgent,
        conn: used.conn,
        vars: o.state.run.vars,
        context: o.context,
        contactId: null,
      }),
      asked: maskSecrets(
        {
          model: aiAgent.model,
          messages: Math.min(o.context.length, AI_CONTEXT_MAX),
        },
        simSecrets(o.state),
      ),
    };
  } catch (err) {
    if (err instanceof AiError) return without(err.code);
    throw err;
  }
}

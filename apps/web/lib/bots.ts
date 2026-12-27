// Bot by flow (11-bot) browser-side types and presentation helpers. Rules stay in the api; these
// only turn the editor's inputs into the flow JSON (door 3) and the api's codes into words.

import type { StepTrace } from '@superbaileys/bot-engine/trace';
import type { Outside } from '@superbaileys/bot-engine/variables';
import type { ReplyCheck, ToolLine } from './ai';
import { cleanDeal, type SimDeal } from './deal-step';
import type { Translate } from './i18n';
import { httpFailure } from './server-text';

export type EntryMode = 'always' | 'off_hours' | 'after_minutes';

export type Step =
  | { type: 'message'; text: string; next?: string }
  | {
      type: 'menu';
      text: string;
      options: { label: string; next: string }[];
      invalid?: string;
    }
  | {
      type: 'question';
      text: string;
      save: { to: 'name' } | { to: 'field'; key: string } | { to: 'var'; name: string };
      next?: string;
    }
  | {
      type: 'condition';
      when: {
        source: 'var' | 'field' | 'name' | 'tag';
        key?: string;
        op: 'equals' | 'contains' | 'filled' | 'has_tag';
        value?: string;
      };
      yes: string;
      no: string;
    }
  | { type: 'tag'; tagId: string; next?: string }
  | { type: 'handoff'; text?: string }
  | { type: 'end'; text?: string; resolve?: boolean }
  | {
      type: 'ai';
      agentId: string;
      goal: string;
      opening?: string;
      routes: AiRoute[];
      maxTurns?: number;
      noDecision?: string;
      /** Where the customer waits when this chat hands over (74-flow-queue-step). */
      departmentId?: string;
    }
  | { type: 'department'; departmentId: string; text?: string }
  | { type: 'bridge'; flowId: string }
  | {
      type: 'http';
      method: HttpMethod;
      url: string;
      credentialId?: string;
      headers?: { name: string; value: string }[];
      body?: string;
      save?: { path: string; name: string }[];
      next?: string;
      error?: string;
    }
  | {
      type: 'deal';
      title: DealFill;
      value?: DealFill;
      /** Absent = the workspace's default funnel (63-sales-pipelines). */
      pipelineId?: string;
      /** Absent = the funnel's first stage. */
      stage?: { from: 'stage'; id: string } | DealFill;
      /** Absent = nobody, no date, no field (87-bot-deal-fields door 1). */
      owner?: { from: 'user'; id: string } | DealFill;
      closeOn?: { from: 'days'; days: number } | DealFill;
      fields?: { key: string; fill: DealFill }[];
      /** Fills the fields left to the AI. */
      agentId?: string;
      next?: string;
    };

/** How a field of "Deal" is filled (57-flow-deal-step door 1). */
export type DealFill = { from: 'text'; text: string } | { from: 'ai'; about?: string };
export type DealStep = Extract<Step, { type: 'deal' }>;

/** "HTTP request" (51-http-integrations criterion 7). */
export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];
export const HTTP_HEADERS_MAX = 10;
export const HTTP_SAVES_MAX = 20;
export type HttpStep = Extract<Step, { type: 'http' }>;

/** The site of an address being typed, for the block's text; '' while there is none. */
export const siteOf = (address: string): string =>
  /^https:\/\/([^/?#\s{}@]+)/i.exec(address.trim())?.[1]?.toLowerCase() ?? '';

/** A route of an "AI chat" step (16-ai-step door 1). */
export interface AiRoute {
  name: string;
  when: string;
  fields?: { name: string; about?: string }[];
  next: string;
}

export const AI_TURNS_DEFAULT = 20;

export type StepType = Step['type'];

export interface Flow {
  version: 1 | 2;
  start: string;
  steps: Record<string, Step>;
}

export interface AgentEntry {
  mode: EntryMode;
  minutes: number | null;
  timezone: string;
  hours: Record<string, string[]>;
}

export interface AgentItem {
  id: string;
  name: string;
  active: boolean;
  entry: AgentEntry;
  numbers: { id: string; label: string }[];
  /** Departments it answers in (75-queue-bot). */
  departments: { id: string; name: string }[];
  updatedAt: string;
}

export interface AgentList {
  workspace: { id: string; name: string };
  items: AgentItem[];
  canManage: boolean;
}

export interface AgentDetail extends AgentItem {
  workspaceId: string;
  flow: Flow;
  maxMessages: number;
  reentryHours: number;
  /** "Continuous service" (134-continuous-bot criterion 1). */
  continuous: { on: boolean; dailyMessages: number };
  /** "Simulate an attendant" (43-bot-typing criterion 15). */
  simulate: { on: boolean; minSeconds: number; maxSeconds: number };
  handoffKeywords: string[];
  /** Canvas positions (49-flow-canvas door 1); null = automatic. */
  layout: { v: 1; nodes: Record<string, { x: number; y: number }> } | null;
  /** Groups this flow answers (54-number-bot criterion 8). */
  groups: { conversationId: string; name: string | null }[];
  /** Variables that are there when the flow starts (96-flow-variables); absent from an old api. */
  outside?: Outside;
  canManage: boolean;
}

export interface Problem {
  stepId?: string;
  code: string;
}

export interface SimState {
  run: {
    stepId: string | null;
    vars: Record<string, string>;
    answers: unknown[];
    retries: number;
    flowId?: string;
    bridges?: number;
    ai?: { turns: number; chain: number };
    secretVars?: string[];
  };
  name: string | null;
  fields: Record<string, string | number | string[]>;
  tagIds: string[];
  messagesSent: number;
  ended: boolean;
}

export interface SimResult {
  replies: string[];
  state: SimState;
  /** `department`: where the conversation would wait (74-flow-queue-step). */
  ended?: { reason: string; department?: string; departmentGone?: true };
  awaitingAi?: boolean;
  /** The run waits on a call (51-http-integrations criterion 20). */
  awaitingHttp?: { method: HttpMethod; site: string };
  bridges?: string[];
  /** Deals the turn would create (57-flow-deal-step criterion 13). */
  deals?: SimDeal[];
  route?: string;
  /** Steps of the edited flow this turn ran (49-flow-canvas door 3); absent from an old api. */
  path?: { id: string; via?: string }[];
  /** What each step did and why (116-flow-test-trace); absent from an old api. */
  trace?: StepTrace[];
}

/** What the AI step of a test cost and was asked, also when it failed. */
export interface SimAi {
  agentName: string;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  tools?: ToolLine[];
  asked?: { model: string; instructions?: string; goal?: string; messages: number };
  /** What the check of the answer did (114-check-before-answer criterion 10). */
  check?: ReplyCheck;
}

/** `POST /bot-agents/simulate-ai` (16-ai-step criterion 32). */
export type SimAiResult =
  | (SimResult & {
      ok: true;
      ai: SimAi;
    })
  | {
      ok: false;
      code: string;
      status?: number;
      message?: string;
      tools?: ToolLine[];
      ai?: SimAi;
    };

/** `POST /bot-agents/simulate-http` (51-http-integrations criterion 20). */
export interface SimHttpCall {
  method: HttpMethod;
  site: string;
  /** False when the answer was simulated. */
  sent: boolean;
  ok: boolean;
  status?: number;
  code?: string;
  message?: string;
  durationMs: number;
  saved: Record<string, string>;
  /** The start of the answer, credential masked. */
  preview: string;
}
export type SimHttpResult = SimResult & { call: SimHttpCall };

/** "GET api.store.com: 200 in 120 ms" */
export function httpCallText(tr: Translate, c: SimHttpCall): string {
  const what = `${c.method} ${c.site}`;
  if (c.ok && !c.sent) return tr('bots.whatSimulatedResponse', { what });
  if (!c.ok) return `${what}: ${httpFailure(tr, c)}`;
  return tr('bots.whatStatusInDurationmsMs', {
    what,
    status: c.status ?? 'ok',
    durationMs: c.durationMs,
  });
}

export const entryLabels = (tr: Translate): Record<EntryMode, string> => ({
  always: tr('bots.always'),
  off_hours: tr('bots.onlyOutsideBusinessHours'),
  after_minutes: tr('bots.afterXMinutesWithoutAHuman'),
});

export const stepLabels = (tr: Translate): Record<StepType, string> => ({
  message: tr('bots.message'),
  menu: tr('bots.menu'),
  question: tr('common.question'),
  condition: tr('bots.condition'),
  tag: tr('common.tag'),
  handoff: tr('bots.transferToAttendant'),
  department: tr('bots.transferToDepartment'),
  end: tr('bots.end'),
  ai: tr('bots.aiChat'),
  bridge: tr('bots.goToAnotherBot'),
  http: tr('bots.httpRequest'),
  deal: tr('bots.deal'),
});

/** Words of the end reasons (criterion 31); the api writes the codes. */
export const endReasons = (tr: Translate): Record<string, string> => ({
  handoff: tr('bots.transferredToAnAttendant'),
  customer_asked: tr('bots.customerAskedForAnAttendant'),
  limit: tr('bots.messageLimit'),
  daily_limit: tr('bots.messageLimitOfTheDay'),
  human: tr('bots.attendantTookOver'),
  flow_changed: tr('bots.flowChanged'),
  agent_off: tr('bots.agentTurnedOff'),
  invalid_answer: tr('bots.invalidAnswers'),
  loop: tr('bots.loopInTheFlow'),
  end: tr('bots.endedTheService'),
  idle: tr('bots.customerDidntAnswer'),
  conversation_off: tr('bots.botTurnedOffInTheConversation'),
  ai_error: tr('bots.theAiDidntAnswer'),
  ai_budget: tr('bots.aiTokenLimit'),
  http_error: tr('bots.theHttpRequestFailed'),
});

/** Why a bot left and the department it left the conversation in (74-flow-queue-step criterion 10). */
export function endText(
  tr: Translate,
  reason: string,
  department: {
    departmentName?: string | undefined;
    departmentGone?: boolean | undefined;
    departmentBotLimit?: boolean | undefined;
  },
): string | null {
  if (department.departmentBotLimit) {
    const said = endText(tr, reason, { ...department, departmentBotLimit: undefined });
    return said && tr('bots.departmentBotLimit', { reason: said });
  }
  if (department.departmentName && reason === 'handoff') {
    return tr('bots.transferredToTheDepartment', { department: department.departmentName });
  }
  const why = endReasons(tr)[reason];
  if (!why) return null;
  if (department.departmentName)
    return tr('bots.reasonDepartment', { reason: why, department: department.departmentName });
  return department.departmentGone ? tr('bots.reasonDepartmentGone', { reason: why }) : why;
}

/** A row of "Bots › Reports" (33-bot-fixes-reports S3); `GET /bot-reports` computes it. */
export interface BotReportRow {
  agentId: string | null;
  name: string;
  deleted: boolean;
  /** Not even its name is left. */
  unnamed?: boolean;
  runs: number;
  finished: number;
  handedOff: number;
  failed: number;
  human: number;
  stopped: number;
  active: number;
  finishedPct: number | null;
  reasons: Record<string, number>;
}

export interface BotReport {
  workspace: { id: string; name: string; timezone: string };
  from: string;
  to: string;
  by: 'start' | 'end';
  totals: BotReportRow;
  agents: BotReportRow[];
}

/** The report's columns, in order, with their Portuguese headers (criterion 18). */
export const reportColumns = (tr: Translate): { key: keyof BotReportRow; label: string }[] => [
  { key: 'runs', label: tr('bots.runs') },
  { key: 'finished', label: tr('bots.completed') },
  { key: 'handedOff', label: tr('bots.transferred') },
  { key: 'failed', label: tr('bots.noAnswerOrError') },
  { key: 'human', label: tr('bots.attendantTookOver2') },
  { key: 'stopped', label: tr('bots.interrupted') },
  { key: 'active', label: tr('bots.inProgress') },
];

/** The end reasons of a row with their words, most first (criterion 20). */
export function reasonLines(
  tr: Translate,
  row: BotReportRow,
): { reason: string; text: string; n: number }[] {
  return Object.entries(row.reasons)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([reason, n]) => ({ reason, text: endReasons(tr)[reason] ?? reason, n }));
}

export const problemTexts = (tr: Translate): Record<string, string> => ({
  invalid_shape: tr('bots.incompleteStep'),
  missing_start: tr('bots.chooseTheStartingStep'),
  missing_step: tr('bots.goesToPointsToAStep'),
  invalid_step_id: tr('bots.invalidStepName'),
  too_many_steps: tr('bots.theFlowCanHaveAtMost'),
  no_steps: tr('bots.addAtLeastOneStep'),
  text_too_long: tr('bots.theTextCanHaveAtMost'),
  empty_text: tr('bots.writeTheTextOfThisStep'),
  invalid_options: tr('bots.theMenuNeeds1To10'),
  invalid_condition: tr('bots.completeTheCondition'),
  invalid_variable: tr('bots.invalidVariableName'),
  invalid_ai_step: tr('bots.enterTheGoalUpTo2000'),
  invalid_route: tr('bots.eachRouteNeedsAUniqueName'),
  missing_agent: tr('bots.chooseOneOfThisWorkspacesAi'),
  missing_flow: tr('bots.chooseAnotherFlowOfThisWorkspace'),
  missing_tag: tr('bots.chooseATagThatExists'),
  missing_field: tr('bots.chooseAFieldThatExists'),
  invalid_http_url: tr('bots.useAnAddressThatStartsWith'),
  invalid_http_body: tr('bots.theBodyMustBeValidJson'),
  invalid_http_header: tr('bots.checkTheHeadersANameIs'),
  invalid_http_save: tr('bots.checkSaveFromTheResponseUse'),
  missing_credential: tr('bots.chooseACredentialThatExists'),
  credential_host: tr('bots.theCredentialBelongsToAnotherSystem'),
  invalid_deal_step: tr('bots.writeTheDealTitleEachText'),
  missing_stage: tr('bots.chooseAPipelineStageThatExists'),
  missing_pipeline: tr('bots.chooseAPipelineThatExists'),
  missing_department: tr('bots.chooseADepartmentThatExists'),
  missing_owner: tr('bots.chooseAPersonOfThisWorkspace'),
  unknown_variable: tr('bots.unknownVariable'),
});

/** Route names as the model sees them (`route_<name>`): lower case, digits and `_`. */
export const ROUTE_NAME = /^[a-z][a-z0-9_]{0,29}$/;

/** "product, amount" -> fields; empty pieces dropped. */
export function parseFields(input: string): { name: string }[] {
  return input
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean)
    .map((name) => ({ name }));
}

export const fieldsText = (r: AiRoute) => (r.fields ?? []).map((f) => f.name).join(', ');

export const weekdays = (tr: Translate): { key: string; label: string }[] => [
  { key: '1', label: tr('bots.monday') },
  { key: '2', label: tr('bots.tuesday') },
  { key: '3', label: tr('bots.wednesday') },
  { key: '4', label: tr('bots.thursday') },
  { key: '5', label: tr('bots.friday') },
  { key: '6', label: tr('bots.saturday') },
  { key: '0', label: tr('bots.sunday') },
];

/** "08:00-12:00, 13:00-18:00" -> ranges; null when a range is malformed. Empty = closed. */
export function parseRanges(input: string): string[] | null {
  const parts = input
    .split(/[,;]/)
    .map((p) => p.replace(/\s+/g, '').replace(/[–—]/g, '-'))
    .filter(Boolean);
  const ok = parts.every((p) => {
    const m = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]|24):([0-5]\d)$/.exec(p);
    if (!m) return false;
    const start = Number(m[1]) * 60 + Number(m[2]);
    const end = Number(m[3]) * 60 + Number(m[4]);
    return end > start && end <= 1440;
  });
  return ok && parts.length <= 4 ? parts : null;
}

export const rangesText = (r: string[] | undefined) => (r ?? []).join(', ');

/** The one opening-hours error (48-screen-layout PO condition 2). */
export const hoursFormatText = (tr: Translate) => tr('bots.useTheFormat080018');

/** At most four ranges a day (the limit of `parseRanges`). */
export const RANGES_MAX = 4;

/** The error of one opening-hours chip, or null when it is a valid range (criterion 8). */
export function rangeError(tr: Translate, label: string): string | null {
  return parseRanges(label)?.length === 1 ? null : hoursFormatText(tr);
}

/** "attendant, human" -> trimmed, deduplicated keywords. */
export function parseKeywords(input: string): string[] {
  const out: string[] = [];
  for (const k of input.split(',')) {
    const v = k.trim().replace(/\s+/g, ' ');
    if (v && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  return out;
}

/** A new step id not used yet: `passo-1`, `passo-2`, ... */
export function newStepId(flow: Flow): string {
  for (let i = 1; ; i++) {
    const id = `passo-${i}`;
    if (!flow.steps[id]) return id;
  }
}

/** The empty step of each type, for "Add block" and a type change. */
export function blankStep(type: StepType, keep?: Step): Step {
  const text = keep && 'text' in keep && typeof keep.text === 'string' ? keep.text : '';
  switch (type) {
    case 'message':
      return { type, text };
    case 'menu':
      return { type, text, options: [{ label: '', next: '' }] };
    case 'question':
      return { type, text, save: { to: 'name' } };
    case 'condition':
      return { type, when: { source: 'var', key: '', op: 'equals', value: '' }, yes: '', no: '' };
    case 'tag':
      return { type, tagId: '' };
    case 'handoff':
      return { type, text };
    case 'department':
      return { type, departmentId: '', text };
    case 'end':
      return { type, text };
    case 'ai':
      return { type, agentId: '', goal: '', routes: [] };
    case 'bridge':
      return { type, flowId: '' };
    case 'http':
      return { type, method: 'GET', url: '' };
    case 'deal':
      return { type, title: { from: 'text', text: '' } };
  }
}

/** Removes a step; links that pointed at it become empty, so the editor shows them to fix. */
export function removeStep(flow: Flow, id: string): Flow {
  const steps: Record<string, Step> = {};
  const clear = (t: string | undefined) => (t === id ? '' : t);
  for (const [k, s] of Object.entries(flow.steps)) {
    if (k === id) continue;
    if (s.type === 'menu') {
      steps[k] = { ...s, options: s.options.map((o) => ({ ...o, next: clear(o.next) ?? '' })) };
    } else if (s.type === 'condition') {
      steps[k] = { ...s, yes: clear(s.yes) ?? '', no: clear(s.no) ?? '' };
    } else if (s.type === 'ai') {
      const { noDecision, ...rest } = s;
      steps[k] = {
        ...rest,
        routes: s.routes.map((r) => ({ ...r, next: clear(r.next) ?? '' })),
        ...(noDecision && noDecision !== id ? { noDecision } : {}),
      };
    } else if (s.type === 'http') {
      const { next, error, ...rest } = s;
      steps[k] = {
        ...rest,
        ...(next && next !== id ? { next } : {}),
        ...(error && error !== id ? { error } : {}),
      };
    } else if ('next' in s && s.next === id) {
      const { next: _drop, ...rest } = s;
      steps[k] = rest as Step;
    } else steps[k] = s;
  }
  const first = Object.keys(steps)[0] ?? '';
  return { ...flow, start: flow.start === id ? first : flow.start, steps };
}

/**
 * The flow as it is sent: empty optional texts and empty `next`s removed so they read as
 * "end of the flow"; required links stay empty and the api names them.
 */
export function cleanFlow(flow: Flow): Flow {
  const steps: Record<string, Step> = {};
  for (const [k, s] of Object.entries(flow.steps)) {
    const c = { ...s } as Record<string, unknown>;
    if ('next' in c && !c.next) delete c.next;
    const optionalText = s.type === 'handoff' || s.type === 'department' || s.type === 'end';
    if (optionalText && !(s.text ?? '').trim()) delete c.text;
    if (s.type === 'menu' && !(s.invalid ?? '').trim()) delete c.invalid;
    if (s.type === 'end' && !s.resolve) delete c.resolve;
    if (s.type === 'ai') {
      if (!(s.opening ?? '').trim()) delete c.opening;
      if (!s.noDecision) delete c.noDecision;
      if (!s.departmentId) delete c.departmentId;
      if (s.maxTurns === undefined || Number.isNaN(s.maxTurns)) delete c.maxTurns;
      c.routes = s.routes.map((r) => {
        const out: AiRoute = { name: r.name.trim(), when: r.when, next: r.next };
        if (r.fields?.length) out.fields = r.fields;
        return out;
      });
    }
    if (s.type === 'http') {
      c.url = s.url.trim();
      if (!s.error) delete c.error;
      if (!s.credentialId) delete c.credentialId;
      if (s.method === 'GET' || !(s.body ?? '').trim()) delete c.body;
      // rows left blank are not part of the request
      const headers = (s.headers ?? [])
        .map((h) => ({ name: h.name.trim(), value: h.value }))
        .filter((h) => h.name || h.value.trim());
      const save = (s.save ?? [])
        .map((v) => ({ path: v.path.trim(), name: v.name.trim() }))
        .filter((v) => v.path || v.name);
      if (headers.length > 0) c.headers = headers;
      else delete c.headers;
      if (save.length > 0) c.save = save;
      else delete c.save;
    }
    if (s.type === 'condition') {
      const w = { ...s.when } as Record<string, unknown>;
      if (!w.key) delete w.key;
      if (!w.value || s.when.op === 'filled' || s.when.op === 'has_tag') delete w.value;
      c.when = w;
    }
    steps[k] = s.type === 'deal' ? cleanDeal(s) : (c as Step);
  }
  return { ...flow, version: 2, steps };
}

/** The steps an output of this one leads to. */
function targetsOf(step: Step): string[] {
  switch (step.type) {
    case 'message':
    case 'question':
    case 'tag':
    case 'deal':
      return step.next ? [step.next] : [];
    case 'menu':
      return step.options.map((o) => o.next);
    case 'condition':
      return [step.yes, step.no];
    case 'http':
      return [step.next, step.error].filter((t): t is string => !!t);
    case 'ai':
      return [...step.routes.map((r) => r.next), ...(step.noDecision ? [step.noDecision] : [])];
    default:
      return [];
  }
}

/** The steps where a run stops for the customer (an AI chat too, once the flow goes round, AD-136). */
const waits = (s: Step): boolean => s.type === 'menu' || s.type === 'question' || s.type === 'ai';

/**
 * Steps of a loop with no step that waits for the customer (117-flow-loops criterion 7): only the
 * engine's limit stops it. A condition or a call may be its way out, so it is a warning.
 */
export function loopsWithoutWait(flow: Flow): string[] {
  const next = (id: string): string[] => {
    const step = flow.steps[id];
    return step && !waits(step) ? targetsOf(step) : [];
  };
  const comesBack = (id: string): boolean => {
    const seen = new Set<string>();
    const stack = next(id);
    while (stack.length > 0) {
      const at = stack.pop() as string;
      if (at === id) return true;
      if (seen.has(at)) continue;
      seen.add(at);
      stack.push(...next(at));
    }
    return false;
  };
  return Object.keys(flow.steps).filter(comesBack);
}

/** Steps no path from the start reaches: saved, but shown with a warning (criterion 4). */
export function unreachableSteps(flow: Flow): string[] {
  const seen = new Set<string>();
  const stack = [flow.start];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (seen.has(id) || !flow.steps[id]) continue;
    seen.add(id);
    stack.push(...targetsOf(flow.steps[id] as Step));
  }
  return Object.keys(flow.steps).filter((id) => !seen.has(id));
}

/**
 * What "Resolve" does (12-bot-resolve criteria 1, 5, 5a; PO condition 1): `plain` resolves as
 * before; `ask` shows the question; `on`/`off` apply the remembered choice without asking.
 */
export function resolveChoice(
  pref: 'ask' | 'on' | 'off',
  bot: { available: boolean; off: boolean; contactDisabled: boolean } | undefined,
): 'plain' | 'ask' | 'on' | 'off' {
  if (!bot?.available || bot.contactDisabled) return 'plain';
  if (bot.off) return 'ask';
  return pref;
}

/** Why the bot cannot answer this conversation right now (criterion 12a), or null. */
export function botBlockedText(
  tr: Translate,
  bot: { available: boolean; contactDisabled: boolean },
  ownerType: 'none' | 'user' | 'bot',
): string | null {
  if (!bot.available) return tr('bots.noActiveBotOnThisNumber');
  if (bot.contactDisabled) return tr('bots.theContactIsMarkedAsDont');
  if (ownerType === 'user') return tr('bots.anAttendantHasThisConversation');
  return null;
}

export const botOnResolveLabels = (tr: Translate): Record<'ask' | 'on' | 'off', string> => ({
  ask: tr('bots.ask'),
  on: tr('bots.alwaysTurnTheBotOn'),
  off: tr('bots.alwaysTurnTheBotOff'),
});

export function entrySummary(tr: Translate, e: AgentEntry): string {
  if (e.mode === 'after_minutes')
    return tr('bots.afterMinutesMinWithoutAHuman', { minutes: e.minutes ?? 5 });
  return entryLabels(tr)[e.mode];
}

export function botErrorText(tr: Translate, code: string | undefined): string {
  switch (code) {
    case 'updating':
      return tr('bots.updatingTryAgain');
    case 'invalid_flow':
      return tr('bots.theFlowHasProblemsSeeThe');
    case 'invalid_reentry':
      return tr('bots.enter1To168HoursAs');
    case 'invalid_daily_messages':
      return tr('bots.enter1To500MessagesADay');
    case 'invalid_reply_delay':
      return tr('bots.enterAWaitOf1To');
    case 'limit_reached':
      return tr('bots.theWorkspaceAlreadyHas20Agents');
    case 'forbidden':
      return tr('bots.onlyWorkspaceAdminsCanChangeBots');
    case 'not_found':
      return tr('bots.agentNotFound');
    case 'invalid_request':
      return tr('common.checkTheFieldsAValueIs');
    default:
      return tr('common.couldntSaveTryAgain');
  }
}

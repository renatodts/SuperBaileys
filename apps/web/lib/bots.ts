// Bot by flow (11-bot) browser-side types and presentation helpers. Rules stay in the api; these
// only turn the editor's inputs into the flow JSON (door 3) and the api's codes into words.

import type { ToolLine } from './ai';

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
    }
  | { type: 'bridge'; flowId: string };

/** A route of a "Chat com IA" step (16-ai-step door 1). */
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
  updatedAt: string;
}

export interface AgentList {
  company: { id: string; name: string };
  items: AgentItem[];
  canManage: boolean;
}

export interface AgentDetail extends AgentItem {
  companyId: string;
  flow: Flow;
  maxMessages: number;
  reentryHours: number;
  /** "Simular atendente" (43-bot-typing criterion 15). */
  simulate: { on: boolean; minSeconds: number; maxSeconds: number };
  handoffKeywords: string[];
  /** Canvas positions (49-flow-canvas door 1); null = automatic. */
  layout: { v: 1; nodes: Record<string, { x: number; y: number }> } | null;
  companyNumbers: { id: string; label: string; agentId: string | null }[];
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
  };
  name: string | null;
  fields: Record<string, string | number>;
  tagIds: string[];
  messagesSent: number;
  ended: boolean;
}

export interface SimResult {
  replies: string[];
  state: SimState;
  ended?: { reason: string };
  awaitingAi?: boolean;
  bridges?: string[];
  route?: string;
  /** Steps of the edited flow this turn ran (49-flow-canvas door 3); absent from an old api. */
  path?: { id: string; via?: string }[];
}

/** `POST /bot-agents/simulate-ai` (16-ai-step criterion 32). */
export type SimAiResult =
  | (SimResult & {
      ok: true;
      ai: {
        agentName: string;
        promptTokens: number;
        completionTokens: number;
        durationMs: number;
        tools?: ToolLine[];
      };
    })
  | { ok: false; code: string; status?: number; message?: string; tools?: ToolLine[] };

export const ENTRY_LABEL: Record<EntryMode, string> = {
  always: 'Sempre',
  off_hours: 'Só fora do horário de atendimento',
  after_minutes: 'Após X minutos sem resposta humana',
};

export const STEP_LABEL: Record<StepType, string> = {
  message: 'Mensagem',
  menu: 'Menu',
  question: 'Pergunta',
  condition: 'Condição',
  tag: 'Etiqueta',
  handoff: 'Transferir para atendente',
  end: 'Encerrar',
  ai: 'Chat com IA',
  bridge: 'Ir para outro bot',
};

/** Words of the end reasons (criterion 31); the api writes the codes. */
export const END_REASON: Record<string, string> = {
  handoff: 'transferiu para atendente',
  customer_asked: 'cliente pediu atendente',
  limit: 'limite de mensagens',
  human: 'atendente assumiu',
  flow_changed: 'fluxo alterado',
  agent_off: 'agente desligado',
  invalid_answer: 'respostas inválidas',
  loop: 'laço no fluxo',
  end: 'encerrou o atendimento',
  idle: 'cliente sem resposta',
  conversation_off: 'bot desligado na conversa',
  ai_error: 'a IA não respondeu',
  ai_budget: 'limite de tokens da IA',
};

/** A row of "Bots > Relatórios" (33-bot-fixes-reports S3); `GET /bot-reports` computes it. */
export interface BotReportRow {
  agentId: string | null;
  name: string;
  deleted: boolean;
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
  company: { id: string; name: string; timezone: string };
  from: string;
  to: string;
  by: 'start' | 'end';
  totals: BotReportRow;
  agents: BotReportRow[];
}

/** The report's columns, in order, with their Portuguese headers (criterion 18). */
export const REPORT_COLUMNS: { key: keyof BotReportRow; label: string }[] = [
  { key: 'runs', label: 'Execuções' },
  { key: 'finished', label: 'Concluídas' },
  { key: 'handedOff', label: 'Transferidas' },
  { key: 'failed', label: 'Sem resposta ou erro' },
  { key: 'human', label: 'Atendente assumiu' },
  { key: 'stopped', label: 'Interrompidas' },
  { key: 'active', label: 'Em andamento' },
];

/** "01/12/2026" from `2026-12-01`. */
export function dayLabel(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

/** The end reasons of a row with their words, most first (criterion 20). */
export function reasonLines(row: BotReportRow): { reason: string; text: string; n: number }[] {
  return Object.entries(row.reasons)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([reason, n]) => ({ reason, text: END_REASON[reason] ?? reason, n }));
}

export const PROBLEM_TEXT: Record<string, string> = {
  invalid_shape: 'Passo incompleto.',
  missing_start: 'Escolha o passo de início.',
  missing_step: '"Vai para" aponta para um passo que não existe.',
  invalid_step_id: 'Nome de passo inválido.',
  too_many_steps: 'O fluxo pode ter no máximo 100 passos.',
  no_steps: 'Adicione pelo menos um passo.',
  text_too_long: 'O texto pode ter no máximo 4096 caracteres.',
  empty_text: 'Escreva o texto deste passo.',
  invalid_options: 'O menu precisa de 1 a 10 opções, cada uma com até 60 caracteres.',
  invalid_condition: 'Complete a condição.',
  invalid_variable: 'Nome de variável inválido.',
  invalid_ai_step:
    'Escolha o objetivo (até 2000 caracteres) e um máximo de respostas da IA entre 1 e 50.',
  invalid_route:
    'Cada rota precisa de um nome com letras minúsculas, números e _ (não "atendente" nem "sem_decisao"), único, com "Quando usar" de até 300 caracteres e até 5 campos; no máximo 10 rotas.',
  missing_agent: 'Escolha um agente de IA desta empresa.',
  missing_flow: 'Escolha outro fluxo desta empresa.',
  missing_tag: 'Escolha uma etiqueta que exista.',
  missing_field: 'Escolha um campo que exista.',
};

/** Route names as the model sees them (`route_<name>`): lower case, digits and `_`. */
export const ROUTE_NAME = /^[a-z][a-z0-9_]{0,29}$/;

/** "produto, valor" -> fields; empty pieces dropped. */
export function parseFields(input: string): { name: string }[] {
  return input
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean)
    .map((name) => ({ name }));
}

export const fieldsText = (r: AiRoute) => (r.fields ?? []).map((f) => f.name).join(', ');

export const WEEKDAYS: { key: string; label: string }[] = [
  { key: '1', label: 'Segunda' },
  { key: '2', label: 'Terça' },
  { key: '3', label: 'Quarta' },
  { key: '4', label: 'Quinta' },
  { key: '5', label: 'Sexta' },
  { key: '6', label: 'Sábado' },
  { key: '0', label: 'Domingo' },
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
export const HOURS_FORMAT_TEXT = 'Use o formato 08:00-18:00.';

/** At most four ranges a day (the limit of `parseRanges`). */
export const RANGES_MAX = 4;

/** The error of one opening-hours chip, or null when it is a valid range (criterion 8). */
export function rangeError(label: string): string | null {
  return parseRanges(label)?.length === 1 ? null : HOURS_FORMAT_TEXT;
}

/** "atendente, humano" -> trimmed, deduplicated keywords. */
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

/** The empty step of each type, for "Adicionar passo" and a type change. */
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
    case 'end':
      return { type, text };
    case 'ai':
      return { type, agentId: '', goal: '', routes: [] };
    case 'bridge':
      return { type, flowId: '' };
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
 * "fim do fluxo"; required links stay empty and the api names them.
 */
export function cleanFlow(flow: Flow): Flow {
  const steps: Record<string, Step> = {};
  for (const [k, s] of Object.entries(flow.steps)) {
    const c = { ...s } as Record<string, unknown>;
    if ('next' in c && !c.next) delete c.next;
    if ((s.type === 'handoff' || s.type === 'end') && !(s.text ?? '').trim()) delete c.text;
    if (s.type === 'menu' && !(s.invalid ?? '').trim()) delete c.invalid;
    if (s.type === 'end' && !s.resolve) delete c.resolve;
    if (s.type === 'ai') {
      if (!(s.opening ?? '').trim()) delete c.opening;
      if (!s.noDecision) delete c.noDecision;
      if (s.maxTurns === undefined || Number.isNaN(s.maxTurns)) delete c.maxTurns;
      c.routes = s.routes.map((r) => {
        const out: AiRoute = { name: r.name.trim(), when: r.when, next: r.next };
        if (r.fields?.length) out.fields = r.fields;
        return out;
      });
    }
    if (s.type === 'condition') {
      const w = { ...s.when } as Record<string, unknown>;
      if (!w.key) delete w.key;
      if (!w.value || s.when.op === 'filled' || s.when.op === 'has_tag') delete w.value;
      c.when = w;
    }
    steps[k] = c as Step;
  }
  return { ...flow, version: 2, steps };
}

/** Steps no path from the start reaches: saved, but shown with a warning (criterion 4). */
export function unreachableSteps(flow: Flow): string[] {
  const targets = (step: Step): string[] => {
    switch (step.type) {
      case 'message':
      case 'question':
      case 'tag':
        return step.next ? [step.next] : [];
      case 'menu':
        return step.options.map((o) => o.next);
      case 'condition':
        return [step.yes, step.no];
      case 'ai':
        return [...step.routes.map((r) => r.next), ...(step.noDecision ? [step.noDecision] : [])];
      default:
        return [];
    }
  };
  const seen = new Set<string>();
  const stack = [flow.start];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (seen.has(id) || !flow.steps[id]) continue;
    seen.add(id);
    stack.push(...targets(flow.steps[id] as Step));
  }
  return Object.keys(flow.steps).filter((id) => !seen.has(id));
}

/**
 * What "Resolver" does (12-bot-resolve criteria 1, 5, 5a; PO condition 1): `plain` resolves as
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
  bot: { available: boolean; contactDisabled: boolean },
  ownerType: 'none' | 'user' | 'bot',
): string | null {
  if (!bot.available) return 'Nenhum bot ativo neste número.';
  if (bot.contactDisabled) return 'O contato está marcado como Não usar bot.';
  if (ownerType === 'user') return 'Um atendente está com a conversa.';
  return null;
}

export const BOT_ON_RESOLVE_LABEL: Record<'ask' | 'on' | 'off', string> = {
  ask: 'Perguntar',
  on: 'Sempre ligar o bot',
  off: 'Sempre desligar o bot',
};

export function entrySummary(e: AgentEntry): string {
  if (e.mode === 'after_minutes') return `Após ${e.minutes ?? 5} min sem resposta humana`;
  return ENTRY_LABEL[e.mode];
}

export function botErrorText(code: string | undefined): string {
  switch (code) {
    case 'invalid_flow':
      return 'O fluxo tem problemas: veja os passos marcados.';
    case 'invalid_reentry':
      return 'Informe de 1 a 168 horas, em número inteiro.';
    case 'invalid_reply_delay':
      return 'Informe a espera de 1 a 120 segundos, em número inteiro, com o início menor ou igual ao fim.';
    case 'limit_reached':
      return 'A empresa já tem 20 agentes.';
    case 'invalid_number':
      return 'Escolha números desta empresa.';
    case 'forbidden':
      return 'Só administradores da empresa podem alterar bots.';
    case 'not_found':
      return 'Agente não encontrado.';
    case 'invalid_request':
      return 'Confira os campos: algum valor é inválido.';
    default:
      return 'Não foi possível salvar. Tente de novo.';
  }
}

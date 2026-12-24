import { z } from 'zod';
import { dealStepProblems } from './deal.js';
import { HTTP_METHODS, httpStepProblems } from './http.js';
import { currentDepartments } from './legacy-departments.js';
import { VAR_NAME } from './variables.js';

// Flow JSON (11-bot door 3; v2 = 16-ai-step door 1). The contract the editor writes, the api
// validates on every save and the worker runs. v2 adds the `ai` and `bridge` steps; a v1 flow
// parses unchanged.

export const FLOW_VERSION = 2;
export const STEP_LIMIT = 100;
export const TEXT_MAX = 4096;
export const OPTIONS_MAX = 10;
export const OPTION_LABEL_MAX = 60;
export const STEP_ID = /^[a-z0-9_-]{1,40}$/;
/** Ids that name an Object.prototype member (`constructor`, `__proto__`) break plain lookups. */
const RESERVED_IDS = new Set(Object.getOwnPropertyNames(Object.prototype));
/** A route's name; the model sees it as tool `route_<name>` (16-ai-step criterion 4). */
export const ROUTE_NAME = /^[a-z][a-z0-9_]{0,29}$/;
export const RESERVED_ROUTES = ['atendente', 'sem_decisao'];
export const ROUTES_MAX = 10;
export const ROUTE_FIELDS_MAX = 5;
export const ROUTE_WHEN_MAX = 300;
export const FIELD_ABOUT_MAX = 200;
export const GOAL_MAX = 2000;
export const AI_TURNS_DEFAULT = 20;
export const AI_TURNS_MAX = 50;

const stepId = z.string().regex(STEP_ID);
// Lengths are checked by `checkFlow`, so an over-long text is a named problem, not a parse error.
const text = z.string();
const next = stepId.optional();

const messageStep = z.object({ type: z.literal('message'), text, next }).strict();
const menuStep = z
  .object({
    type: z.literal('menu'),
    text,
    options: z.array(z.object({ label: z.string(), next: stepId }).strict()),
    invalid: z.string().optional(),
  })
  .strict();
const save = z.discriminatedUnion('to', [
  z.object({ to: z.literal('name') }).strict(),
  z.object({ to: z.literal('field'), key: z.string().min(1).max(40) }).strict(),
  z.object({ to: z.literal('var'), name: z.string().regex(VAR_NAME) }).strict(),
]);
const questionStep = z.object({ type: z.literal('question'), text, save, next }).strict();
const conditionStep = z
  .object({
    type: z.literal('condition'),
    when: z
      .object({
        source: z.enum(['var', 'field', 'name', 'tag']),
        key: z.string().max(40).optional(),
        op: z.enum(['equals', 'contains', 'filled', 'has_tag']),
        value: z.string().max(200).optional(),
      })
      .strict(),
    /** Where to go when the rule holds, and when it does not (`then`/`else` would make steps thenables). */
    yes: stepId,
    no: stepId,
  })
  .strict();
const tagStep = z.object({ type: z.literal('tag'), tagId: z.string().uuid(), next }).strict();
const handoffStep = z.object({ type: z.literal('handoff'), text: text.optional() }).strict();
/**
 * 74-flow-queue-step door 1: hands over to a department of the inbox. The id is checked by `checkFlow`,
 * so a department not chosen yet is a named problem.
 */
const departmentStep = z
  .object({ type: z.literal('department'), departmentId: z.string(), text: text.optional() })
  .strict();
const aiRoute = z
  .object({
    name: z.string(),
    when: z.string(),
    fields: z
      .array(z.object({ name: z.string(), about: z.string().optional() }).strict())
      .optional(),
    next: stepId,
  })
  .strict();
const aiStep = z
  .object({
    type: z.literal('ai'),
    /** Checked by `checkFlow`, so an agent not chosen yet ('') is a named problem (112-ai-starter-flow). */
    agentId: z.string(),
    goal: text,
    opening: text.optional(),
    routes: z.array(aiRoute),
    maxTurns: z.number().int().optional(),
    noDecision: stepId.optional(),
    /** Where the conversation waits when this chat hands over (74-flow-queue-step). */
    departmentId: z.string().uuid().optional(),
  })
  .strict();
const bridgeStep = z.object({ type: z.literal('bridge'), flowId: z.string().uuid() }).strict();
/** 51-http-integrations door 2: `next` = "Succeeded", `error` = "Failed". */
const httpStep = z
  .object({
    type: z.literal('http'),
    method: z.enum(HTTP_METHODS),
    url: text,
    credentialId: z.string().uuid().optional(),
    headers: z.array(z.object({ name: z.string(), value: z.string() }).strict()).optional(),
    body: text.optional(),
    save: z.array(z.object({ path: z.string(), name: z.string() }).strict()).optional(),
    next,
    error: stepId.optional(),
  })
  .strict();
const dealText = z.object({ from: z.literal('text'), text }).strict();
const dealAi = z.object({ from: z.literal('ai'), about: z.string().optional() }).strict();
const dealFill = z.discriminatedUnion('from', [dealText, dealAi]);
/** 57-flow-deal-step door 1: one output; `agentId` fills the fields left to the AI. */
const dealStep = z
  .object({
    type: z.literal('deal'),
    title: dealFill,
    value: dealFill.optional(),
    stage: z
      .discriminatedUnion('from', [
        z.object({ from: z.literal('stage'), id: z.string().uuid() }).strict(),
        dealText,
        dealAi,
      ])
      .optional(),
    /** The funnel; absent = the workspace's default one (63-sales-pipelines door 4). */
    pipelineId: z.string().uuid().optional(),
    /** Who owns the deal, when it should close and its fields (87-bot-deal-fields door 1). */
    owner: z
      .discriminatedUnion('from', [
        z.object({ from: z.literal('user'), id: z.string().uuid() }).strict(),
        dealText,
        dealAi,
      ])
      .optional(),
    closeOn: z
      .discriminatedUnion('from', [
        z.object({ from: z.literal('days'), days: z.number() }).strict(),
        dealText,
        dealAi,
      ])
      .optional(),
    fields: z.array(z.object({ key: z.string(), fill: dealFill }).strict()).optional(),
    agentId: z.string().uuid().optional(),
    next,
  })
  .strict();
const endStep = z
  .object({ type: z.literal('end'), text: text.optional(), resolve: z.boolean().optional() })
  .strict();

export const stepSchema = z.discriminatedUnion('type', [
  messageStep,
  menuStep,
  questionStep,
  conditionStep,
  tagStep,
  handoffStep,
  endStep,
  aiStep,
  bridgeStep,
  httpStep,
  dealStep,
  departmentStep,
]);
export type AiStep = Extract<Step, { type: 'ai' }>;
export type AiRoute = AiStep['routes'][number];
export type Step = z.infer<typeof stepSchema>;

const flowObject = z
  .object({
    version: z.union([z.literal(1), z.literal(2)]),
    start: z.string(),
    steps: z.record(z.string(), stepSchema),
  })
  .strict();
/** A page or a draft of before may send a flow with the names it had (124-departments). */
export const flowSchema = z.preprocess(currentDepartments.flow, flowObject);
export type Flow = z.infer<typeof flowSchema>;

export type ProblemCode =
  | 'invalid_shape'
  | 'missing_start'
  | 'missing_step'
  | 'invalid_step_id'
  | 'too_many_steps'
  | 'no_steps'
  | 'text_too_long'
  | 'empty_text'
  | 'invalid_options'
  | 'invalid_condition'
  | 'invalid_variable'
  | 'invalid_ai_step'
  | 'invalid_route'
  | 'missing_agent'
  | 'missing_flow'
  | 'missing_tag'
  | 'missing_field'
  | 'invalid_http_url'
  | 'invalid_http_body'
  | 'invalid_http_header'
  | 'invalid_http_save'
  | 'missing_credential'
  | 'credential_host'
  | 'invalid_deal_step'
  | 'missing_stage'
  | 'missing_pipeline'
  | 'missing_owner'
  | 'missing_department'
  /** Only when a flow is saved, never when it runs (96-flow-variables). */
  | 'unknown_variable';

export interface Problem {
  stepId?: string;
  code: ProblemCode;
  /** The variables of `unknown_variable`, as written in the step. */
  names?: string[];
}

export type CheckResult =
  { ok: true; flow: Flow; unreachable: string[] } | { ok: false; problems: Problem[] };

/** Steps a step can go to, in order. */
export function targetsOf(step: Step): string[] {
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
    case 'ai':
      return [...step.routes.map((r) => r.next), ...(step.noDecision ? [step.noDecision] : [])];
    case 'http':
      return [step.next, step.error].filter((t) => t !== undefined);
    case 'handoff':
    case 'department':
    case 'end':
    case 'bridge':
      return [];
  }
}

/** Problems of an `ai` step's own shape (criterion 4); references are checked by the caller. */
function aiStepProblems(step: AiStep): ProblemCode[] {
  const out: ProblemCode[] = [];
  const goal = step.goal.trim();
  if (
    !goal ||
    step.goal.length > GOAL_MAX ||
    tooLong(step.opening) ||
    (step.maxTurns !== undefined && (step.maxTurns < 1 || step.maxTurns > AI_TURNS_MAX))
  ) {
    out.push('invalid_ai_step');
  }
  const names = new Set<string>();
  let badRoute = step.routes.length > ROUTES_MAX;
  for (const r of step.routes) {
    const when = r.when.trim();
    const fields = r.fields ?? [];
    const fieldNames = new Set(fields.map((f) => f.name));
    if (
      !ROUTE_NAME.test(r.name) ||
      RESERVED_ROUTES.includes(r.name) ||
      names.has(r.name) ||
      !when ||
      r.when.length > ROUTE_WHEN_MAX ||
      fields.length > ROUTE_FIELDS_MAX ||
      fieldNames.size !== fields.length ||
      fields.some((f) => !VAR_NAME.test(f.name) || (f.about ?? '').length > FIELD_ABOUT_MAX)
    ) {
      badRoute = true;
    }
    names.add(r.name);
  }
  if (badRoute) out.push('invalid_route');
  return out;
}

const tooLong = (s: string | undefined) => s !== undefined && s.length > TEXT_MAX;

/**
 * Validates a flow before it is stored or run (criterion 4). Shape errors come from zod; every
 * reference, size and text rule is a named problem the editor shows beside its step.
 * Unreachable steps are allowed and listed (the editor warns).
 */
export function checkFlow(raw: unknown): CheckResult {
  const parsed = flowSchema.safeParse(raw);
  if (!parsed.success) {
    const problems: Problem[] = [];
    for (const issue of parsed.error.issues) {
      const [first, id] = issue.path;
      if (first === 'steps' && typeof id === 'string') {
        if (issue.path.length === 2 && !STEP_ID.test(id)) {
          problems.push({ stepId: id, code: 'invalid_step_id' });
        } else problems.push({ stepId: id, code: 'invalid_shape' });
      } else problems.push({ code: 'invalid_shape' });
    }
    return { ok: false, problems: dedupe(problems) };
  }
  const flow = parsed.data;
  const ids = Object.keys(flow.steps);
  const problems: Problem[] = [];
  if (ids.length === 0) problems.push({ code: 'no_steps' });
  if (ids.length > STEP_LIMIT) problems.push({ code: 'too_many_steps' });
  if (!flow.steps[flow.start]) problems.push({ code: 'missing_start' });
  for (const id of ids) {
    const step = flow.steps[id] as Step;
    if (!STEP_ID.test(id) || RESERVED_IDS.has(id)) {
      problems.push({ stepId: id, code: 'invalid_step_id' });
    }
    for (const t of targetsOf(step)) {
      if (!flow.steps[t]) problems.push({ stepId: id, code: 'missing_step' });
    }
    if (step.type !== 'ai' && 'text' in step) {
      if (tooLong(step.text)) problems.push({ stepId: id, code: 'text_too_long' });
      const required = step.type === 'message' || step.type === 'menu' || step.type === 'question';
      if (required && !(step.text ?? '').trim()) problems.push({ stepId: id, code: 'empty_text' });
    }
    if (step.type === 'menu') {
      const labels = step.options.map((o) => o.label.trim());
      if (
        labels.length < 1 ||
        labels.length > OPTIONS_MAX ||
        labels.some((l) => l.length < 1 || l.length > OPTION_LABEL_MAX)
      ) {
        problems.push({ stepId: id, code: 'invalid_options' });
      }
      if (tooLong(step.invalid)) problems.push({ stepId: id, code: 'text_too_long' });
    }
    if (step.type === 'ai') {
      for (const code of aiStepProblems(step)) problems.push({ stepId: id, code });
      if (!z.string().uuid().safeParse(step.agentId).success) {
        problems.push({ stepId: id, code: 'missing_agent' });
      }
    }
    if (step.type === 'http') {
      for (const code of httpStepProblems(step)) problems.push({ stepId: id, code });
    }
    if (step.type === 'department' && !z.string().uuid().safeParse(step.departmentId).success) {
      problems.push({ stepId: id, code: 'missing_department' });
    }
    if (step.type === 'deal') {
      for (const code of dealStepProblems(step)) problems.push({ stepId: id, code });
    }
    if (step.type === 'condition') {
      const w = step.when;
      const needsKey = w.source === 'var' || w.source === 'field' || w.source === 'tag';
      const okOp = w.source === 'tag' ? w.op === 'has_tag' : w.op !== 'has_tag';
      const needsValue = w.op === 'equals' || w.op === 'contains';
      if (!okOp || (needsKey && !w.key) || (needsValue && !w.value?.trim())) {
        problems.push({ stepId: id, code: 'invalid_condition' });
      }
    }
  }
  if (problems.length > 0) return { ok: false, problems: dedupe(problems) };
  return { ok: true, flow, unreachable: unreachableSteps(flow) };
}

function dedupe(problems: Problem[]): Problem[] {
  const seen = new Set<string>();
  return problems.filter((p) => {
    const k = `${p.stepId ?? ''}|${p.code}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function unreachableSteps(flow: Flow): string[] {
  const seen = new Set<string>();
  const stack = [flow.start];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    const step = flow.steps[id];
    if (step) stack.push(...targetsOf(step));
  }
  return Object.keys(flow.steps).filter((id) => !seen.has(id));
}

/** The only thing wrong with a flow is AI steps whose agent was not chosen: it is stored, never run. */
export function onlyAgentsToChoose(flow: Flow, problems: Problem[]): boolean {
  return problems.every((p) => {
    const step = p.stepId === undefined ? undefined : flow.steps[p.stepId];
    return p.code === 'missing_agent' && step?.type === 'ai' && step.agentId === '';
  });
}

/**
 * The flow a new one starts as (112-ai-starter-flow): the AI answers, and a person takes over when it
 * reaches no outcome. Without an agent the step waits for one, and `checkFlow` keeps the flow off.
 */
export function starterFlow(aiAgentId = ''): Flow {
  return {
    version: FLOW_VERSION,
    start: 'ia',
    steps: {
      ia: {
        type: 'ai',
        agentId: aiAgentId,
        goal: 'Atenda o cliente com simpatia: entenda o que ele procura, tire dúvidas e ajude no que precisar, com uma pergunta de cada vez. Use só as informações da empresa que você tem; não invente preços, prazos nem condições. Se ele pedir uma pessoa ou você não souber ajudar, chame um atendente.',
        routes: [],
        noDecision: 'atendente',
      },
      atendente: {
        type: 'handoff',
        text: 'Vou chamar alguém da equipe para continuar seu atendimento. É só aguardar um instante.',
      },
    },
  };
}

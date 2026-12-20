import type { AiStep } from './flow.js';
import type { AiChoice } from './run.js';

// The "Chat com IA" contract with the model (14-ai-step door 4): the prompt, one tool per route
// and the reading of the answer. Pure, so the worker and the flow "Testar" build the same request.
// Types mirror the AI client package structurally; this package never imports it (criterion 22).

/** Messages of the conversation the model sees (criterion 10). */
export const AI_CONTEXT_MAX = 30;
export const AI_CONTEXT_TEXT_MAX = 2000;
/** A route's field value stored as a variable (criterion 7). */
export const AI_VAR_MAX = 500;
export const AI_SUMMARY_MAX = 1000;
export const AI_REPLY_MAX = 4096;
export const ATTENDANT_TOOL = 'route_atendente';
/** Closes a request whose last message is not the customer's (criterion 10a, break H1). */
export const NO_NEW_CUSTOMER_MESSAGE =
  '(O cliente ainda não respondeu. Continue a conversa conforme o objetivo da etapa.)';

export interface ContextMessage {
  /** `in` is the customer; `out` is the business: bot, attendant or phone. */
  direction: 'in' | 'out';
  kind: string;
  text: string | null;
  caption?: string | null;
}

export interface AiPromptMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AiToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AiToolCall {
  function: { name: string; arguments: string };
}

export interface AiAnswer {
  text: string;
  toolCalls: AiToolCall[];
}

const MEDIA_LABEL: Record<string, string> = {
  image: '[imagem]',
  audio: '[áudio]',
  voice: '[áudio]',
  ptt: '[áudio]',
  video: '[vídeo]',
  document: '[documento]',
  sticker: '[figurinha]',
};

const cutText = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** One message as the model reads it: its text, or the media label and caption (criterion 10). */
export function contextText(m: ContextMessage): string {
  if (m.kind === 'text') return cutText((m.text ?? '').trim(), AI_CONTEXT_TEXT_MAX);
  const label = MEDIA_LABEL[m.kind] ?? `[${m.kind}]`;
  const caption = (m.caption ?? m.text ?? '').trim();
  return cutText(caption ? `${label} ${caption}` : label, AI_CONTEXT_TEXT_MAX);
}

export const routeTool = (name: string) => `route_${name}`;

/** One tool per route plus `route_atendente` (criterion 6). */
export function routeTools(step: AiStep): AiToolSpec[] {
  const summary = {
    type: 'string',
    description: 'Resumo curto da conversa para quem continuar o atendimento.',
  };
  const tools: AiToolSpec[] = step.routes.map((r) => {
    const fields = r.fields ?? [];
    const properties: Record<string, unknown> = { resumo: summary };
    for (const f of fields) {
      properties[f.name] = { type: 'string', ...(f.about ? { description: f.about } : {}) };
    }
    return {
      name: routeTool(r.name),
      description: r.when,
      parameters: {
        type: 'object',
        properties,
        required: fields.map((f) => f.name),
      },
    };
  });
  tools.push({
    name: ATTENDANT_TOOL,
    description:
      'Transferir para um atendente humano: quando o cliente pedir uma pessoa ou nenhuma outra rota servir.',
    parameters: { type: 'object', properties: { resumo: summary }, required: [] },
  });
  return tools;
}

/** The system prompt: instructions, goal, routes, variables (door 4). */
export function systemPrompt(
  instructions: string,
  step: AiStep,
  vars: Record<string, string>,
): string {
  const parts: string[] = [];
  if (instructions.trim()) parts.push(instructions.trim());
  parts.push(`Objetivo desta etapa: ${step.goal.trim()}`);
  const routes = step.routes.map((r) => `- ${routeTool(r.name)}: ${r.when.trim()}`);
  routes.push(`- ${ATTENDANT_TOOL}: quando o cliente pedir uma pessoa ou nenhuma rota servir.`);
  parts.push(
    `Você está conversando com um cliente pelo WhatsApp. Responda em texto para continuar a conversa. Quando a conversa chegar a um destes finais, chame a ferramenta da rota:\n${routes.join('\n')}`,
  );
  const known = Object.entries(vars);
  if (known.length > 0) {
    parts.push(`Informações já coletadas:\n${known.map(([k, v]) => `- ${k}: ${v}`).join('\n')}`);
  }
  return parts.join('\n\n');
}

/**
 * The messages of one AI turn (criteria 6, 10, 10a): the system prompt, then the last 30 messages
 * oldest first (customer = user, business = assistant), always ending with a user message.
 */
export function aiMessages(
  instructions: string,
  step: AiStep,
  vars: Record<string, string>,
  context: ContextMessage[],
): AiPromptMessage[] {
  const recent = context.slice(-AI_CONTEXT_MAX);
  const messages: AiPromptMessage[] = [
    { role: 'system', content: systemPrompt(instructions, step, vars) },
  ];
  for (const m of recent) {
    const content = contextText(m);
    if (!content) continue;
    messages.push({ role: m.direction === 'in' ? 'user' : 'assistant', content });
  }
  if (messages.at(-1)?.role !== 'user') {
    messages.push({ role: 'user', content: NO_NEW_CUSTOMER_MESSAGE });
  }
  return messages;
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function asText(v: unknown, max: number): string | undefined {
  if (typeof v === 'string') {
    const t = v.trim();
    return t ? cutText(t, max) : undefined;
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return undefined;
}

/**
 * Reads the model's answer (criterion 7): the first call that names a route or
 * `route_atendente` wins, its text arguments become variables; with no such call, the text is
 * the reply; neither is `null` (criterion 18's empty answer).
 */
export function readAiAnswer(step: AiStep, answer: AiAnswer): AiChoice | null {
  const text = cutText(answer.text.trim(), AI_REPLY_MAX);
  for (const call of answer.toolCalls) {
    const name = call.function.name;
    const args = parseArgs(call.function.arguments);
    const summary = asText(args.resumo, AI_SUMMARY_MAX) ?? null;
    if (name === ATTENDANT_TOOL) return { kind: 'atendente', text, summary };
    const route = step.routes.find((r) => routeTool(r.name) === name);
    if (!route) continue;
    const vars: Record<string, string> = {};
    for (const f of route.fields ?? []) {
      const v = asText(args[f.name], AI_VAR_MAX);
      if (v !== undefined) vars[f.name] = v;
    }
    return { kind: 'route', name: route.name, text, vars, summary };
  }
  return text ? { kind: 'reply', text } : null;
}

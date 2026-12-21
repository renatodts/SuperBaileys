import { type AiFailure, aiErrorText, aiFailureText } from './ai';
import { type Flow, PROBLEM_TEXT, type Problem, STEP_LABEL, type StepType } from './bots';
import { edgeId, type Highlight, outputsOf } from './canvas';

// The bot builder's panel (50-bot-builder, AD-065): its session kept in the tab, what is sent to
// the api, and the api's answers in words. The rules of a proposal live in the api.

export type BuilderKind = 'flow' | 'agent';
export interface BuilderFocus {
  kind: BuilderKind;
  id: string;
}
export interface BuilderModel {
  connectionId: string;
  connection: string;
  model: string;
}
export interface AppliedItem {
  kind: BuilderKind;
  id: string;
  name: string;
  created: boolean;
}
export interface LastApply {
  id: string;
  at: string;
  by: string | null;
  items: AppliedItem[];
}
export interface BuilderState {
  models: BuilderModel[];
  suggested: BuilderModel | null;
  lastApply: LastApply | null;
}

export interface PreviewStep {
  id: string;
  type: StepType;
  change: 'added' | 'changed' | 'removed';
  before: string | null;
  after: string | null;
}
export interface PreviewItem {
  kind: BuilderKind;
  id: string;
  name: string;
  isNew: boolean;
  settings: { label: string; before: string | null; after: string }[];
  lists: { label: string; added: string[]; removed: string[] }[];
  steps: PreviewStep[];
  flow?: Flow;
  layout?: { v: 1; nodes: Record<string, { x: number; y: number }> } | null;
  instructions?: { before: string | null; after: string };
}
export interface Preview {
  items: PreviewItem[];
  warnings: string[];
  names: Record<string, string>;
}
/** Held and sent back as the api gave it (door 3). */
export interface BuilderDraft {
  v: 1;
  items: unknown[];
  summary: string;
  missing: string[];
}
export interface TurnResult {
  reply?: string;
  choices?: string[];
  error?: Omit<AiFailure, 'ok'>;
  draft: BuilderDraft;
  preview: Preview | null;
}

export interface Line {
  who: 'user' | 'builder' | 'system';
  text: string;
  choices?: string[];
  /** A failed turn: "Tentar de novo" sends the same conversation. */
  retry?: boolean;
  links?: { href: string; label: string }[];
  /** What the model reads in place of a system line. */
  say?: string;
}

/** One conversation of one person with one company's builder, kept in the tab (criterion 14). */
export interface Session {
  v: 1;
  lines: Line[];
  draft: BuilderDraft | null;
  preview: Preview | null;
  turnId: string | null;
  model: { connectionId: string; model: string } | null;
}
export const emptySession = (): Session => ({
  v: 1,
  lines: [],
  draft: null,
  preview: null,
  turnId: null,
  model: null,
});

// ------------------------------------------------------------------ the tab's storage

const PREFIX = 'sb:builder:';
export const sessionKey = (userId: string, companyId: string) => `${PREFIX}${userId}:${companyId}`;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

/** The stored conversation, or an empty one when there is none or it cannot be read. */
export function readSession(store: Store | null, key: string): Session {
  try {
    const raw = store?.getItem(key);
    const s = raw ? (JSON.parse(raw) as Session) : null;
    return s && s.v === 1 && Array.isArray(s.lines) ? { ...emptySession(), ...s } : emptySession();
  } catch {
    return emptySession();
  }
}
export function writeSession(store: Store | null, key: string, s: Session): void {
  try {
    if (s.lines.length === 0 && !s.draft && !s.model) store?.removeItem(key);
    else store?.setItem(key, JSON.stringify(s));
  } catch {
    // a full or blocked storage: the conversation lives until the page goes
  }
}
/** "Sair" forgets every conversation of the tab (criterion 14). */
export function clearSessions(store: Store | null): void {
  try {
    if (!store) return;
    const keys = Array.from({ length: store.length }, (_, i) => store.key(i));
    for (const k of keys) if (k?.startsWith(PREFIX)) store.removeItem(k);
  } catch {
    // nothing stored can be reached
  }
}

// ------------------------------------------------------------------ the conversation

export const MESSAGE_MAX = 4000;
export const MESSAGES_SENT = 30;

/** What the api gets: the last 30 lines that are part of the conversation (criterion 5). */
export function transcript(lines: Line[]): { role: 'user' | 'assistant'; content: string }[] {
  return lines
    .flatMap((l) => {
      const content = l.who === 'system' ? (l.say ?? '') : l.text;
      // the choices offered are part of what was asked
      const full = l.choices?.length ? `${content}\n(${l.choices.join(' / ')})` : content;
      return full.trim()
        ? [
            {
              role: l.who === 'user' ? ('user' as const) : ('assistant' as const),
              content: full.slice(0, MESSAGE_MAX),
            },
          ]
        : [];
    })
    .slice(-MESSAGES_SENT);
}

/** Only the last question's buttons work, and only while nothing followed it (criterion 10). */
export const choicesActive = (lines: Line[], index: number): boolean =>
  index === lines.length - 1 && !!lines[index]?.choices?.length;

export const hasProposal = (s: Session): boolean => (s.draft?.items.length ?? 0) > 0;

/** The session after a turn ended. A finished turn never drops a proposal the api kept. */
export function withResult(s: Session, r: TurnResult): Session {
  const line: Line = r.error
    ? { who: 'system', text: turnErrorText(r.error), retry: true }
    : {
        who: 'builder',
        text: r.reply ?? '',
        ...(r.choices?.length ? { choices: r.choices } : {}),
      };
  // a failure without a preview says nothing about the proposal on screen
  const kept = r.error && !r.preview && r.draft.items.length > 0;
  return {
    ...s,
    turnId: null,
    lines: [...s.lines, line],
    draft: r.draft,
    preview: kept ? s.preview : r.preview,
  };
}

export const LOST_TEXT = 'O builder parou antes de terminar.';
export const lost = (s: Session): Session => ({
  ...s,
  turnId: null,
  lines: [...s.lines, { who: 'system', text: LOST_TEXT, retry: true }],
});

/** A stored message whose turn never got an id (the page closed while it was sent). */
export const resumed = (s: Session): Session =>
  !s.turnId && s.lines.at(-1)?.who === 'user' ? lost(s) : s;
/** The turn of the last message, also when the page had given it up meanwhile. */
export const withTurn = (s: Session, turnId: string): Session => ({
  ...s,
  turnId,
  lines: s.lines.at(-1)?.retry ? s.lines.slice(0, -1) : s.lines,
});

const href = (i: { kind: BuilderKind; id: string }) =>
  i.kind === 'flow' ? `/bots/${i.id}` : `/bots/ai/${i.id}`;

/** After "Aplicar": the proposal is gone, the links stay (criteria 16, 17). */
export function withApplied(s: Session, items: AppliedItem[]): Session {
  const hint = items.some((i) => i.created && i.kind === 'flow')
    ? ' Escolha este bot na página Números e ative-o quando estiver pronto.'
    : '';
  return {
    ...s,
    draft: null,
    preview: null,
    lines: [
      ...s.lines,
      {
        who: 'system',
        text: `Mudanças aplicadas.${hint}`,
        links: items.map((i) => ({ href: href(i), label: i.name })),
        say: '(A pessoa aplicou a proposta. O catálogo já mostra o resultado.)',
      },
    ],
  };
}
export function withUndone(s: Session, dropped: string[]): Session {
  const gone =
    dropped.length > 0 ? ` Não existem mais e ficaram de fora: ${dropped.join('; ')}.` : '';
  const applied = new Set(['Mudanças aplicadas.']);
  return {
    ...s,
    lines: [
      // links to what was deleted would lead nowhere
      ...s.lines.map((l) =>
        l.links && [...applied].some((t) => l.text.startsWith(t)) ? { ...l, links: [] } : l,
      ),
      {
        who: 'system',
        text: `Aplicação desfeita.${gone}`,
        say: '(A pessoa desfez a última aplicação. O catálogo já mostra o resultado.)',
      },
    ],
  };
}

// ------------------------------------------------------------------ words

export const GREETING: Record<'list' | BuilderKind, string> = {
  list: 'Conte como o bot deve atender. Eu monto a proposta e você revisa antes de aplicar.',
  flow: 'O que você quer mudar neste fluxo?',
  agent: 'O que você quer mudar neste agente? Por exemplo: deixe o tom mais formal.',
};
export const UNSAVED_TEXT = 'Salve suas mudanças antes de usar o builder.';
export const noModelText = (isMaster: boolean) =>
  isMaster
    ? 'Para usar o builder, adicione uma conexão de IA com um modelo.'
    : 'Para usar o builder, peça ao master da agência para adicionar uma conexão de IA com um modelo.';

const LIMIT_TEXT = 'O pedido ficou grande demais para uma vez só. Tente dividir em partes.';
const BUDGET_TEXT =
  'O builder já usou a parte dele do limite mensal de tokens desta conexão; o resto fica para os bots atenderem. Escolha outro modelo ou peça ao master da agência para aumentar o limite.';

/** A turn's failure (criterion 5). */
export function turnErrorText(e: Omit<AiFailure, 'ok'>): string {
  switch (e.code) {
    case 'builder_limit':
      return LIMIT_TEXT;
    case 'ai_timeout':
      return 'O provedor demorou demais para responder. Tente dividir o pedido em partes.';
    case 'builder_budget':
    case 'budget_exhausted':
      return builderErrorText(e.code);
    case 'internal':
    case 'not_found':
    case 'forbidden':
    case 'empty_answer':
      return 'O builder não conseguiu responder.';
    default:
      return aiFailureText({ ok: false, ...e });
  }
}

/** "a, b e c" */
const joined = (names: string[]) =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} e ${names.at(-1)}`;

/** An api refusal of these routes (criteria 3, 4, 18, 19, 23). */
export function builderErrorText(
  code: string | undefined,
  body: Record<string, unknown> = {},
): string {
  const item = typeof body.item === 'string' && body.item ? `“${body.item}”` : 'Um item';
  switch (code) {
    case 'builder_rate_limited':
      return 'Muitas mensagens seguidas. Aguarde um minuto.';
    case 'builder_busy':
      return 'O builder já está trabalhando em outros pedidos desta empresa. Aguarde um deles terminar.';
    case 'builder_budget':
      return BUDGET_TEXT;
    case 'builder_stale':
      return `${item} mudou depois desta prévia. Peça ao builder para refazer a proposta.`;
    case 'already_applied':
      return 'Esta proposta já foi aplicada.';
    case 'undo_blocked': {
      const names = Array.isArray(body.items) ? body.items.map((n) => `“${String(n)}”`) : [];
      if (names.length === 0) return 'Não dá mais para desfazer esta aplicação.';
      const verb = names.length > 1 ? 'mudaram ou estão em uso' : 'mudou ou está em uso';
      return `Não dá para desfazer: ${joined(names)} ${verb} desde a aplicação.`;
    }
    case 'invalid_model':
      return 'Este modelo não está mais disponível. Escolha outro e envie de novo.';
    case 'invalid_flow': {
      const p = (Array.isArray(body.problems) ? body.problems : [])[0] as Problem | undefined;
      const why = p ? (PROBLEM_TEXT[p.code] ?? '') : '';
      return `${item} não pode ser salvo assim. ${p?.stepId ? `Passo ${p.stepId}: ` : ''}${why}`.trim();
    }
    case 'limit_reached':
      return 'A empresa chegou ao limite de bots (20) ou de agentes de IA (50).';
    case 'name_taken':
      return `Já existe um item com o nome ${item}. Peça ao builder para usar outro nome.`;
    case 'invalid_request':
      return 'A proposta tem um valor que não pode ser salvo. Peça ao builder para refazer.';
    default:
      return aiErrorText(code, body, 'agent');
  }
}

/** "Desfazer a última aplicação? ..." names what goes and what comes back (criterion 21). */
export function undoQuestion(items: AppliedItem[]): string {
  const names = (created: boolean) =>
    items
      .filter((i) => i.created === created)
      .map((i) => i.name)
      .join(', ');
  return [
    'Desfazer a última aplicação?',
    names(true) ? `Serão excluídos: ${names(true)}.` : '',
    names(false) ? `Voltam ao que eram: ${names(false)}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export function lastApplyText(a: LastApply): string {
  const at = new Date(a.at).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  return `Última aplicação: ${at}${a.by ? `, por ${a.by}` : ''} (${a.items.map((i) => i.name).join(', ')}).`;
}

const STEP_CHANGE = { added: '+', changed: '~', removed: '−' } as const;
const CHANGE_WORD = { added: 'novo', changed: 'mudou', removed: 'sai' } as const;
export const stepTitle = (s: PreviewStep) =>
  `${STEP_CHANGE[s.change]} ${STEP_LABEL[s.type]} · ${s.id} (${CHANGE_WORD[s.change]})`;

/** The pair a message is sent with: the chosen one while it is offered, else the suggested one. */
export function modelFor(
  state: BuilderState,
  chosen: Session['model'],
  onScreen?: { connectionId: string; model: string } | null,
): BuilderModel | null {
  const find = (m: { connectionId: string; model: string } | null | undefined) =>
    state.models.find((x) => x.connectionId === m?.connectionId && x.model === m?.model);
  return find(chosen) ?? find(onScreen) ?? state.suggested ?? state.models[0] ?? null;
}

/** New and changed blocks with their arrows, for the board's `proposal` (criterion 13). */
export function proposalLight(item: PreviewItem): Highlight {
  const steps = item.flow?.steps ?? {};
  const nodes = item.steps.filter((s) => s.change !== 'removed' && steps[s.id]).map((s) => s.id);
  const edges = nodes.flatMap((id) => {
    const step = steps[id];
    return step
      ? outputsOf(step).flatMap((o) => (o.target && steps[o.target] ? [edgeId(id, o.handle)] : []))
      : [];
  });
  return { kind: 'proposal', nodes, edges };
}

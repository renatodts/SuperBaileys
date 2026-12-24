import { withDepartmentNames, withQueueNames } from '@superbaileys/bot-engine/legacy-departments';
import { type AiFailure, aiErrorText, aiFailureText } from './ai';
import { type Flow, type Problem, problemTexts, type StepType, stepLabels } from './bots';
import { edgeId, type Highlight, outputsOf } from './canvas';
import { dayTimeText } from './dates';
import type { Translate } from './i18n';
import { joinNames } from './join-names';
import { type Dropped, droppedText, type PreviewText } from './proposal';
import { builderReply } from './server-text';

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
  before: PreviewText[] | null;
  after: PreviewText[] | null;
}
export interface PreviewItem {
  kind: BuilderKind;
  id: string;
  name: string;
  isNew: boolean;
  settings: { field: string; before: PreviewText | null; after: PreviewText }[];
  lists: { field: string; added: PreviewText[]; removed: PreviewText[] }[];
  steps: PreviewStep[];
  flow?: Flow;
  layout?: { v: 1; nodes: Record<string, { x: number; y: number }> } | null;
  instructions?: { before: string | null; after: string };
}
export interface Preview {
  items: PreviewItem[];
  warnings: PreviewText[];
  names: Record<string, string>;
}
/** Held and sent back as the api gave it (door 3). */
export interface BuilderDraft {
  v: 1;
  items: unknown[];
  summary: string;
  missing: string[];
  open?: string[];
}
/** What a running turn is doing, in order; the last one is under way (104-builder-review). */
export interface Progress {
  code: string;
  count?: number;
}
export interface Check {
  status: string;
  requests: { text: string; state: string }[];
}
export interface TurnResult {
  reply?: string;
  replyCode?: string;
  choices?: string[];
  error?: Omit<AiFailure, 'ok'>;
  check?: Check;
  draft: BuilderDraft;
  preview: Preview | null;
}

export interface Line {
  who: 'user' | 'builder' | 'system';
  text: string;
  choices?: string[];
  /** A failed turn: "Try again" sends the same conversation. */
  retry?: boolean;
  links?: { href: string; label: string }[];
  /** How the check of this proposal ended. */
  check?: Check;
  /** What the model reads in place of this line. */
  say?: string;
}

/** One conversation of one person with one workspace's builder, kept in the tab (criterion 14). */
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
export const sessionKey = (userId: string, workspaceId: string) =>
  `${PREFIX}${userId}:${workspaceId}`;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

/** The stored conversation, or an empty one when there is none or it cannot be read. */
export function readSession(store: Store | null, key: string): Session {
  try {
    const raw = store?.getItem(key);
    // a tab of before kept its names (124-departments)
    const s = raw ? (withDepartmentNames(JSON.parse(raw)) as Session) : null;
    if (s?.v !== 1 || !Array.isArray(s.lines)) return emptySession();
    const items = s.preview?.items ?? [];
    // kept by a version whose preview was plain text: it can't be shown, so it can't be applied
    const old = items.some(
      (i) =>
        [...i.settings, ...i.lists].some((x) => !x.field) ||
        i.steps.some((x) => typeof (x.after ?? x.before) === 'string'),
    );
    return { ...emptySession(), ...s, ...(old ? { draft: null, preview: null } : {}) };
  } catch {
    return emptySession();
  }
}
export function writeSession(store: Store | null, key: string, s: Session): void {
  try {
    if (s.lines.length === 0 && !s.draft && !s.model) store?.removeItem(key);
    // v0.1.0 may read it after going back (124-departments)
    else store?.setItem(key, JSON.stringify(withQueueNames(s)));
  } catch {
    // a full or blocked storage: the conversation lives until the page goes
  }
}
/** "Sign out" forgets every conversation of the tab (criterion 14). */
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
      const content = l.who === 'system' ? (l.say ?? '') : (l.say ?? l.text);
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
export function withResult(tr: Translate, s: Session, r: TurnResult): Session {
  const line: Line = r.error
    ? {
        who: 'system',
        text: turnErrorText(tr, r.error),
        retry: true,
        ...(r.check ? { check: r.check } : {}),
      }
    : {
        who: 'builder',
        text: builderReply(tr, r),
        // the model reads the reply as it was given, not in the panel's language
        ...(r.replyCode ? { say: r.reply } : {}),
        ...(r.choices?.length ? { choices: r.choices } : {}),
        ...(r.check ? { check: r.check } : {}),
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

export const lostTurnText = (tr: Translate) => tr('builder.theBuilderStoppedBeforeFinishing');
export const lost = (tr: Translate, s: Session): Session => ({
  ...s,
  turnId: null,
  lines: [...s.lines, { who: 'system', text: lostTurnText(tr), retry: true }],
});

/** A stored message whose turn never got an id (the page closed while it was sent). */
export const resumed = (tr: Translate, s: Session): Session =>
  !s.turnId && s.lines.at(-1)?.who === 'user' ? lost(tr, s) : s;
/** The turn of the last message, also when the page had given it up meanwhile. */
export const withTurn = (s: Session, turnId: string): Session => ({
  ...s,
  turnId,
  lines: s.lines.at(-1)?.retry ? s.lines.slice(0, -1) : s.lines,
});

const href = (i: { kind: BuilderKind; id: string }) =>
  i.kind === 'flow' ? `/bots/${i.id}` : `/bots/ai/${i.id}`;

/** After "Apply": the proposal is gone, the links stay (criteria 16, 17). */
export function withApplied(tr: Translate, s: Session, items: AppliedItem[]): Session {
  const hint = items.some((i) => i.created && i.kind === 'flow')
    ? tr('builder.chooseThisBotOnTheNumbers')
    : '';
  return {
    ...s,
    draft: null,
    preview: null,
    lines: [
      ...s.lines,
      {
        who: 'system',
        text: tr('builder.changesAppliedHint', { hint }),
        links: items.map((i) => ({ href: href(i), label: i.name })),
        say: '(A pessoa aplicou a proposta. O catálogo já mostra o resultado.)',
      },
    ],
  };
}
export function withUndone(tr: Translate, s: Session, dropped: Dropped[]): Session {
  const gone =
    dropped.length > 0
      ? tr('builder.theseNoLongerExistAndWere', {
          dropped: dropped.map((d) => droppedText(tr, d)).join('; '),
        })
      : '';
  return {
    ...s,
    lines: [
      // links to what was deleted would lead nowhere
      ...s.lines.map((l) => (l.links ? { ...l, links: [] } : l)),
      {
        who: 'system',
        text: tr('builder.changesUndoneGone', { gone }),
        say: '(A pessoa desfez a última aplicação. O catálogo já mostra o resultado.)',
      },
    ],
  };
}

// ------------------------------------------------------------------ words

export const greetings = (tr: Translate): Record<'list' | BuilderKind, string> => ({
  list: tr('builder.tellMeHowTheBotShould'),
  flow: tr('builder.whatDoYouWantToChange'),
  agent: tr('builder.whatDoYouWantToChange2'),
});
/** A step of a running turn; one this page does not know yet is still work being done. */
export function progressText(tr: Translate, p: Progress): string {
  switch (p.code) {
    case 'writing':
      return tr('builder.writingAgents', { count: p.count ?? 2 });
    case 'joining':
      return tr('builder.joining');
    case 'checking':
      return tr('builder.checking');
    case 'fixing':
      return tr('builder.fixing', { count: p.count ?? 1 });
    case 'rechecking':
      return tr('builder.rechecking');
    default:
      return tr('builder.working');
  }
}

/** Says "does everything" only for the api's own `ok` (104-builder-review criterion 5). */
export function checkText(tr: Translate, c: Check): string {
  switch (c.status) {
    case 'ok':
      return tr('builder.checkedOk');
    case 'open':
      return tr('builder.checkedOpen');
    case 'unconfirmed':
      return tr('builder.checkedUnconfirmed');
    default:
      return tr('builder.checkedSkipped');
  }
}

export const unsavedText = (tr: Translate) => tr('builder.saveYourChangesBeforeUsingThe');
export const noModelText = (tr: Translate, isSuperAdmin: boolean) =>
  isSuperAdmin ? tr('builder.toUseTheBuilderAddAn') : tr('builder.toUseTheBuilderAskThe');

const tooBigText = (tr: Translate) => tr('builder.theRequestIsTooBigTo');
const budgetText = (tr: Translate) => tr('builder.theBuilderHasUsedItsShare');

/** A turn's failure (criterion 5). */
export function turnErrorText(tr: Translate, e: Omit<AiFailure, 'ok'>): string {
  switch (e.code) {
    case 'builder_limit':
      return tooBigText(tr);
    case 'ai_timeout':
      return tr('builder.theProviderTookTooLongTo');
    case 'builder_budget':
    case 'budget_exhausted':
      return builderErrorText(tr, e.code);
    case 'internal':
    case 'not_found':
    case 'forbidden':
    case 'empty_answer':
      return tr('builder.theBuilderCouldntAnswer');
    default:
      return aiFailureText(tr, { ok: false, ...e });
  }
}

/** An api refusal of these routes (criteria 3, 4, 18, 19, 23). */
export function builderErrorText(
  tr: Translate,
  code: string | undefined,
  body: Record<string, unknown> = {},
): string {
  const item = typeof body.item === 'string' && body.item ? `“${body.item}”` : tr('builder.anItem');
  switch (code) {
    case 'builder_rate_limited':
      return tr('builder.tooManyMessagesInARow');
    case 'builder_busy':
      return tr('builder.theBuilderIsAlreadyWorkingOn');
    case 'builder_budget':
      return budgetText(tr);
    case 'builder_stale':
      return tr('builder.itemChangedAfterThisPreviewAsk', { item });
    case 'already_applied':
      return tr('builder.thisProposalHasAlreadyBeenApplied');
    case 'undo_blocked': {
      const names = Array.isArray(body.items) ? body.items.map((n) => `“${String(n)}”`) : [];
      if (names.length === 0) return tr('builder.thisChangeCanNoLongerBe');
      return tr('builder.cantUndoJoinnamesHasChangedOr', {
        joinNames: joinNames(tr, names),
        names: names.length,
      });
    }
    case 'invalid_model':
      return tr('builder.thisModelIsNoLongerAvailable');
    case 'updating':
      return tr('bots.updatingTryAgain');
    case 'invalid_flow': {
      const p = (Array.isArray(body.problems) ? body.problems : [])[0] as Problem | undefined;
      const why = p ? (problemTexts(tr)[p.code] ?? '') : '';
      return tr('builder.itemCantBeSavedLikeThis', {
        item,
        stepId: p?.stepId ? tr('builder.stepStepid', { stepId: p.stepId }) : '',
        why,
      }).trim();
    }
    case 'limit_reached':
      return tr('builder.theWorkspaceHasReachedTheLimit');
    case 'name_taken':
      return tr('builder.anItemNamedItemAlreadyExists', { item });
    case 'invalid_request':
      return tr('builder.theProposalHasAValueThat');
    default:
      return aiErrorText(tr, code, body, 'agent');
  }
}

/** "Undo the last change applied? ..." names what goes and what comes back (criterion 21). */
export function undoQuestion(tr: Translate, items: AppliedItem[]): string {
  const names = (created: boolean) =>
    items
      .filter((i) => i.created === created)
      .map((i) => i.name)
      .join(', ');
  return [
    tr('builder.undoTheLastChangeApplied'),
    names(true) ? tr('builder.theseWillBeDeletedValue', { value: names(true) }) : '',
    names(false) ? tr('builder.theseGoBackToWhatThey', { value: names(false) }) : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export function lastApplyText(tr: Translate, a: LastApply): string {
  const at = dayTimeText(tr, a.at);
  return tr('builder.lastAppliedAtByItems', {
    at,
    by: a.by ? tr('builder.byBy', { by: a.by }) : '',
    items: a.items.map((i) => i.name).join(', '),
  });
}

const STEP_CHANGE = { added: '+', changed: '~', removed: '−' } as const;
const changeWords = (tr: Translate) =>
  ({
    added: tr('builder.new'),
    changed: tr('builder.changed'),
    removed: tr('builder.removed'),
  }) as const;
export const stepTitle = (tr: Translate, s: PreviewStep) =>
  `${STEP_CHANGE[s.change]} ${stepLabels(tr)[s.type]} · ${s.id} (${changeWords(tr)[s.change]})`;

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
export function proposalLight(tr: Translate, item: PreviewItem): Highlight {
  const steps = item.flow?.steps ?? {};
  const nodes = item.steps.filter((s) => s.change !== 'removed' && steps[s.id]).map((s) => s.id);
  const edges = nodes.flatMap((id) => {
    const step = steps[id];
    return step
      ? outputsOf(tr, step).flatMap((o) =>
          o.target && steps[o.target] ? [edgeId(id, o.handle)] : [],
        )
      : [];
  });
  return { kind: 'proposal', nodes, edges };
}

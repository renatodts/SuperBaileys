// The trace of a flow's "Test" (116-flow-test-trace) in words: the lines of the tab, why each step went
// its way, and the box over each block. The api says what happened as codes; nothing here decides it.

import {
  maskSecrets,
  type StepTrace,
  secretsOf,
  type TraceOut,
} from '@superbaileys/bot-engine/trace';
import {
  type Flow,
  httpCallText,
  type SimAi,
  type SimHttpCall,
  type SimResult,
  type SimState,
  stepLabels,
} from './bots';
import { type BlockNames, conditionText } from './canvas';
import { type SimDeal, simDealText } from './deal-step';
import type { Translate } from './i18n';

/** One step that ran, numbered in the order of the test. */
export interface TraceItem {
  n: number;
  step: StepTrace;
  ai?: SimAi;
  call?: SimHttpCall;
  deal?: SimDeal;
  /** Why the AI or the call gave nothing, in words. */
  failed?: string;
  /** It waits for the person who tests. */
  held?: 'choice';
  /** It ran before the flow was edited: no box, its block may be another one now. */
  old?: true;
}
/** What the customer wrote, which starts a turn. */
export interface TraceSaid {
  said: string;
}
export type TraceRow = TraceItem | TraceSaid;

export const isItem = (r: TraceRow): r is TraceItem => 'step' in r;
const itemsOf = (rows: readonly TraceRow[]) => rows.filter(isItem);
/** The AI or a call is being waited for. */
export const isRunning = (i: TraceItem): boolean =>
  i.step.why.code === 'pending' && !i.failed && !i.held;

/** The rows of a test that goes on after the flow was edited. */
export const beforeEdit = (rows: readonly TraceRow[]): TraceRow[] =>
  rows.map((r) => (isItem(r) ? { ...r, old: true } : r));

/** Adds what a turn did; an answer of the AI or of a call completes the step that waited for it. */
export function addTurn(
  rows: readonly TraceRow[],
  r: Pick<SimResult, 'trace' | 'deals'> & { state?: SimState },
  more: { said?: string; ai?: SimAi; call?: SimHttpCall } = {},
): TraceRow[] {
  const next = [...rows];
  if (more.said !== undefined) {
    const secrets = r.state ? secretsOf(r.state.run, r.state.fields) : [];
    next.push({ said: maskSecrets(more.said, secrets) });
  }
  const deals = [...(r.deals ?? [])];
  (r.trace ?? []).forEach((step, i) => {
    const last = next.at(-1);
    const told =
      i === 0 ? { ...(more.ai && { ai: more.ai }), ...(more.call && { call: more.call }) } : {};
    const deal = step.why.code === 'deal' ? deals.shift() : undefined;
    const item = { step, ...told, ...(deal ? { deal } : {}) };
    const waited =
      last &&
      isItem(last) &&
      last.step.why.code === 'pending' &&
      last.step.id === step.id &&
      last.step.flow?.id === step.flow?.id;
    if (waited) {
      const sent = [...last.step.sent, ...step.sent];
      next[next.length - 1] = { ...item, n: last.n, step: { ...step, sent, seen: last.step.seen } };
    } else next.push({ ...item, n: itemsOf(next).length + 1 });
  });
  return next;
}

/** Changes the step the test stopped at, when it is one that was waited for. */
export function onWaiting(
  rows: readonly TraceRow[],
  change: Pick<TraceItem, 'failed' | 'held' | 'ai'>,
): TraceRow[] {
  const last = rows.at(-1);
  if (!last || !isItem(last) || last.step.why.code !== 'pending') return [...rows];
  const { held: _held, failed: _failed, ...item } = last;
  return [...rows.slice(0, -1), { ...item, ...change }];
}

export type TraceTone = 'done' | 'wait' | 'run' | 'bad';
const BAD = new Set([
  'no_option',
  'refused',
  'ai_limit',
  'ai_chain',
  'http_limit',
  'bridge_limit',
  'bridge_broken',
  'loop',
  'message_limit',
]);

export function toneOf(i: TraceItem): TraceTone {
  const { why } = i.step;
  if (i.failed || i.step.unsent || BAD.has(why.code)) return 'bad';
  if (why.code === 'http' && !why.ok) return 'bad';
  if (why.code === 'asked' || why.code === 'loop_wait' || i.held) return 'wait';
  return isRunning(i) ? 'run' : 'done';
}

const tagName = (tr: Translate, names: BlockNames, id: string | undefined) =>
  names.tags[id ?? ''] ?? tr('flow.tagNotFound');
const whatOf = (tr: Translate, source: string, key: string | undefined) =>
  source === 'name' ? tr('common.name') : (key ?? '');
const site = (flow: Flow | null, i: TraceItem): string => {
  const step = i.step.flow ? undefined : flow?.steps[i.step.id];
  return step?.type === 'http' ? (/^https:\/\/([^/?#]+)/i.exec(step.url)?.[1] ?? '') : '';
};

/** What happened at a step, in one line. */
export function traceLine(
  tr: Translate,
  i: TraceItem,
  names: BlockNames,
  flow: Flow | null = null,
): string {
  const { why, type } = i.step;
  if (i.failed) return tr(type === 'http' ? 'trace.whyHttpFailed' : 'trace.lineAiFailed');
  if (i.held === 'choice') return tr('trace.lineYourChoice');
  if (i.step.unsent) return tr('trace.lineUnsent');
  switch (why.code) {
    case 'next':
      return tr('trace.lineSent');
    case 'said_before':
      return tr('trace.lineSaidBefore');
    case 'loop_wait':
      return tr('trace.lineLoopWait');
    case 'ai_chain':
      return tr('trace.lineHalted', { max: why.max });
    case 'asked':
      return tr(type === 'ai' ? 'trace.lineAskedAi' : 'trace.lineAsked');
    case 'pending':
      if (type === 'http') return tr('trace.lineCalling', { site: site(flow, i) });
      return tr(type === 'deal' ? 'trace.lineReading' : 'trace.lineThinking');
    case 'option':
      return tr('trace.lineOption', { option: why.option });
    case 'no_option':
      return tr('trace.lineNoOption', { attempt: why.attempt, max: why.max });
    case 'saved':
      return tr('trace.lineSaved', { key: whatOf(tr, why.to, why.key).toLowerCase() });
    case 'refused':
      return tr('trace.lineRefused', { attempt: why.attempt, max: why.max });
    case 'condition': {
      const answer = tr(why.holds ? 'common.yes' : 'common.no');
      if (why.source === 'tag') {
        const tag = tagName(tr, names, why.key);
        return tr(why.holds ? 'trace.lineHasTag' : 'trace.lineNoTag', { answer, tag });
      }
      const what = whatOf(tr, why.source, why.key).toLowerCase();
      return why.found
        ? tr('trace.lineFound', { answer, what, found: why.found })
        : tr('trace.lineFoundEmpty', { answer, what });
    }
    case 'tag':
      return tr(why.had ? 'trace.lineHadTag' : 'trace.lineTagged', {
        tag: tagName(tr, names, why.tagId),
      });
    case 'end':
      if (type === 'department') return tr('trace.lineDepartment');
      if (type === 'handoff') return tr('trace.lineHandoff');
      return tr(why.resolve ? 'trace.lineResolved' : 'trace.lineEnd');
    case 'ai_reply':
      return tr('trace.lineAiReply');
    case 'ai_route':
      return tr('flow.aiChoseTheRouteRoute', { route: why.route });
    case 'ai_attendant':
      return tr('trace.lineAiAttendant');
    case 'ai_limit':
      return tr('trace.lineAiLimit', { max: why.max });
    case 'http':
      if (!i.call?.ok) return tr(why.ok ? 'trace.whyHttpWorked' : 'trace.whyHttpFailed');
      return i.call.sent
        ? tr('trace.lineHttpOk', { status: i.call.status ?? 'ok' })
        : tr('trace.lineHttpSimulated');
    case 'http_limit':
      return tr('trace.lineHttpLimit');
    case 'deal':
      return i.deal ? `${tr('trace.lineDeal')} ${i.deal.title}` : tr('trace.lineDeal');
    case 'bridge':
      return tr('trace.lineBridge');
    case 'bridge_limit':
      return tr('trace.lineBridgeLimit');
    case 'bridge_broken':
      return tr('trace.lineBridgeBroken');
    case 'keyword':
      return tr('trace.lineKeyword');
    case 'loop':
      return tr('trace.lineLoop', { max: why.max });
    case 'message_limit':
      return tr('trace.lineMessageLimit', { max: why.max });
  }
}

/** Why the step went its way: facts of the run only, one sentence each. */
export function traceWhy(tr: Translate, i: TraceItem, names: BlockNames): string[] {
  const { why, outs, via } = i.step;
  if (i.failed)
    return [
      i.failed,
      tr('trace.whyFailed'),
      ...(i.step.type === 'ai' ? [tr('trace.whyRetry')] : []),
    ];
  switch (why.code) {
    case 'asked':
      return [tr('trace.whyWaits')];
    case 'said_before':
      return [tr('trace.whySaidBefore')];
    case 'loop_wait':
      return [tr('trace.whyLoopWait'), tr('trace.whyWaits')];
    case 'option':
      return [tr('trace.whyOption', { answer: why.answer, option: why.option })];
    case 'no_option':
      return [tr('trace.whyNoOption', { answer: why.answer, max: why.max })];
    case 'saved':
      return [tr('trace.whySaved', { answer: why.answer })];
    case 'refused':
      return [
        why.reason === 'field'
          ? tr('trace.whyRefusedField', { answer: why.answer })
          : tr(why.reason === 'long' ? 'trace.whyRefusedLong' : 'trace.whyRefusedEmpty'),
        tr('trace.whyRefusedTries', { max: why.max }),
      ];
    case 'condition': {
      const { source, op, key, expected } = why;
      const when = {
        source,
        op,
        ...(key ? { key: source === 'tag' ? key : `“${key}”` } : {}),
        ...(expected ? { value: expected } : {}),
      };
      const condition = conditionText(tr, when as Parameters<typeof conditionText>[1], names.tags);
      const way = tr(why.holds ? 'common.yes' : 'common.no');
      const what = whatOf(tr, source, key);
      const found =
        source === 'tag'
          ? tr(why.holds ? 'trace.whyConditionTag' : 'trace.whyConditionNoTag', { way })
          : why.found
            ? tr('trace.whyConditionFound', { what, found: why.found, way })
            : tr('trace.whyConditionEmpty', { what, way });
      return [
        tr('trace.whyCondition', { condition }),
        found,
        ...(source !== 'tag' && op !== 'filled' ? [tr('trace.whyFold')] : []),
      ];
    }
    case 'ai_reply':
      return [tr('trace.whyAiReply')];
    case 'ai_route': {
      const when = outs.find((o) => o.via === via)?.when ?? '';
      return [
        tr('trace.whyAiRoute', { route: why.route, when }),
        ...(why.summary ? [tr('trace.whyAiSummary', { summary: why.summary })] : []),
      ];
    }
    case 'ai_attendant':
      return [
        tr('trace.whyAiAttendant'),
        ...(why.summary ? [tr('trace.whyAiSummary', { summary: why.summary })] : []),
      ];
    case 'ai_limit':
      return [tr('trace.whyAiLimit', { max: why.max })];
    case 'http':
      return [
        i.call
          ? httpCallText(tr, i.call)
          : tr(why.ok ? 'trace.whyHttpWorked' : 'trace.whyHttpFailed'),
      ];
    case 'deal':
      return i.deal ? [simDealText(tr, i.deal)] : [];
    case 'keyword':
      return [tr('trace.whyKeyword', { answer: why.answer, keyword: why.keyword })];
    case 'ai_chain':
    case 'loop':
      return [tr('trace.whyLoop')];
    case 'next':
    case 'tag':
      return [tr('trace.whyOneWay')];
    default:
      return [];
  }
}

const OUT_LABELS = {
  yes: 'common.yes',
  no: 'common.no',
  next: 'flow.next',
  error: 'flow.failed',
  nodecision: 'flow.noDecision',
} as const;

/** An output in words: its label or name, and a route's condition. */
export const outLabel = (tr: Translate, o: TraceOut): string =>
  o.label ?? (o.via in OUT_LABELS ? tr(OUT_LABELS[o.via as keyof typeof OUT_LABELS]) : o.via);

/** The outputs the step did not take, when it had a choice that was made. */
export function otherWays(i: TraceItem): TraceOut[] {
  const { outs, via } = i.step;
  return outs.length > 1 ? outs.filter((o) => o.via !== via) : [];
}

/** A step by its kind and its id, as its block shows it. */
export function stepName(tr: Translate, id: string, type: StepTrace['type'] | undefined): string {
  return type ? `${stepLabels(tr)[type]} · ${id}` : id;
}

/** What the step had when it began: only what has a value. */
export function seenRows(
  tr: Translate,
  i: TraceItem,
  names: BlockNames,
  fieldLabels: Readonly<Record<string, string>>,
): { name: string; value: string }[] {
  const { name, vars, fields, tagIds } = i.step.seen;
  const text = (v: unknown) => (Array.isArray(v) ? v.join(', ') : v == null ? '' : String(v));
  return [
    { name: tr('common.name'), value: name ?? '' },
    ...Object.entries(vars).map(([k, v]) => ({ name: k, value: v })),
    ...Object.entries(fields).map(([k, v]) => ({ name: fieldLabels[k] ?? k, value: text(v) })),
    { name: tr('contacts.tags'), value: tagIds.map((id) => tagName(tr, names, id)).join(', ') },
  ].filter((r) => r.value !== '');
}

export interface TraceBox {
  n: number;
  text: string;
  tone: TraceTone;
}

/** The box over each block of the edited flow: the last thing that happened there. */
export function traceBoxes(
  tr: Translate,
  rows: readonly TraceRow[],
  names: BlockNames,
  flow: Flow,
): Record<string, TraceBox> {
  const boxes: Record<string, TraceBox> = {};
  for (const i of itemsOf(rows)) {
    if (i.old || i.step.flow || !flow.steps[i.step.id]) continue;
    boxes[i.step.id] = { n: i.n, text: traceLine(tr, i, names, flow), tone: toneOf(i) };
  }
  return boxes;
}

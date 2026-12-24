// The "Deal" step (57-flow-deal-step) in words: the canvas block, "Test" and the history.

import type { DealFill, DealStep } from './bots';
import type { Translate } from './i18n';
import { moneyLabel } from './money';
import { dayLabel, type Funnel } from './sales';

/** A deal "Test" would create. */
export interface SimDeal {
  title: string;
  stage: string | null;
  /** The funnel, in a workspace with several (63-sales-pipelines). */
  pipeline?: string;
  valueCents: number | null;
  owner?: string;
  closeOn?: string;
  fields?: { label: string; value: string }[];
  notes: string[];
}

const noteTexts = (tr: Translate): Record<string, string> => ({
  title: tr('flow.noTitleADefaultWasUsed'),
  value: tr('flow.valueNotRecognized'),
  pipeline: tr('flow.pipelineNotFoundTheDefaultWas'),
  stage: tr('flow.stageNotFoundTheFirstOne'),
  ai_empty: tr('flow.theAiDidntFindTheData'),
  ai_limit: tr('flow.aiUsageLimitInThisService'),
  message_limit: tr('flow.messageLimitOfTheService'),
  ai_budget: tr('flow.aiTokenLimit'),
  missing_agent: tr('flow.aiAgentNotFound'),
  owner: tr('flow.dealOwnerLeftOut'),
  closeOn: tr('flow.dealDateLeftOut'),
  no_model: tr('flow.theAiAgentHasNoModel'),
  ai_off: tr('transcription.contactOutOfAi'),
});
/** `field:<label>` of a deal field; the others by their code. */
const noteText = (tr: Translate, n: string) =>
  n.startsWith('field:')
    ? tr('flow.dealFieldLeftOut', { field: n.slice('field:'.length) })
    : (noteTexts(tr)[n] ?? tr('flow.theAiDidntAnswer'));
/** What was left out of a deal; any other code is a failure of the AI call. */
const notesText = (tr: Translate, notes: readonly string[] | undefined): string =>
  notes?.length ? ` (${[...new Set(notes.map((n) => noteText(tr, n)))].join('; ')})` : '';

const skipTexts = (tr: Translate): Record<string, string> => ({
  duplicate: tr('flow.theCustomerAlreadyHasAnOpen'),
  limit: tr('flow.dealLimitOfThisService'),
  no_stage: tr('flow.thePipelineHasNoStages'),
  failed: tr('flow.itCouldntBeSaved'),
});

const place = (
  tr: Translate,
  stage: string | null | undefined,
  valueCents: number | null | undefined,
  pipeline: string | undefined,
) =>
  `${stage ? tr('flow.inTheStageStagePipeline', { stage, pipeline: pipeline ? tr('flow.ofThePipelinePipeline', { pipeline }) : '' }) : ''}${
    valueCents === null || valueCents === undefined ? '' : `, ${moneyLabel(tr, valueCents)}`
  }`;

/** The owner, the date and the fields a deal is born with, after its place. */
const dataText = (
  tr: Translate,
  d: { owner?: string; closeOn?: string },
  fields: readonly string[] | undefined,
) =>
  [
    d.owner ? tr('flow.dealWithOwner', { owner: d.owner }) : '',
    d.closeOn ? tr('flow.dealWithDate', { date: dayLabel(tr, d.closeOn) }) : '',
    fields?.length ? tr('flow.dealWithFields', { fields: fields.join(', ') }) : '',
  ].join('');

/** "Would create the deal Fone X2 in the stage New, R$ 349.90" (criterion 13). */
export const simDealText = (tr: Translate, d: SimDeal): string =>
  tr('flow.wouldCreateTheDealDPlace', {
    d: d.title,
    place: `${place(tr, d.stage, d.valueCents, d.pipeline)}${dataText(
      tr,
      d,
      d.fields?.map((f) => `${f.label} ${f.value}`),
    )}`,
    notes: notesText(tr, d.notes),
  });

/** The history line of a deal step (criterion 12), after the bot's name. */
export function dealEventText(
  tr: Translate,
  e: {
    title?: string;
    stage?: string;
    pipeline?: string;
    valueCents?: number;
    owner?: string;
    closeOn?: string;
    fields?: string[];
    skipped?: string;
    notes?: string[];
  },
): string {
  if (e.skipped) {
    return tr('flow.didntCreateTheDealESkiptext', {
      e: e.title ?? '',
      skiptext: skipTexts(tr)[e.skipped] ?? skipTexts(tr).failed,
      notes: notesText(tr, e.notes),
    });
  }
  return tr('flow.createdTheDealEPlaceNotes', {
    e: e.title ?? '',
    place: `${place(tr, e.stage, e.valueCents, e.pipeline)}${dataText(tr, e, e.fields)}`,
    notes: notesText(tr, e.notes),
  });
}

const isAi = (f: { from: string } | undefined) => f?.from === 'ai';
/** Whether a field is left to the AI: only then the step needs an agent (criterion 2). */
export const dealUsesAi = (s: DealStep): boolean =>
  [s.title, s.value, s.stage, s.owner, s.closeOn, ...(s.fields ?? []).map((f) => f.fill)].some(
    isAi,
  );

export const blankFill = (from: string): DealFill =>
  from === 'ai' ? { from: 'ai' } : { from: 'text', text: '' };

const funnelOf = (stageId: string, funnels: Funnel[]) =>
  funnels.find((p) => p.stages.some((s) => s.id === stageId));

/** The funnel of a step: the one named, else its picked stage's; '' = the default (63 criterion 16). */
export const dealFunnel = (s: DealStep, funnels: Funnel[]): string =>
  s.pipelineId || (s.stage?.from === 'stage' ? funnelOf(s.stage.id, funnels)?.id : '') || '';

/** Another funnel: a stage picked in the old one leaves, a written one is looked up in the new. */
export function withFunnel(s: DealStep, id: string): DealStep {
  const { pipelineId: _old, stage, ...rest } = s;
  return {
    ...rest,
    ...(stage && stage.from !== 'stage' ? { stage } : {}),
    ...(id ? { pipelineId: id } : {}),
  };
}

/**
 * Another stage: '' (the first), '$text', '$ai' or a stage's id. A picked stage says its own funnel;
 * leaving it keeps the step in that funnel, unless it is the default, which the step goes on following.
 */
export function withStage(s: DealStep, v: string, funnels: Funnel[]): DealStep {
  const { stage: was, pipelineId, ...rest } = s;
  if (v && !v.startsWith('$')) {
    const own = funnels.length > 1 && pipelineId ? funnelOf(v, funnels)?.id : undefined;
    return { ...rest, ...(own ? { pipelineId: own } : {}), stage: { from: 'stage', id: v } };
  }
  const left = was?.from === 'stage' ? funnelOf(was.id, funnels) : undefined;
  const keep = pipelineId || (left && !left.isDefault ? left.id : '');
  return {
    ...rest,
    ...(keep ? { pipelineId: keep } : {}),
    ...(v ? { stage: blankFill(v.slice(1)) } : {}),
  };
}

/** The step as it is sent: blank optional fields and an agent nobody uses leave (criterion 2). */
export function cleanDeal(s: DealStep): DealStep {
  const fill = (f: DealFill): DealFill =>
    f.from === 'text'
      ? { from: 'text', text: f.text.trim() }
      : { from: 'ai', ...(f.about?.trim() ? { about: f.about.trim() } : {}) };
  const blank = (f: { from: string; text?: string } | undefined) =>
    !f || (f.from === 'text' && !(f.text ?? '').trim());
  const { value, stage, owner, closeOn, fields, pipelineId, agentId, next, ...rest } = s;
  // a deal field with nothing in it is one the person gave up on
  const filled = (fields ?? []).filter((f) => !blank(f.fill));
  return {
    ...rest,
    title: fill(s.title),
    ...(value && !blank(value) ? { value: fill(value) } : {}),
    ...(stage && !blank(stage) ? { stage: stage.from === 'stage' ? stage : fill(stage) } : {}),
    ...(owner && !blank(owner) ? { owner: owner.from === 'user' ? owner : fill(owner) } : {}),
    ...(closeOn && !blank(closeOn)
      ? { closeOn: closeOn.from === 'days' ? closeOn : fill(closeOn) }
      : {}),
    ...(filled.length > 0
      ? { fields: filled.map((f) => ({ key: f.key, fill: fill(f.fill) })) }
      : {}),
    ...(pipelineId ? { pipelineId } : {}),
    ...(agentId && dealUsesAi(s) ? { agentId } : {}),
    ...(next ? { next } : {}),
  };
}

/**
 * The block's line: title, funnel and stage (criterion 1). A picked stage already names its funnel;
 * the only funnel has a blank name in `pipelines`, and none is there before the list arrives.
 */
export function dealPreview(
  tr: Translate,
  s: DealStep,
  stages: Record<string, string>,
  pipelines: Record<string, string>,
): string {
  const show = (f: DealFill, what: string) =>
    f.from === 'ai' ? tr('flow.whatByAi', { what }) : f.text.trim();
  const stage = !s.stage
    ? ''
    : s.stage.from === 'stage'
      ? (stages[s.stage.id] ?? tr('flow.stageNotFound'))
      : show(s.stage, tr('flow.stage'));
  const pipeline =
    s.pipelineId && s.stage?.from !== 'stage' && Object.keys(pipelines).length > 0
      ? (pipelines[s.pipelineId] ?? tr('flow.pipelineNotFound'))
      : '';
  return [show(s.title, tr('common.title')), pipeline, stage].filter(Boolean).join(' · ');
}

'use client';

import Link from 'next/link';
import type { DealFill, DealStep, Step } from '../../../lib/bots';
import { blankFill, dealFunnel, dealUsesAi, withFunnel, withStage } from '../../../lib/deal-step';
import type { Translate } from '../../../lib/i18n';
import type { Funnel } from '../../../lib/sales';
import { useT } from '../../i18n';
import { StageOptions } from '../../sales/funnels';
import { Hint } from '../../ui';
import type { Choice } from './ai-step';

const writtenText = (tr: Translate) => tr('flow.textOrVariable');
const byAi = (tr: Translate) => tr('flow.aiFillsInFromTheConversation');

/** What a filled field shows under its "Como preencher": the text, or a hint for the AI. */
function FillInput({
  id,
  name,
  fill,
  placeholder,
  onChange,
}: {
  id: string;
  name: string;
  fill: DealFill;
  placeholder: string;
  onChange: (f: DealFill) => void;
}) {
  const tr = useT();
  return fill.from === 'text' ? (
    <label>
      {name}
      <input
        value={fill.text}
        maxLength={500}
        placeholder={placeholder}
        onChange={(e) => onChange({ from: 'text', text: e.target.value })}
      />
    </label>
  ) : (
    <label>
      {tr('flow.nameInstructionForTheAi', { name })}
      <input
        aria-describedby={id}
        value={fill.about ?? ''}
        maxLength={200}
        onChange={(e) => onChange({ from: 'ai', about: e.target.value })}
      />
      <Hint id={id}>{tr('common.optional')}</Hint>
    </label>
  );
}

/** "Negócio" (57-flow-deal-step criterion 2), without its "Vai para" field. */
export function DealStepFields({
  step,
  funnels,
  aiAgents,
  onChange,
}: {
  step: DealStep;
  funnels: Funnel[];
  aiAgents: Choice[];
  onChange: (s: Step) => void;
}) {
  const tr = useT();
  const { value, stage } = step;
  const picked = stage?.from === 'stage' ? stage.id : '';
  // 63-sales-pipelines criteria 15, 16; every company has a funnel, so none means not read yet
  const loaded = funnels.length > 0;
  const several = funnels.length > 1;
  const pipelineId = dealFunnel(step, funnels);
  const known = funnels.some((p) => p.id === pipelineId);
  const shown = known
    ? funnels.filter((p) => p.id === pipelineId)
    : funnels.filter((p) => p.isDefault || !several);
  const setStage = (v: string) => onChange(withStage(step, v, funnels));
  function setValue(v: string) {
    const { value: _old, ...rest } = step;
    onChange(v ? { ...rest, value: blankFill(v) } : rest);
  }
  return (
    <>
      <p className="muted wide">{tr('flow.createsADealForTheCustomer')}</p>
      <label>
        {tr('flow.howToFillInTheTitle')}
        <select
          value={step.title.from}
          onChange={(e) => onChange({ ...step, title: blankFill(e.target.value) })}
        >
          <option value="text">{writtenText(tr)}</option>
          <option value="ai">{byAi(tr)}</option>
        </select>
      </label>
      <FillInput
        id="deal-title-help"
        name={tr('flow.dealTitle')}
        fill={step.title}
        placeholder={tr('flow.orderFromNome')}
        onChange={(title) => onChange({ ...step, title })}
      />
      <label>
        {tr('flow.howToFillInTheValue')}
        <select value={value?.from ?? ''} onChange={(e) => setValue(e.target.value)}>
          <option value="">{tr('flow.noValue')}</option>
          <option value="text">{writtenText(tr)}</option>
          <option value="ai">{byAi(tr)}</option>
        </select>
      </label>
      {value && (
        <FillInput
          id="deal-fill-value-help"
          name={tr('flow.dealValue')}
          fill={value}
          placeholder={tr('flow.n34990OrTotal')}
          onChange={(v) => onChange({ ...step, value: v })}
        />
      )}
      {(several || (loaded && step.pipelineId && !known)) && (
        <label>
          {tr('flow.pipeline')}
          <select value={pipelineId} onChange={(e) => onChange(withFunnel(step, e.target.value))}>
            <option value="">{tr('flow.defaultPipeline')}</option>
            {pipelineId && !known && (
              <option value={pipelineId}>{tr('flow.pipelineNotFound')}</option>
            )}
            {funnels.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        {tr('flow.pipelineStage')}
        <select
          disabled={!loaded}
          value={!stage ? '' : stage.from === 'stage' ? stage.id : `$${stage.from}`}
          onChange={(e) => setStage(e.target.value)}
        >
          <option value="">{tr('flow.firstStage')}</option>
          <StageOptions
            funnels={shown}
            current={
              picked
                ? { id: picked, name: loaded ? tr('flow.stageNotFound') : tr('flow.chosenStage') }
                : undefined
            }
          />
          <option value="$text">{writtenText(tr)}</option>
          <option value="$ai">{byAi(tr)}</option>
        </select>
      </label>
      {stage && stage.from !== 'stage' && (
        <FillInput
          id="deal-stage-help"
          name={tr('flow.dealStageName')}
          fill={stage}
          placeholder={tr('flow.stage2')}
          onChange={(s) => onChange({ ...step, stage: s })}
        />
      )}
      {dealUsesAi(step) &&
        (aiAgents.length === 0 ? (
          <p className="muted">
            {tr('flow.noAiAgentInThisCompany')} <Link href="/bots/ai">{tr('common.aiAgents')}</Link>
            .
          </p>
        ) : (
          <label>
            {tr('flow.aiAgent')}
            <select
              value={step.agentId ?? ''}
              onChange={(e) => onChange({ ...step, agentId: e.target.value })}
            >
              <option value="">{tr('flow.choose')}</option>
              {aiAgents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
        ))}
    </>
  );
}

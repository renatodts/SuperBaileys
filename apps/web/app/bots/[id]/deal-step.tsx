'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { DealFill, DealStep, Step } from '../../../lib/bots';
import type { FieldDef } from '../../../lib/crm';
import { blankFill, dealFunnel, dealUsesAi, withFunnel, withStage } from '../../../lib/deal-step';
import type { Translate } from '../../../lib/i18n';
import type { Funnel } from '../../../lib/sales';
import { STORED } from '../../../lib/server-text';
import type { StepVariables } from '../../../lib/variables';
import { useT } from '../../i18n';
import { StageOptions } from '../../sales/funnels';
import { Hint } from '../../ui';
import { VariableField } from '../../variable-field';
import type { Choice } from './ai-step';

const writtenText = (tr: Translate) => tr('flow.textOrVariable');
const byAi = (tr: Translate) => tr('flow.aiFillsInFromTheConversation');

/** What a filled field shows under its "How to fill in ...": the text, or a hint for the AI. */
function FillInput({
  id,
  name,
  fill,
  placeholder,
  variables,
  onChange,
}: {
  id: string;
  name: string;
  fill: DealFill;
  placeholder: string;
  variables: StepVariables;
  onChange: (f: DealFill) => void;
}) {
  const tr = useT();
  return fill.from === 'text' ? (
    <VariableField
      label={name}
      value={fill.text}
      maxLength={500}
      placeholder={placeholder}
      variables={variables}
      onChange={(text) => onChange({ from: 'text', text })}
    />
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

/** One deal field of the block: a choice of its list, a text, or left to the AI. */
function DealFieldFill({
  def,
  fieldKey,
  loaded,
  fill,
  variables,
  onChange,
  onRemove,
}: {
  def: FieldDef | undefined;
  fieldKey: string;
  loaded: boolean;
  fill: DealFill;
  variables: StepVariables;
  onChange: (f: DealFill) => void;
  onRemove: () => void;
}) {
  const tr = useT();
  const field = def?.label ?? (loaded ? tr('flow.dealFieldGone') : fieldKey);
  // a yes or no is stored as these two words in any language
  const options = !def ? [] : def.type === 'boolean' ? [STORED.yes, STORED.no] : def.options;
  const text = fill.from === 'text' ? fill.text : '';
  // typing a text that happens to be a choice does not swap the input under the person
  const [typing, setTyping] = useState(text !== '' && !options.includes(text));
  const written = typing || options.length === 0;
  const way = fill.from === 'ai' ? '$ai' : written ? '$text' : text ? `=${text}` : '';
  function pick(v: string) {
    setTyping(v === '$text');
    onChange(v.startsWith('=') ? { from: 'text', text: v.slice(1) } : blankFill(v.slice(1)));
  }
  return (
    <>
      <div className="deal-field">
        <label>
          {field}
          <select value={way} onChange={(e) => pick(e.target.value)}>
            {way === '' && <option value="">{tr('flow.choose')}</option>}
            {options.map((o) => (
              <option key={o} value={`=${o}`}>
                {o}
              </option>
            ))}
            <option value="$text">{writtenText(tr)}</option>
            <option value="$ai">{byAi(tr)}</option>
          </select>
        </label>
        <button
          type="button"
          className="icon-button"
          aria-label={tr('flow.dealFieldRemove', { field })}
          onClick={onRemove}
        >
          ×
        </button>
      </div>
      {(way === '$text' || way === '$ai') && (
        <FillInput
          id={`deal-field-${fieldKey}-help`}
          name={tr('flow.dealFieldValue', { field })}
          fill={fill}
          placeholder=""
          variables={variables}
          onChange={onChange}
        />
      )}
    </>
  );
}

/** "Deal" (57-flow-deal-step criterion 2), without its "Goes to" field. */
export function DealStepFields({
  step,
  funnels,
  people,
  dealFields,
  aiAgents,
  variables,
  onChange,
}: {
  step: DealStep;
  funnels: Funnel[];
  /** Who may own a deal and the workspace's deal fields; null = not read. */
  people: Choice[] | null;
  dealFields: FieldDef[] | null;
  /** Null while they are not known. */
  aiAgents: Choice[] | null;
  variables: StepVariables;
  onChange: (s: Step) => void;
}) {
  const tr = useT();
  const { value, stage } = step;
  const picked = stage?.from === 'stage' ? stage.id : '';
  // 63-sales-pipelines criteria 15, 16; every workspace has a funnel, so none means not read yet
  const loaded = funnels.length > 0;
  const several = funnels.length > 1;
  const pipelineId = dealFunnel(step, funnels);
  const known = funnels.some((p) => p.id === pipelineId);
  const shown = known
    ? funnels.filter((p) => p.id === pipelineId)
    : funnels.filter((p) => p.isDefault || !several);
  const { owner, closeOn } = step;
  const fields = step.fields ?? [];
  const free = (dealFields ?? []).filter((d) => !fields.some((f) => f.key === d.key));
  const setFields = (list: NonNullable<DealStep['fields']>) => {
    const { fields: _old, ...rest } = step;
    onChange(list.length > 0 ? { ...rest, fields: list } : rest);
  };
  function setOwner(v: string) {
    const { owner: _old, ...rest } = step;
    if (!v) onChange(rest);
    else if (v.startsWith('$')) onChange({ ...rest, owner: blankFill(v.slice(1)) });
    else onChange({ ...rest, owner: { from: 'user', id: v } });
  }
  function setCloseOn(v: string) {
    const { closeOn: _old, ...rest } = step;
    if (!v) onChange(rest);
    else onChange({ ...rest, closeOn: v === 'days' ? { from: 'days', days: 7 } : blankFill(v) });
  }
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
        variables={variables}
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
          variables={variables}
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
          variables={variables}
          onChange={(s) => onChange({ ...step, stage: s })}
        />
      )}
      <label>
        {tr('flow.dealOwner')}
        <select
          value={!owner ? '' : owner.from === 'user' ? owner.id : `$${owner.from}`}
          onChange={(e) => setOwner(e.target.value)}
        >
          <option value="">{tr('flow.dealNobody')}</option>
          {owner?.from === 'user' && !people?.some((p) => p.id === owner.id) && (
            <option value={owner.id}>
              {people ? tr('flow.dealPersonGone') : tr('flow.dealChosenPerson')}
            </option>
          )}
          {(people ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          <option value="$text">{writtenText(tr)}</option>
          <option value="$ai">{byAi(tr)}</option>
        </select>
      </label>
      {owner && owner.from !== 'user' && (
        <FillInput
          id="deal-owner-help"
          name={tr('flow.dealOwnerName')}
          fill={owner}
          placeholder={tr('flow.dealOwnerExample')}
          variables={variables}
          onChange={(o) => onChange({ ...step, owner: o })}
        />
      )}
      <label>
        {tr('flow.dealCloseOn')}
        <select value={closeOn?.from ?? ''} onChange={(e) => setCloseOn(e.target.value)}>
          <option value="">{tr('flow.dealNoDate')}</option>
          <option value="days">{tr('flow.dealInDays')}</option>
          <option value="text">{writtenText(tr)}</option>
          <option value="ai">{byAi(tr)}</option>
        </select>
      </label>
      {closeOn?.from === 'days' && (
        <label>
          {tr('flow.dealDays')}
          <input
            type="number"
            min={0}
            max={3650}
            value={closeOn.days}
            onChange={(e) =>
              onChange({ ...step, closeOn: { from: 'days', days: Number(e.target.value) } })
            }
          />
        </label>
      )}
      {closeOn && closeOn.from !== 'days' && (
        <FillInput
          id="deal-close-on-help"
          name={tr('flow.dealDate')}
          fill={closeOn}
          placeholder={tr('flow.dealDateExample')}
          variables={variables}
          onChange={(d) => onChange({ ...step, closeOn: d })}
        />
      )}
      {fields.map((f, i) => (
        <DealFieldFill
          // the list decides how a value is shown: read again when it arrives
          key={`${f.key} ${dealFields !== null}`}
          fieldKey={f.key}
          def={dealFields?.find((d) => d.key === f.key)}
          loaded={dealFields !== null}
          fill={f.fill}
          variables={variables}
          onChange={(fill) => setFields(fields.map((x, k) => (k === i ? { ...x, fill } : x)))}
          onRemove={() => setFields(fields.filter((_, k) => k !== i))}
        />
      ))}
      {free.length > 0 && fields.length < 50 && (
        <label>
          {tr('flow.dealFieldAdd')}
          <select
            value=""
            onChange={(e) =>
              setFields([...fields, { key: e.target.value, fill: blankFill('text') }])
            }
          >
            <option value="">{tr('flow.choose')}</option>
            {free.map((d) => (
              <option key={d.key} value={d.key}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {dealUsesAi(step) &&
        (aiAgents?.length === 0 ? (
          <p className="muted">
            {tr('flow.noAiAgentInThisWorkspace')}{' '}
            <Link href="/bots/ai">{tr('common.aiAgents')}</Link>.
          </p>
        ) : (
          <label>
            {tr('flow.aiAgent')}
            <select
              value={step.agentId ?? ''}
              onChange={(e) => onChange({ ...step, agentId: e.target.value })}
            >
              <option value="">{tr('flow.choose')}</option>
              {aiAgents?.map((a) => (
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

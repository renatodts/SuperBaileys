'use client';

import { Fields, Switch } from '@superbaileys/ui';
import {
  blankStep,
  type Problem,
  problemTexts,
  type Step,
  type StepType,
  stepLabels,
} from '../../../lib/bots';
import { lacksAgent } from '../../../lib/canvas';
import type { Credential } from '../../../lib/credentials';
import type { FieldDef, TagDef } from '../../../lib/crm';
import type { Funnel } from '../../../lib/sales';
import type { StepVariables } from '../../../lib/variables';
import { useT } from '../../i18n';
import { Hint } from '../../ui';
import { NoVariables, VariableField } from '../../variable-field';
import { Icon } from '../../visual';
import { AiStepFields, BridgeFields, type Choice, DepartmentSelect } from './ai-step';
import { DealStepFields } from './deal-step';
import { HttpStepFields } from './http-step';

function NextSelect({
  label,
  value,
  ids,
  self,
  optional,
  empty,
  onChange,
}: {
  label: string;
  value: string | undefined;
  ids: string[];
  self: string;
  optional?: boolean;
  /** What an optional link left empty does. */
  empty?: string;
  onChange: (v: string) => void;
}) {
  const tr = useT();
  return (
    <label>
      {label}
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">
          {optional ? (empty ?? tr('flow.endOfTheFlowAttendantTakes')) : tr('flow.chooseAStep')}
        </option>
        {ids
          .filter((i) => i !== self)
          .map((i) => (
            <option key={i} value={i}>
              {i}
            </option>
          ))}
      </select>
    </label>
  );
}

/**
 * The fields of one step (11-bot, 16-ai-step), shown in the canvas side panel (49-flow-canvas
 * criterion 8): the same controls the step cards had.
 */
export function StepFields({
  id,
  step,
  isStart,
  unreachable,
  endless,
  ids,
  tags,
  fields,
  aiAgents,
  flows,
  credentials,
  funnels,
  people,
  dealFields,
  departments,
  maxMessages,
  problems,
  variables,
  onChange,
  onStart,
  readOnly,
}: {
  id: string;
  step: Step;
  isStart: boolean;
  unreachable: boolean;
  endless: boolean;
  ids: string[];
  tags: TagDef[];
  fields: FieldDef[];
  /** Null while they are not known. */
  aiAgents: Choice[] | null;
  flows: Choice[];
  credentials: Pick<Credential, 'id' | 'name' | 'host'>[];
  funnels: Funnel[];
  people: Choice[] | null;
  dealFields: FieldDef[] | null;
  departments: Choice[];
  maxMessages: number;
  problems: Problem[];
  /** What this step's texts can use (96-flow-variables). */
  variables: StepVariables;
  onChange: (s: Step) => void;
  onStart: () => void;
  readOnly?: boolean;
}) {
  const tr = useT();
  const { service } = variables;
  // with no AI agent to choose, the field itself says to create one
  const shown: Problem[] = lacksAgent(step)
    ? [
        ...problems.filter((p) => p.code !== 'missing_agent'),
        ...(aiAgents?.length !== 0 ? [{ stepId: id, code: 'missing_agent' }] : []),
      ]
    : problems;
  const key = step.type === 'condition' ? step.when.key : undefined;
  const text = (
    label: string,
    value: string | undefined,
    required: boolean,
    set: (v: string) => void,
  ) => (
    <VariableField
      // another block is another field, with its own list and scroll
      key={`${id} ${label}`}
      className="wide"
      label={label}
      rows={3}
      maxLength={4096}
      value={value ?? ''}
      required={required}
      variables={variables}
      hint={required ? undefined : tr('common.optional')}
      onChange={set}
    />
  );
  return (
    <fieldset className="step-fields" disabled={readOnly}>
      <legend className="sr">{tr('flow.stepId', { id })}</legend>
      <header>
        {isStart ? (
          <span className="badge">{tr('flow.start2')}</span>
        ) : (
          <button type="button" onClick={onStart}>
            {tr('flow.startHere')}
          </button>
        )}
      </header>
      {unreachable && (
        <p className="step-warn" role="status">
          {tr('flow.noBlockLeadsToThisOne')}
        </p>
      )}
      {endless && (
        <p className="step-warn" role="status">
          {tr('flow.loopMayNotWaitHelp')}
        </p>
      )}
      {shown.map((p) => (
        <p key={p.code} className="error">
          {problemTexts(tr)[p.code] ?? p.code}
        </p>
      ))}
      <Fields>
        <label className="wide">
          {tr('flow.stepType')}
          <select
            value={step.type}
            onChange={(e) => onChange(blankStep(e.target.value as StepType, step))}
          >
            {(Object.keys(stepLabels(tr)) as StepType[]).map((t) => (
              <option key={t} value={t}>
                {stepLabels(tr)[t]}
              </option>
            ))}
          </select>
        </label>
        {step.type === 'message' && (
          <>
            {text(tr('common.text'), step.text, true, (v) => onChange({ ...step, text: v }))}
            <NextSelect
              label={tr('flow.goesTo')}
              value={step.next}
              ids={ids}
              self={id}
              optional
              onChange={(v) => onChange({ ...step, next: v })}
            />
          </>
        )}
        {step.type === 'menu' && (
          <>
            {text(tr('flow.menuQuestion'), step.text, true, (v) => onChange({ ...step, text: v }))}
            <div className="wide options">
              {step.options.map((o, i) => (
                <div className="option" key={`${id}-${i.toString()}`}>
                  <span className="muted">{i + 1}.</span>
                  <input
                    aria-label={tr('flow.optionI', { i: i + 1 })}
                    value={o.label}
                    maxLength={60}
                    placeholder={tr('flow.optionText')}
                    onChange={(e) =>
                      onChange({
                        ...step,
                        options: step.options.map((x, j) =>
                          j === i ? { ...x, label: e.target.value } : x,
                        ),
                      })
                    }
                  />
                  <button
                    type="button"
                    className="option-remove"
                    aria-label={tr('flow.removeOption')}
                    title={tr('flow.removeOption')}
                    disabled={step.options.length <= 1}
                    onClick={() =>
                      onChange({ ...step, options: step.options.filter((_, j) => j !== i) })
                    }
                  >
                    <Icon name="close" size={16} />
                  </button>
                  <NextSelect
                    label={tr('flow.goesTo')}
                    value={o.next}
                    ids={ids}
                    self={id}
                    onChange={(v) =>
                      onChange({
                        ...step,
                        options: step.options.map((x, j) => (j === i ? { ...x, next: v } : x)),
                      })
                    }
                  />
                  <NoVariables text={o.label} />
                </div>
              ))}
              {step.options.length < 10 && (
                <button
                  type="button"
                  onClick={() =>
                    onChange({ ...step, options: [...step.options, { label: '', next: '' }] })
                  }
                >
                  {tr('flow.addOption')}
                </button>
              )}
            </div>
            {text(tr('flow.answerWhenTheCustomerPicksA'), step.invalid, false, (v) =>
              onChange({ ...step, invalid: v }),
            )}
          </>
        )}
        {step.type === 'question' && (
          <>
            {text(tr('common.question'), step.text, true, (v) => onChange({ ...step, text: v }))}
            <label>
              {tr('flow.saveTheAnswerIn')}
              <select
                value={
                  step.save.to === 'field'
                    ? `field:${step.save.key}`
                    : step.save.to === 'var'
                      ? 'var'
                      : 'name'
                }
                onChange={(e) => {
                  const v = e.target.value;
                  onChange({
                    ...step,
                    save:
                      v === 'name'
                        ? { to: 'name' }
                        : v === 'var'
                          ? { to: 'var', name: 'resposta' }
                          : { to: 'field', key: v.slice(6) },
                  });
                }}
              >
                <option value="name">{tr('flow.contactsName')}</option>
                {fields.map((f) => (
                  <option key={f.key} value={`field:${f.key}`}>
                    {tr('flow.fieldF', { f: f.label })}
                  </option>
                ))}
                <option value="var">{tr('flow.serviceVariable')}</option>
              </select>
            </label>
            {step.save.to === 'var' && (
              <label>
                {tr('flow.variableName')}
                <input
                  aria-describedby={`${id}-var-help`}
                  value={step.save.name}
                  maxLength={40}
                  pattern="[a-z][a-z0-9_]*"
                  onChange={(e) =>
                    onChange({ ...step, save: { to: 'var', name: e.target.value.toLowerCase() } })
                  }
                />
                <Hint id={`${id}-var-help`}>{tr('flow.useVariableNameInTheTexts')} </Hint>
              </label>
            )}
            <NextSelect
              label={tr('flow.goesTo')}
              value={step.next}
              ids={ids}
              self={id}
              optional
              onChange={(v) => onChange({ ...step, next: v })}
            />
          </>
        )}
        {step.type === 'condition' && (
          <>
            <label>
              {tr('flow.check')}
              <select
                value={step.when.source}
                onChange={(e) => {
                  const source = e.target.value as 'var' | 'field' | 'name' | 'tag';
                  onChange({
                    ...step,
                    when: {
                      source,
                      key: '',
                      op: source === 'tag' ? 'has_tag' : 'equals',
                      value: '',
                    },
                  });
                }}
              >
                <option value="var">{tr('flow.variable')}</option>
                <option value="field">{tr('flow.contactField')}</option>
                <option value="name">{tr('flow.contactsName')}</option>
                <option value="tag">{tr('flow.contactTag')}</option>
              </select>
            </label>
            {step.when.source === 'var' && (
              <label>
                {tr('flow.variable')}
                <select
                  value={step.when.key ?? ''}
                  onChange={(e) =>
                    onChange({ ...step, when: { ...step.when, key: e.target.value } })
                  }
                >
                  <option value="">{tr('flow.chooseVariable')}</option>
                  {key && !service.some((v) => v.name === key) && (
                    <option value={key}>
                      {variables.known && !variables.run?.has(key)
                        ? tr('flow.variableGone', { name: key })
                        : key}
                    </option>
                  )}
                  {service.map((v) => (
                    <option key={v.name} value={v.name}>
                      {v.name} · {v.source}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {step.when.source === 'field' && (
              <label>
                {tr('flow.field')}
                <select
                  value={step.when.key ?? ''}
                  onChange={(e) =>
                    onChange({ ...step, when: { ...step.when, key: e.target.value } })
                  }
                >
                  <option value="">{tr('flow.choose')}</option>
                  {fields.map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {step.when.source === 'tag' ? (
              <label>
                {tr('flow.hasTheTag')}
                <select
                  value={step.when.key ?? ''}
                  onChange={(e) =>
                    onChange({
                      ...step,
                      when: { ...step.when, key: e.target.value, op: 'has_tag' },
                    })
                  }
                >
                  <option value="">{tr('flow.choose')}</option>
                  {tags.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <>
                <label>
                  {tr('flow.rule')}
                  <select
                    value={step.when.op}
                    onChange={(e) =>
                      onChange({
                        ...step,
                        when: {
                          ...step.when,
                          op: e.target.value as 'equals' | 'contains' | 'filled',
                        },
                      })
                    }
                  >
                    <option value="equals">{tr('flow.isEqualTo')}</option>
                    <option value="contains">{tr('flow.contains')}</option>
                    <option value="filled">{tr('flow.isFilledIn')}</option>
                  </select>
                </label>
                {step.when.op !== 'filled' && (
                  <label>
                    {tr('common.value')}
                    <input
                      value={step.when.value ?? ''}
                      maxLength={200}
                      onChange={(e) =>
                        onChange({ ...step, when: { ...step.when, value: e.target.value } })
                      }
                    />
                    <NoVariables text={step.when.value ?? ''} />
                  </label>
                )}
              </>
            )}
            <NextSelect
              label={tr('flow.ifYesGoesTo')}
              value={step.yes}
              ids={ids}
              self={id}
              onChange={(v) => onChange({ ...step, yes: v })}
            />
            <NextSelect
              label={tr('flow.ifNoGoesTo')}
              value={step.no}
              ids={ids}
              self={id}
              onChange={(v) => onChange({ ...step, no: v })}
            />
          </>
        )}
        {step.type === 'tag' && (
          <>
            <label>
              {tr('flow.addTheTag')}
              <select
                value={step.tagId}
                onChange={(e) => onChange({ ...step, tagId: e.target.value })}
              >
                <option value="">{tr('flow.choose')}</option>
                {tags.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <NextSelect
              label={tr('flow.goesTo')}
              value={step.next}
              ids={ids}
              self={id}
              optional
              onChange={(v) => onChange({ ...step, next: v })}
            />
          </>
        )}
        {step.type === 'ai' && (
          <AiStepFields
            id={id}
            step={step}
            ids={ids}
            aiAgents={aiAgents}
            departments={departments}
            maxMessages={maxMessages}
            variables={variables}
            onChange={onChange}
          />
        )}
        {step.type === 'bridge' && <BridgeFields step={step} flows={flows} onChange={onChange} />}
        {step.type === 'http' && (
          <>
            <HttpStepFields
              step={step}
              credentials={credentials}
              variables={variables}
              onChange={onChange}
            />
            <NextSelect
              label={tr('flow.succeededGoesTo')}
              value={step.next}
              ids={ids}
              self={id}
              optional
              onChange={(v) => onChange({ ...step, next: v })}
            />
            <NextSelect
              label={tr('flow.failedGoesTo')}
              value={step.error}
              ids={ids}
              self={id}
              optional
              empty={tr('flow.attendantTakesOver')}
              onChange={(v) => onChange({ ...step, error: v })}
            />
          </>
        )}
        {step.type === 'deal' && (
          <>
            <DealStepFields
              step={step}
              funnels={funnels}
              people={people}
              dealFields={dealFields}
              aiAgents={aiAgents}
              variables={variables}
              onChange={onChange}
            />
            <NextSelect
              label={tr('flow.goesTo')}
              value={step.next}
              ids={ids}
              self={id}
              optional
              onChange={(v) => onChange({ ...step, next: v })}
            />
          </>
        )}
        {step.type === 'handoff' &&
          text(tr('flow.messageBeforeTransferring'), step.text, false, (v) =>
            onChange({ ...step, text: v }),
          )}
        {step.type === 'department' && (
          <>
            <DepartmentSelect
              id={id}
              label={tr('common.department')}
              value={step.departmentId}
              departments={departments}
              empty={tr('flow.choose')}
              hint={tr('flow.ifNobodyIsAvailableTheCustomer')}
              onChange={(v) => onChange({ ...step, departmentId: v })}
            />
            {text(tr('flow.messageBeforeTransferring'), step.text, false, (v) =>
              onChange({ ...step, text: v }),
            )}
          </>
        )}
        {step.type === 'end' && (
          <>
            {text(tr('flow.goodbyeMessage'), step.text, false, (v) =>
              onChange({ ...step, text: v }),
            )}
            <Switch
              label={tr('flow.resolveTheConversation')}
              checked={step.resolve === true}
              onChange={(next) => onChange({ ...step, resolve: next })}
            />
          </>
        )}
      </Fields>
    </fieldset>
  );
}

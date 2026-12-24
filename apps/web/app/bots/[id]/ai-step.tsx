'use client';

import { ChipsInput, chipLabels, chipsOf } from '@superbaileys/ui';
import Link from 'next/link';
import { AI_TURNS_DEFAULT, type AiRoute, parseFields, type Step } from '../../../lib/bots';
import type { StepVariables } from '../../../lib/variables';
import { useT } from '../../i18n';
import { Hint, MoreMenu } from '../../ui';
import { NoVariables, VariableField } from '../../variable-field';

type AiStep = Extract<Step, { type: 'ai' }>;
type BridgeStep = Extract<Step, { type: 'bridge' }>;

export interface Choice {
  id: string;
  name: string;
}

function StepSelect({
  label,
  value,
  ids,
  self,
  empty,
  onChange,
}: {
  label: string;
  value: string | undefined;
  ids: string[];
  self: string;
  empty: string;
  onChange: (v: string) => void;
}) {
  return (
    <label>
      {label}
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">{empty}</option>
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

/** A department of the workspace (74-flow-queue-step criteria 1, 2). */
export function DepartmentSelect({
  id,
  label,
  value,
  departments,
  empty,
  hint,
  onChange,
}: {
  id: string;
  label: string;
  value: string | undefined;
  departments: Choice[];
  empty: string;
  hint: string;
  onChange: (v: string) => void;
}) {
  const tr = useT();
  const gone = !!value && !departments.some((q) => q.id === value);
  if (departments.length === 0 && !gone) {
    return (
      <p className="muted wide">
        {label}: {tr('flow.noDepartmentInThisWorkspace')}{' '}
        <Link href="/settings/service">{tr('departments.workspaceDepartments')}</Link>.
      </p>
    );
  }
  return (
    <label>
      {label}
      <select
        value={value ?? ''}
        aria-describedby={`${id}-department-help`}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{empty}</option>
        {gone && <option value={value}>{tr('flow.departmentNotFound')}</option>}
        {departments.map((q) => (
          <option key={q.id} value={q.id}>
            {q.name}
          </option>
        ))}
      </select>
      <Hint id={`${id}-department-help`}>{hint}</Hint>
    </label>
  );
}

/** "AI chat" (16-ai-step criteria 1, 2, 36, 40): agent, goal, opening, routes, limits. */
export function AiStepFields({
  id,
  step,
  ids,
  aiAgents,
  departments,
  maxMessages,
  variables,
  onChange,
}: {
  id: string;
  step: AiStep;
  ids: string[];
  /** Null while they are not known. */
  aiAgents: Choice[] | null;
  departments: Choice[];
  maxMessages: number;
  variables: StepVariables;
  onChange: (s: Step) => void;
}) {
  const tr = useT();
  const setRoute = (i: number, r: Partial<AiRoute>) =>
    onChange({ ...step, routes: step.routes.map((x, j) => (j === i ? { ...x, ...r } : x)) });
  const turns = step.maxTurns ?? AI_TURNS_DEFAULT;
  return (
    <>
      {aiAgents?.length === 0 ? (
        <p className={step.agentId ? 'muted' : 'error'}>
          {tr('flow.aiAgentNoAiAgentIn')} <Link href="/bots/ai">{tr('common.aiAgents')}</Link>.
        </p>
      ) : (
        <label>
          {tr('flow.aiAgent')}
          <select
            value={step.agentId}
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
      )}
      <label className="wide">
        {tr('flow.goalOfThisStep')}
        <textarea
          rows={3}
          maxLength={2000}
          value={step.goal}
          required
          placeholder={tr('flow.eGUnderstandTheProductGive')}
          onChange={(e) => onChange({ ...step, goal: e.target.value })}
        />
      </label>
      <NoVariables text={step.goal} />
      <VariableField
        className="wide"
        label={tr('flow.openingMessage')}
        rows={2}
        maxLength={4096}
        value={step.opening ?? ''}
        placeholder={tr('flow.withoutAnOpeningTheAgentSpeaks')}
        variables={variables}
        onChange={(opening) => onChange({ ...step, opening })}
      />
      <fieldset className="wide routes">
        <legend>{tr('flow.routes')}</legend>
        <p className="muted">{tr('flow.theAgentCallsARouteWhen')}</p>
        {step.routes.map((r, i) => (
          <fieldset
            className="route"
            key={`${id}-r${i.toString()}`}
            aria-label={tr('flow.routeI', { i: i + 1 })}
          >
            <div className="route-head">
              <strong>{tr('flow.routeI', { i: i + 1 })}</strong>
              <MoreMenu
                name={tr('flow.routeI', { i: i + 1 })}
                items={[
                  {
                    id: 'remove',
                    label: tr('flow.removeRoute'),
                    danger: true,
                    onSelect: () =>
                      onChange({ ...step, routes: step.routes.filter((_, j) => j !== i) }),
                  },
                ]}
              />
            </div>
            <label>
              {tr('common.name')}
              <input
                value={r.name}
                maxLength={30}
                placeholder={tr('flow.orderClosed')}
                pattern="[a-z][a-z0-9_]*"
                onChange={(e) =>
                  setRoute(i, { name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })
                }
              />
            </label>
            <label className="wide">
              {tr('common.whenToUse')}
              <input
                value={r.when}
                maxLength={300}
                placeholder={tr('flow.whenTheCustomerConfirmsThePurchase')}
                onChange={(e) => setRoute(i, { when: e.target.value })}
              />
            </label>
            <div className="chips-field">
              <span className="field-label">{tr('flow.fieldsTheRouteAsksFor')}</span>
              <ChipsInput
                label={tr('flow.fieldsTheRouteAsksFor')}
                items={chipsOf((r.fields ?? []).map((f) => f.name))}
                placeholder={tr('flow.productAmount')}
                onChange={(items) =>
                  setRoute(i, { fields: parseFields(chipLabels(items).join(',')) })
                }
              />
            </div>
            <StepSelect
              label={tr('flow.goesTo')}
              value={r.next}
              ids={ids}
              self={id}
              empty={tr('flow.chooseAStep')}
              onChange={(v) => setRoute(i, { next: v })}
            />
          </fieldset>
        ))}
        {step.routes.length < 10 && (
          <button
            type="button"
            onClick={() =>
              onChange({ ...step, routes: [...step.routes, { name: '', when: '', next: '' }] })
            }
          >
            {tr('flow.addRoute')}
          </button>
        )}
        <p className="muted">{tr('flow.attendantAlwaysAvailableTransfersToAn')}</p>
      </fieldset>
      <label>
        {tr('flow.maximumAiAnswers')}
        <input
          type="number"
          min={1}
          max={50}
          value={step.maxTurns ?? AI_TURNS_DEFAULT}
          onChange={(e) => onChange({ ...step, maxTurns: Number(e.target.value) })}
        />
      </label>
      <StepSelect
        label={tr('flow.noDecisionGoesTo')}
        value={step.noDecision}
        ids={ids}
        self={id}
        empty={tr('flow.transferToAttendant')}
        onChange={(v) => onChange({ ...step, noDecision: v || undefined } as AiStep)}
      />
      <DepartmentSelect
        id={id}
        label={tr('flow.departmentForTheAttendant')}
        value={step.departmentId}
        departments={departments}
        empty={tr('flow.departmentOfTheNumber')}
        hint={tr('flow.whereTheCustomerWaitsWhen')}
        onChange={(v) => onChange({ ...step, departmentId: v || undefined } as AiStep)}
      />
      {turns > maxMessages && (
        <p className="step-warn wide" role="status">
          {tr('flow.theBotsMessageLimitMaxmessagesIs', { maxMessages })}
        </p>
      )}
    </>
  );
}

/** "Go to another bot" (criterion 26). */
export function BridgeFields({
  step,
  flows,
  onChange,
}: {
  step: BridgeStep;
  flows: Choice[];
  onChange: (s: Step) => void;
}) {
  const tr = useT();
  const target = flows.find((f) => f.id === step.flowId);
  return (
    <>
      <label>
        {tr('common.flow')}
        <select value={step.flowId} onChange={(e) => onChange({ ...step, flowId: e.target.value })}>
          <option value="">{tr('flow.choose')}</option>
          {flows.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </label>
      {target && (
        <p className="muted wide">
          {tr('flow.theConversationContinuesInTheFlow', { target: target.name })}
        </p>
      )}
      {flows.length === 0 && <p className="muted wide">{tr('flow.noOtherFlowInThisWorkspace')}</p>}
    </>
  );
}

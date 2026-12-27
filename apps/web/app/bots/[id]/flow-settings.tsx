'use client';

import {
  ChipsInput,
  chipLabels,
  chipsOf,
  FieldGroup,
  Fields,
  Switch,
  WithUnit,
} from '@superbaileys/ui';
import {
  type AgentDetail,
  type EntryMode,
  entryLabels,
  type Flow,
  parseRanges,
  RANGES_MAX,
  rangeError,
  weekdays,
} from '../../../lib/bots';
import type { Positions } from '../../../lib/canvas';
import { numbersHref } from '../../../lib/numbers';
import { useT } from '../../i18n';
import { Hint } from '../../ui';
import { Icon } from '../../visual';

/** What the page of a flow edits before "Save". */
export interface Draft {
  name: string;
  flow: Flow;
  mode: EntryMode;
  minutes: string;
  timezone: string;
  hours: Record<string, string[]>;
  maxMessages: string;
  reentryHours: string;
  continuous: boolean;
  dailyMessages: string;
  simulate: boolean;
  delayMin: string;
  delayMax: string;
  keywords: string[];
  /** Where the canvas draws each block (49-flow-canvas criterion 9). */
  positions: Positions;
}

/** The settings of a flow and where it is in use (11-bot criteria 4, 5). */
export function FlowSettings({
  agent,
  draft,
  set,
}: {
  agent: AgentDetail;
  draft: Draft;
  set: (patch: Partial<Draft>) => void;
}) {
  const tr = useT();
  const hoursProblem = weekdays(tr).some(
    (d) => parseRanges((draft.hours[d.key] ?? []).join(',')) === null,
  );
  // with "Continuous service" it ends a service, without it hands over
  const serviceLimit = (
    <label>
      {tr('flow.botMessageLimitPerService')}
      <WithUnit unit={tr('flow.unitMessages')}>
        <input
          aria-describedby="limit-help"
          type="number"
          min={1}
          max={100}
          value={draft.maxMessages}
          onChange={(e) => set({ maxMessages: e.target.value })}
        />
      </WithUnit>
      <Hint id="limit-help">
        {tr(draft.continuous ? 'flow.thenTheServiceIsClosed' : 'flow.thenWaitsForAnAttendant')}
      </Hint>
    </label>
  );
  return (
    <>
      <section className="bot-box flow-form" aria-label={tr('flow.settings')}>
        <Fields>
          <label>
            {tr('common.name')}
            <input
              value={draft.name}
              maxLength={60}
              onChange={(e) => set({ name: e.target.value })}
            />
          </label>
        </Fields>
        <FieldGroup title={tr('flow.whenTheFlowAnswers')}>
          <Fields>
            <label>
              {tr('flow.whenItStepsIn')}
              <select
                value={draft.mode}
                onChange={(e) => set({ mode: e.target.value as EntryMode })}
              >
                {(Object.keys(entryLabels(tr)) as EntryMode[]).map((m) => (
                  <option key={m} value={m}>
                    {entryLabels(tr)[m]}
                  </option>
                ))}
              </select>
            </label>
            {draft.mode === 'after_minutes' && (
              <label>
                {tr('flow.minutesWithoutAReply')}
                <WithUnit unit={tr('flow.unitMinutes')}>
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    value={draft.minutes}
                    onChange={(e) => set({ minutes: e.target.value })}
                  />
                </WithUnit>
              </label>
            )}
          </Fields>
          {draft.mode === 'off_hours' && (
            <fieldset className="hours" aria-describedby="hours-help">
              <legend>{tr('flow.businessHours')}</legend>
              <label>
                {tr('flow.timeZone')}
                <input value={draft.timezone} onChange={(e) => set({ timezone: e.target.value })} />
              </label>
              {weekdays(tr).map((d) => {
                return (
                  <div key={d.key} className="chips-field">
                    <span className="field-label">{d.label}</span>
                    <ChipsInput
                      label={d.label}
                      items={chipsOf(draft.hours[d.key] ?? [])}
                      onChange={(items) =>
                        set({ hours: { ...draft.hours, [d.key]: chipLabels(items) } })
                      }
                      placeholder={tr('flow.closed')}
                      validate={(label) => rangeError(tr, label)}
                      max={RANGES_MAX}
                    />
                  </div>
                );
              })}
              <p id="hours-help" className="muted">
                {tr('flow.theBotAnswersOutsideTheseHours')}
              </p>
              {hoursProblem && <p className="error">{tr('flow.checkTheMarkedHours')}</p>}
            </fieldset>
          )}
        </FieldGroup>
        <FieldGroup title={tr('flow.whenTheCustomerReturns')}>
          <Switch
            label={tr('flow.continuousService')}
            description={tr('flow.closesAndPicksUpWhenTheyReturn')}
            checked={draft.continuous}
            onChange={(next) => set({ continuous: next })}
          />
          <Fields>
            {draft.continuous ? (
              <>
                {serviceLimit}
                <label>
                  {tr('flow.dailyMessageLimitPerCustomer')}
                  <WithUnit unit={tr('flow.unitMessages')}>
                    <input
                      aria-describedby="daily-help"
                      type="number"
                      min={1}
                      max={500}
                      step={1}
                      value={draft.dailyMessages}
                      onChange={(e) => set({ dailyMessages: e.target.value })}
                    />
                  </WithUnit>
                  <Hint id="daily-help">{tr('flow.thenWaitsForAnAttendant')}</Hint>
                </label>
              </>
            ) : (
              <label>
                {tr('flow.answerAgainAfter')}
                <WithUnit unit={tr('flow.unitHours')}>
                  <input
                    type="number"
                    min={1}
                    max={168}
                    step={1}
                    value={draft.reentryHours}
                    onChange={(e) => set({ reentryHours: e.target.value })}
                  />
                </WithUnit>
              </label>
            )}
          </Fields>
        </FieldGroup>
        <FieldGroup title={tr('flow.handingOver')}>
          <Fields>
            <div className="wide chips-field">
              <span className="field-label">{tr('flow.wordsThatCallAnAttendant')}</span>
              <ChipsInput
                label={tr('flow.wordsThatCallAnAttendant')}
                items={chipsOf(draft.keywords)}
                onChange={(items) => set({ keywords: chipLabels(items) })}
                placeholder={tr('flow.attendantHumanPerson')}
              />
            </div>
            {!draft.continuous && serviceLimit}
          </Fields>
        </FieldGroup>
        <FieldGroup title={tr('flow.paceOfTheAnswers')}>
          <Switch
            label={tr('flow.simulateAnAttendant')}
            description={tr('flow.answersAfterAPauseAndShows')}
            checked={draft.simulate}
            onChange={(next) => set({ simulate: next })}
          />
          {draft.simulate && (
            <Fields>
              <label>
                {tr('flow.waitAtLeast')}
                <WithUnit unit={tr('flow.unitSeconds')}>
                  <input
                    type="number"
                    min={1}
                    max={120}
                    step={1}
                    value={draft.delayMin}
                    onChange={(e) => set({ delayMin: e.target.value })}
                  />
                </WithUnit>
              </label>
              <label>
                {tr('flow.waitAtMost')}
                <WithUnit unit={tr('flow.unitSeconds')}>
                  <input
                    type="number"
                    min={1}
                    max={120}
                    step={1}
                    value={draft.delayMax}
                    onChange={(e) => set({ delayMax: e.target.value })}
                  />
                </WithUnit>
              </label>
            </Fields>
          )}
        </FieldGroup>
      </section>

      <section className="bot-box" aria-label={tr('flow.whereItIsInUse')}>
        <h2>{tr('flow.whereItIsInUse')}</h2>
        {agent.numbers.length + agent.departments.length + agent.groups.length === 0 ? (
          <p className="muted">{tr('flow.noNumberOrGroupUsesThis')}</p>
        ) : (
          <ul className="bot-uses">
            {agent.numbers.map((n) => (
              <li key={n.id}>
                <Icon name="phone" size={16} /> {n.label}
              </li>
            ))}
            {agent.departments.map((q) => (
              <li key={q.id}>
                <Icon name="team" size={16} />{' '}
                <a href="/settings/service">{tr('flow.departmentNamed', { department: q.name })}</a>
              </li>
            ))}
            {agent.groups.map((g) => (
              <li key={g.conversationId}>
                <Icon name="team" size={16} />{' '}
                <a href={`/?c=${g.conversationId}`}>{g.name ?? tr('common.group')}</a>
              </li>
            ))}
          </ul>
        )}
        <a href={numbersHref(agent.workspaceId)}>{tr('flow.goToNumbers')}</a>
      </section>
    </>
  );
}

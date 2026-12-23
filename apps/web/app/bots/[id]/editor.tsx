'use client';

import { ChipsInput, chipLabels, chipsOf, Switch } from '@superbaileys/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type AgentDetail,
  botErrorText,
  cleanFlow,
  type EntryMode,
  entryLabels,
  type Flow,
  hoursFormatText,
  type Problem,
  parseKeywords,
  parseRanges,
  problemTexts,
  RANGES_MAX,
  rangeError,
  type SimState,
  type Step,
  unreachableSteps,
  weekdays,
} from '../../../lib/bots';
import type { Preview, PreviewItem } from '../../../lib/builder';
import {
  type FlowLayout,
  layoutOf,
  type Positions,
  pathLight,
  positionsFor,
  removeBlock,
  sameLayout,
  type Visit,
  waitingStep,
} from '../../../lib/canvas';
import { ApiError, api } from '../../../lib/client';
import type { Credential } from '../../../lib/credentials';
import type { FieldDef, TagDef } from '../../../lib/crm';
import type { Translate } from '../../../lib/i18n';
import { type Funnel, stageNames } from '../../../lib/sales';
import type { Me } from '../../../lib/types';
import { knownVariables, liveOutside, stepVariables } from '../../../lib/variables';
import { deletedWithFlow, type Webhook } from '../../../lib/webhooks';
import { TopBar } from '../../chrome';
import { useT } from '../../i18n';
import { ConfirmButton, ErrorLine, Hint, Tabs } from '../../ui';
import { Icon } from '../../visual';
import { BuilderButton, BuilderHost, ProposalBoard } from '../builder';
import type { Choice } from './ai-step';
import { FlowCanvas, type PanelKind } from './canvas';
import { StepFields } from './step-fields';
import { Tester } from './tester';
import { Webhooks } from './webhooks';

interface Draft {
  name: string;
  flow: Flow;
  mode: EntryMode;
  minutes: string;
  timezone: string;
  hours: Record<string, string[]>;
  maxMessages: string;
  reentryHours: string;
  simulate: boolean;
  delayMin: string;
  delayMax: string;
  keywords: string[];
  /** Where the canvas draws each block (49-flow-canvas criterion 9). */
  positions: Positions;
}

function draftOf(tr: Translate, a: AgentDetail): Draft {
  return {
    name: a.name,
    flow: structuredClone(a.flow),
    positions: positionsFor(tr, a.flow, a.layout),
    mode: a.entry.mode,
    minutes: String(a.entry.minutes ?? 5),
    timezone: a.entry.timezone,
    hours: Object.fromEntries(weekdays(tr).map((d) => [d.key, a.entry.hours[d.key] ?? []])),
    maxMessages: String(a.maxMessages),
    reentryHours: String(a.reentryHours),
    simulate: a.simulate.on,
    delayMin: String(a.simulate.minSeconds),
    delayMax: String(a.simulate.maxSeconds),
    keywords: a.handoffKeywords,
  };
}

/** Steps in the order the editor shows them: start first, then as they were added. */
const orderedIds = (flow: Flow) => [
  ...(flow.steps[flow.start] ? [flow.start] : []),
  ...Object.keys(flow.steps).filter((k) => k !== flow.start),
];

/** The page of a flow (11-bot criteria 3-6, 23, 32-34): settings, where it is in use, the flow and "Test". */
export function AgentEditor({ me, id }: { me: Me; id: string }) {
  const tr = useT();
  const [agent, setAgent] = useState<AgentDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  /** The draft as loaded or last saved: the builder waits for a save (50-bot-builder criterion 15). */
  const [saved, setSaved] = useState<Draft | null>(null);
  const [builder, setBuilder] = useState(false);
  const [proposed, setProposed] = useState<{ item: PreviewItem; names: Preview['names'] } | null>(
    null,
  );
  const [tags, setTags] = useState<TagDef[]>([]);
  const [fields, setFields] = useState<FieldDef[]>([]);
  const [aiAgents, setAiAgents] = useState<Choice[]>([]);
  const [flows, setFlows] = useState<Choice[]>([]);
  /** Every funnel of the company: a stage picked in any of them has its name here. */
  const [funnels, setFunnels] = useState<Funnel[]>([]);
  // of the "Deal" step (87-bot-deal-fields criterion 1); null until read
  const [people, setPeople] = useState<Choice[] | null>(null);
  const [dealFields, setDealFields] = useState<FieldDef[] | null>(null);
  const [queues, setQueues] = useState<Choice[]>([]);
  const [credentials, setCredentials] = useState<Credential[]>([]);
  const [webhooks, setWebhooks] = useState<Webhook[] | null | 'failed'>(null);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<PanelKind | null>(null);
  const [tab, setTab] = useState<'flow' | 'settings'>('flow');
  const [testPath, setTestPath] = useState<Visit[]>([]);
  const [testState, setTestState] = useState<SimState | null>(null);
  /** The layout as loaded or last saved: "Save" sends `layout` only when it differs. */
  const savedLayout = useRef<FlowLayout | null>(null);
  /** The flow as loaded or last saved (JSON): a move-only save leaves `flow_version` alone. */
  const savedFlow = useRef<string | null>(null);

  const loadWebhooks = useCallback(async () => {
    try {
      setWebhooks((await api<{ items: Webhook[] }>(`/bot-agents/${id}/webhooks`)).items);
    } catch {
      setWebhooks('failed');
    }
  }, [id]);

  const [fieldsRead, setFieldsRead] = useState(false);
  const load = useCallback(async () => {
    try {
      const a = await api<AgentDetail>(`/bot-agents/${id}`);
      setAgent(a);
      const d = draftOf(tr, a);
      setDraft(d);
      setSaved(d);
      savedLayout.current = layoutOf(d.flow, d.positions);
      savedFlow.current = JSON.stringify(cleanFlow(d.flow));
      setFailed(false);
      const [t, f] = await Promise.all([
        api<TagDef[]>(`/tags?companyId=${a.companyId}`),
        api<FieldDef[]>(`/custom-fields?companyId=${a.companyId}`),
      ]);
      setTags(t);
      setFields(f);
      setFieldsRead(true);
      // "AI chat" and "Go to another bot" pick from these (16-ai-step criteria 1, 26)
      const [ais, list, vault, funnel, lines, team, deal] = await Promise.all([
        api<Choice[]>(`/ai-agents?companyId=${a.companyId}`).catch(() => [] as Choice[]),
        api<{ items: Choice[] }>(`/bot-agents?companyId=${a.companyId}`).catch(() => ({
          items: [] as Choice[],
        })),
        api<{ items: Credential[] }>(`/http-credentials?companyId=${a.companyId}`).catch(() => ({
          items: [] as Credential[],
        })),
        api<{ pipelines: Funnel[] }>(`/companies/${a.companyId}/pipelines`).catch(() => ({
          pipelines: [] as Funnel[],
        })),
        api<Choice[]>(`/queues?companyId=${a.companyId}`).catch(() => [] as Choice[]),
        api<Choice[]>(`/companies/${a.companyId}/assignees`).catch(() => null),
        api<FieldDef[]>(`/deal-fields?companyId=${a.companyId}`).catch(() => null),
      ]);
      setPeople(team);
      setDealFields(deal);
      setCredentials(vault.items);
      setFunnels(funnel.pipelines);
      setQueues(lines.map((x) => ({ id: x.id, name: x.name })));
      setAiAgents(ais.map((x) => ({ id: x.id, name: x.name })));
      setFlows(list.items.filter((x) => x.id !== a.id).map((x) => ({ id: x.id, name: x.name })));
    } catch {
      setFailed(true);
    }
  }, [id, tr]);

  useEffect(() => {
    void load();
  }, [load]);

  const manages = agent?.canManage === true;
  useEffect(() => {
    if (manages) void loadWebhooks();
  }, [manages, loadWebhooks]);

  const hoursProblem = useMemo(
    () =>
      draft
        ? weekdays(tr).some((d) => parseRanges((draft.hours[d.key] ?? []).join(',')) === null)
        : false,
    [draft, tr],
  );

  const flowNow = draft?.flow;
  const outside = useMemo(
    () => liveOutside(agent?.outside, Array.isArray(webhooks) ? webhooks : null),
    [agent, webhooks],
  );
  /** Which variables each step can use; nothing is called missing before the fields were read. */
  const known = useMemo(
    () =>
      flowNow && fieldsRead && agent?.outside
        ? knownVariables(
            flowNow,
            outside,
            fields.map((f) => f.key),
          )
        : undefined,
    [flowNow, fieldsRead, agent, outside, fields],
  );

  if (failed) {
    return (
      <div className="app">
        <TopBar me={me} current="bots" />
        <main className="page">
          <p className="empty">{tr('flow.couldntLoadTheAgent')}</p>
        </main>
      </div>
    );
  }
  if (!agent || !draft) {
    return (
      <div className="app">
        <TopBar me={me} current="bots" />
        <main className="page">
          <p className="empty">{tr('common.loading')}</p>
        </main>
      </div>
    );
  }

  const set = (patch: Partial<Draft>) => {
    setDraft({ ...draft, ...patch });
    setNotice(null);
  };
  /** A flow edit clears the test's light (49-flow-canvas criterion 11). */
  const setFlow = (flow: Flow, positions: Positions = draft.positions) => {
    if (flow !== draft.flow) {
      setTestPath([]);
      setTestState(null);
    }
    set({ flow, positions });
  };
  const setStep = (stepId: string, step: Step) => {
    // an edit answers that block's problems until the next save or test (criterion 8)
    setProblems((ps) => ps.filter((p) => p.stepId !== stepId));
    setFlow({ ...draft.flow, steps: { ...draft.flow.steps, [stepId]: step } });
  };

  async function run(fn: () => Promise<void>, ok: string) {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await fn();
      setNotice(ok);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_flow') {
        const found = (err.body.problems as Problem[] | undefined) ?? [];
        setProblems(found);
        setTab('flow');
        // the variable may be far from the block that was changed: show where it is
        const lost = found.find((p) => p.code === 'unknown_variable')?.stepId;
        if (lost) showPanel({ kind: 'step', id: lost });
      } else if (err instanceof ApiError && err.code?.startsWith('invalid_')) setTab('settings');
      setError(botErrorText(tr, err instanceof ApiError ? err.code : undefined));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!draft) return;
    const hours: Record<string, string[]> = {};
    for (const d of weekdays(tr)) {
      const r = parseRanges((draft.hours[d.key] ?? []).join(','));
      if (r === null) {
        setError(hoursFormatText(tr));
        setTab('settings');
        return;
      }
      if (r.length > 0) hours[d.key] = r;
    }
    const flow = cleanFlow(draft.flow);
    const layout = layoutOf(flow, draft.positions);
    const layoutChanged = !savedLayout.current || !sameLayout(layout, savedLayout.current);
    const flowJson = JSON.stringify(flow);
    const flowChanged = savedFlow.current !== flowJson;
    await run(async () => {
      setProblems([]);
      await api(`/bot-agents/${id}`, {
        method: 'PATCH',
        body: {
          name: draft.name,
          ...(flowChanged ? { flow } : {}),
          ...(layoutChanged ? { layout } : {}),
          entry: {
            mode: draft.mode,
            ...(draft.mode === 'after_minutes' ? { minutes: Number(draft.minutes) } : {}),
            timezone: draft.timezone.trim(),
            hours,
          },
          maxMessages: Number(draft.maxMessages),
          reentryHours: Number(draft.reentryHours),
          // switched off, the hidden range fields keep the saved values (review note)
          simulate: draft.simulate
            ? {
                on: true,
                minSeconds: Number(draft.delayMin),
                maxSeconds: Number(draft.delayMax),
              }
            : { ...(agent as AgentDetail).simulate, on: false },
          handoffKeywords: parseKeywords(draft.keywords.join(',')),
        },
      });
      savedLayout.current = layout;
      savedFlow.current = flowJson;
      setSaved(draft);
      const a = await api<AgentDetail>(`/bot-agents/${id}`);
      setAgent(a);
    }, tr('common.saved'));
  }

  async function setActive(active: boolean) {
    await run(
      async () => {
        await api(`/bot-agents/${id}`, { method: 'PATCH', body: { active } });
        setAgent({ ...agent, active } as AgentDetail);
      },
      active ? tr('flow.agentTurnedOn') : tr('flow.agentTurnedOff'),
    );
  }

  async function remove() {
    await run(async () => {
      await api(`/bot-agents/${id}`, { method: 'DELETE' });
      window.location.href = '/bots';
    }, tr('flow.deleted'));
  }

  const ids = orderedIds(draft.flow);
  const nameOf = (list: { id: string; name: string }[]) =>
    Object.fromEntries(list.map((x) => [x.id, x.name]));
  const names = {
    agents: nameOf(aiAgents),
    flows: nameOf(flows),
    tags: nameOf(tags),
    queues: nameOf(queues),
    stages: stageNames(funnels),
    pipelines: nameOf(funnels.length > 1 ? funnels : funnels.map((p) => ({ ...p, name: '' }))),
  };
  const light = testPath.length ? pathLight(tr, draft.flow, testPath) : null;
  const waiting = waitingStep(draft.flow, testState);
  const orphans = unreachableSteps(draft.flow);
  const canManage = agent.canManage;
  const flowProblems = problems.filter((p) => !p.stepId);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  /** The step panel and the builder take the same side: one at a time. */
  const showPanel = (p: PanelKind | null) => {
    if (p) setBuilder(false);
    setPanel(p);
  };

  return (
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className="page bot-editor">
        <a className="back-link" href="/bots">
          <Icon name="back" size={16} /> {tr('common.bots')}
        </a>
        <div className="sales-head">
          <div className="bot-name">
            <h1>{agent.name}</h1>
            <span className={agent.active ? 'badge' : 'badge neutral'}>
              {agent.active ? tr('common.active') : tr('common.inactive')}
            </span>
          </div>
          {canManage && (
            <div className="row-actions">
              <BuilderButton
                open={builder}
                onOpen={() => {
                  setPanel(null);
                  setBuilder(true);
                }}
              />
              <Switch
                label={tr('common.active')}
                checked={agent.active}
                busy={busy}
                onChange={(next) => void setActive(next)}
              />
              <button type="button" className="primary" disabled={busy} onClick={() => void save()}>
                {tr('common.save')}
              </button>
            </div>
          )}
        </div>
        <BuilderHost
          me={me}
          companyId={agent.companyId}
          focus={{ kind: 'flow', id }}
          dirty={dirty}
          open={builder && canManage}
          onOpenChange={setBuilder}
          onStored={(items, undone) => {
            setProposed(null);
            if (undone && items.some((i) => i.id === id && i.created)) {
              window.location.href = '/bots';
            } else {
              setProblems([]);
              return load();
            }
            return undefined;
          }}
          onProposalChange={() => setProposed(null)}
          onShowFlow={(item, names) => {
            setPanel(null);
            setProposed({ item, names });
            setTab('flow');
            // after the sheet closed on a phone, bring the board into view
            setTimeout(() => {
              document.getElementById('flow-board')?.scrollIntoView({ block: 'start' });
            }, 50);
          }}
        >
          <ErrorLine error={error} />
          {notice && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}

          <Tabs
            tabs={[
              { id: 'flow', label: tr('common.flow') },
              { id: 'settings', label: tr('flow.settings') },
            ]}
            value={tab}
            onChange={setTab}
          />

          <section
            className="flow"
            aria-label={tr('common.flow')}
            id="flow-board"
            hidden={tab !== 'flow'}
          >
            {flowProblems.map((p) => (
              <p key={p.code} className="error">
                {problemTexts(tr)[p.code] ?? p.code}
              </p>
            ))}
            {proposed && (
              <>
                <div className="builder-bar" role="status">
                  <strong>{tr('flow.builderPreview')}</strong>
                  <button type="button" onClick={() => setProposed(null)}>
                    {tr('flow.backToMyFlow')}
                  </button>
                </div>
                <ProposalBoard
                  key={JSON.stringify(proposed.item.flow)}
                  item={proposed.item}
                  names={proposed.names}
                  layout={layoutOf(draft.flow, draft.positions)}
                />
              </>
            )}
            <div hidden={!!proposed}>
              <FlowCanvas
                flow={draft.flow}
                positions={draft.positions}
                onChange={(f, p) => setFlow(f, p)}
                problems={problems}
                names={names}
                entryText={tr('flow.whenItStepsInEntrylabel', {
                  entrylabel: entryLabels(tr)[draft.mode],
                })}
                canManage={canManage}
                highlight={light}
                waiting={waiting}
                panel={panel}
                onPanel={showPanel}
                known={known}
                onRemoveStep={
                  canManage
                    ? (stepId) => {
                        const r = removeBlock(draft.flow, draft.positions, stepId);
                        setPanel(null);
                        setFlow(r.flow, r.positions);
                      }
                    : undefined
                }
                renderStep={(stepId) => (
                  <StepFields
                    id={stepId}
                    step={draft.flow.steps[stepId] as Step}
                    isStart={draft.flow.start === stepId}
                    unreachable={orphans.includes(stepId)}
                    ids={ids}
                    tags={tags}
                    fields={fields}
                    aiAgents={aiAgents}
                    flows={flows}
                    credentials={credentials}
                    funnels={funnels}
                    people={people}
                    dealFields={dealFields}
                    queues={queues}
                    maxMessages={Number(draft.maxMessages) || 20}
                    problems={problems.filter((p) => p.stepId === stepId)}
                    variables={stepVariables(tr, draft.flow, stepId, outside, fields, known)}
                    readOnly={!canManage}
                    onChange={(s) => setStep(stepId, s)}
                    onStart={() => setFlow({ ...draft.flow, start: stepId })}
                  />
                )}
                trigger={
                  <>
                    <fieldset className="step-fields" disabled={!canManage}>
                      <legend className="sr">{tr('flow.trigger')}</legend>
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
                      {(draft.mode === 'off_hours' || draft.mode === 'after_minutes') && (
                        <p className="muted">
                          {tr(
                            draft.mode === 'off_hours'
                              ? 'flow.theHoursAreInSettings'
                              : 'flow.theMinutesAreInSettings',
                          )}{' '}
                          <button type="button" className="link" onClick={() => setTab('settings')}>
                            {tr('flow.openSettings')}
                          </button>
                        </p>
                      )}
                      <label>
                        {tr('flow.startsAt')}
                        <select
                          value={draft.flow.steps[draft.flow.start] ? draft.flow.start : ''}
                          onChange={(e) => setFlow({ ...draft.flow, start: e.target.value })}
                        >
                          <option value="">{tr('flow.chooseAStep')}</option>
                          {ids.map((i) => (
                            <option key={i} value={i}>
                              {i}
                            </option>
                          ))}
                        </select>
                      </label>
                    </fieldset>
                    {canManage && (
                      <Webhooks
                        agentId={agent.id}
                        companyId={agent.companyId}
                        items={webhooks}
                        onChanged={loadWebhooks}
                      />
                    )}
                  </>
                }
                tester={
                  <Tester
                    companyId={agent.companyId}
                    flow={draft.flow}
                    maxMessages={Number(draft.maxMessages) || 20}
                    keywords={parseKeywords(draft.keywords.join(','))}
                    onTurn={(path, state, first) => {
                      setTestPath((t) => (first ? path : [...t, ...path]));
                      setTestState(state);
                    }}
                    onProblems={setProblems}
                    onShowFlow={() => setPanel(null)}
                  />
                }
              />
            </div>
          </section>

          <div hidden={tab !== 'settings'}>
            <section className="bot-box" aria-label={tr('flow.settings')}>
              <div className="bot-grid">
                <label>
                  {tr('common.name')}
                  <input
                    value={draft.name}
                    maxLength={60}
                    onChange={(e) => set({ name: e.target.value })}
                  />
                </label>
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
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      value={draft.minutes}
                      onChange={(e) => set({ minutes: e.target.value })}
                    />
                  </label>
                )}
                <label>
                  {tr('flow.botMessageLimitPerService')}
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={draft.maxMessages}
                    onChange={(e) => set({ maxMessages: e.target.value })}
                  />
                </label>
                <label>
                  {tr('flow.answerAgainAfter')}
                  <input
                    type="number"
                    min={1}
                    max={168}
                    step={1}
                    value={draft.reentryHours}
                    onChange={(e) => set({ reentryHours: e.target.value })}
                    aria-describedby="reentry-help"
                  />
                  <Hint id="reentry-help">{tr('flow.inHoursAfterTheBotFinishes')}</Hint>
                </label>
                <div className="wide simulate">
                  <Switch
                    label={tr('flow.simulateAnAttendant')}
                    checked={draft.simulate}
                    onChange={(next) => set({ simulate: next })}
                    describedBy="simulate-help"
                  />
                  <Hint id="simulate-help">{tr('flow.answersAfterAPauseAndShows')}</Hint>
                  {draft.simulate && (
                    <div className="simulate-range">
                      <label>
                        {tr('flow.waitAtLeast')}
                        <input
                          aria-describedby="delay-help"
                          type="number"
                          min={1}
                          max={120}
                          step={1}
                          value={draft.delayMin}
                          onChange={(e) => set({ delayMin: e.target.value })}
                        />
                      </label>
                      <label>
                        {tr('flow.waitAtMost')}
                        <input
                          aria-describedby="delay-help"
                          type="number"
                          min={1}
                          max={120}
                          step={1}
                          value={draft.delayMax}
                          onChange={(e) => set({ delayMax: e.target.value })}
                        />
                      </label>
                      <Hint id="delay-help">{tr('flow.inSeconds')}</Hint>
                    </div>
                  )}
                </div>
                <div className="wide chips-field">
                  <span className="field-label">{tr('flow.wordsThatCallAnAttendant')}</span>
                  <ChipsInput
                    label={tr('flow.wordsThatCallAnAttendant')}
                    items={chipsOf(draft.keywords)}
                    onChange={(items) => set({ keywords: chipLabels(items) })}
                    placeholder={tr('flow.attendantHumanPerson')}
                  />
                </div>
              </div>
              {draft.mode === 'off_hours' && (
                <fieldset className="hours" aria-describedby="hours-help">
                  <legend>{tr('flow.businessHours')}</legend>
                  <label>
                    {tr('flow.timeZone')}
                    <input
                      value={draft.timezone}
                      onChange={(e) => set({ timezone: e.target.value })}
                    />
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
            </section>

            <section className="bot-box" aria-label={tr('flow.whereItIsInUse')}>
              <h2>{tr('flow.whereItIsInUse')}</h2>
              {agent.numbers.length + agent.queues.length + agent.groups.length === 0 ? (
                <p className="muted">{tr('flow.noNumberOrGroupUsesThis')}</p>
              ) : (
                <ul className="bot-uses">
                  {agent.numbers.map((n) => (
                    <li key={n.id}>
                      <Icon name="phone" size={16} /> {n.label}
                    </li>
                  ))}
                  {agent.queues.map((q) => (
                    <li key={q.id}>
                      <Icon name="team" size={16} />{' '}
                      <a href="/settings/service">{tr('flow.queueNamed', { queue: q.name })}</a>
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
              <a href="/numbers">{tr('flow.goToNumbers')}</a>
            </section>

            {canManage && (
              <section aria-label={tr('flow.deleteAgent')} className="danger-zone">
                <h2>{tr('flow.deleteAgent')}</h2>
                <p className="muted">{tr('flow.theNumbersAndGroupsAreLeft')}</p>
                <ConfirmButton
                  label={tr('flow.deleteAgent')}
                  question={tr('flow.deleteTheAgentAgentThisCant', {
                    agent: agent.name,
                    deletedWithFlow: deletedWithFlow(
                      tr,
                      Array.isArray(webhooks) ? webhooks.map((w) => w.name) : [],
                    ),
                  })}
                  confirmLabel={tr('common.delete')}
                  onConfirm={remove}
                />
              </section>
            )}
          </div>
        </BuilderHost>
      </main>
    </div>
  );
}

'use client';

import { Bone, Fields, Skeleton, Switch } from '@superbaileys/ui';
import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  type AgentDetail,
  botErrorText,
  cleanFlow,
  type EntryMode,
  entryLabels,
  type Flow,
  hoursFormatText,
  loopsWithoutWait,
  type Problem,
  parseKeywords,
  parseRanges,
  problemTexts,
  type SimState,
  type Step,
  unreachableSteps,
  weekdays,
} from '../../../lib/bots';
import type { Preview, PreviewItem } from '../../../lib/builder';
import {
  agentToChoose,
  type Board,
  type FlowLayout,
  lacksAgent,
  layoutOf,
  pathLight,
  positionsFor,
  sameLayout,
  type Visit,
  waitingStep,
} from '../../../lib/canvas';
import { ApiError, api } from '../../../lib/client';
import type { Credential } from '../../../lib/credentials';
import type { FieldDef, TagDef } from '../../../lib/crm';
import {
  type History,
  NO_HISTORY,
  record,
  redo,
  typedField,
  undo,
} from '../../../lib/flow-history';
import { type TraceRow, traceBoxes } from '../../../lib/flow-trace';
import type { Translate } from '../../../lib/i18n';
import { type Funnel, stageNames } from '../../../lib/sales';
import type { Me } from '../../../lib/types';
import { knownVariables, liveOutside, stepVariables } from '../../../lib/variables';
import { deletedWithFlow, type Webhook } from '../../../lib/webhooks';
import { useT } from '../../i18n';
import { Keycaps, Tip, useMac } from '../../keys';
import { usePanelPresence } from '../../panel-presence';
import { ConfirmDialog, MoreMenu, Sep, Tabs } from '../../ui';
import { Icon } from '../../visual';
import { BuilderHost, ProposalBoard } from '../builder';
import type { Choice } from './ai-step';
import { orderedIds } from './blocks';
import { FlowBoard, type PanelKind, useSheet } from './board';
import { type Draft, FlowSettings } from './flow-settings';
import { StepFields } from './step-fields';
import { Tester } from './tester';
import { Webhooks } from './webhooks';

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
    continuous: a.continuous.on,
    dailyMessages: String(a.continuous.dailyMessages),
    simulate: a.simulate.on,
    delayMin: String(a.simulate.minSeconds),
    delayMax: String(a.simulate.maxSeconds),
    keywords: a.handoffKeywords,
  };
}

/** What the board says happened, and for how long. */
interface Said {
  text: string;
  undoable?: boolean;
}
const SAID_MS = 5000;
const UNDO_MS = 10_000;

/** The builder's preview floats at the left, and its panel at the right (criterion 4). */
const PREVIEW_ROOM = 372;
const PANEL_ROOM = 392;
const TOP_ROOM = 112;

/**
 * The page of a flow (11-bot criteria 3-6, 23, 32-34; 98-flow-editor-full-page): its canvas fills
 * the window and everything else floats over it. The page has no `TopBar`, so it tells the departments
 * that the person is here by itself.
 */
export function AgentEditor({ me, id }: { me: Me; id: string }) {
  const tr = useT();
  const mac = useMac();
  const sheet = useSheet();
  usePanelPresence();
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
  /** Null until read, and when it could not be read. */
  const [aiAgents, setAiAgents] = useState<Choice[] | null>(null);
  const [flows, setFlows] = useState<Choice[]>([]);
  /** Every funnel of the workspace: a stage picked in any of them has its name here. */
  const [funnels, setFunnels] = useState<Funnel[]>([]);
  // of the "Deal" step (87-bot-deal-fields criterion 1); null until read
  const [people, setPeople] = useState<Choice[] | null>(null);
  const [dealFields, setDealFields] = useState<FieldDef[] | null>(null);
  const [departments, setDepartments] = useState<Choice[]>([]);
  const [credentials, setCredentials] = useState<Credential[]>([]);
  const [webhooks, setWebhooks] = useState<Webhook[] | null | 'failed'>(null);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<PanelKind | null>(null);
  const [tab, setTab] = useState<'flow' | 'settings'>('flow');
  const [testPath, setTestPath] = useState<Visit[]>([]);
  const [testState, setTestState] = useState<SimState | null>(null);
  /** What each step of the test did (116-flow-test-trace); goes with the path when the flow changes. */
  const [testTrace, setTestTrace] = useState<readonly TraceRow[]>([]);
  /** The entry its box asked to open, and the block an entry asked to see. */
  const [askedEntry, setAskedEntry] = useState<{ n: number; seq: number } | null>(null);
  const [shownStep, setShownStep] = useState<{ id: string; seq: number } | null>(null);
  const [history, setHistory] = useState<History>(NO_HISTORY);
  /** Counts the reads of the flow: each one starts the board over. */
  const [loads, setLoads] = useState(0);
  /** The builder is storing something: the page saves and edits nothing meanwhile. */
  const storing = useRef(false);
  /** The page may be left without a question: it was answered, or there is nothing to keep. */
  const leaving = useRef(false);
  /** The link waiting for the answer about unsaved changes. */
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  // what a key pressed later reads: the values of the last draw, not of its own closure
  const openEntry = useCallback((n: number) => {
    setBuilder(false);
    setPanel({ kind: 'test' });
    setAskedEntry((a) => ({ n, seq: (a?.seq ?? 0) + 1 }));
  }, []);
  const now = useRef({ draft, saved, history, busy });
  now.current = { draft, saved, history, busy };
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
      setHistory(NO_HISTORY);
      setLoads((n) => n + 1);
      setTestPath([]);
      setTestState(null);
      setTestTrace([]);
      savedLayout.current = layoutOf(d.flow, d.positions);
      savedFlow.current = JSON.stringify(cleanFlow(d.flow));
      setFailed(false);
      const [t, f] = await Promise.all([
        api<TagDef[]>(`/tags?workspaceId=${a.workspaceId}`),
        api<FieldDef[]>(`/custom-fields?workspaceId=${a.workspaceId}`),
      ]);
      setTags(t);
      setFields(f);
      setFieldsRead(true);
      // "AI chat" and "Go to another bot" pick from these (16-ai-step criteria 1, 26)
      const [ais, list, vault, funnel, lines, team, deal] = await Promise.all([
        api<Choice[]>(`/ai-agents?workspaceId=${a.workspaceId}`).catch(() => null),
        api<{ items: Choice[] }>(`/bot-agents?workspaceId=${a.workspaceId}`).catch(() => ({
          items: [] as Choice[],
        })),
        api<{ items: Credential[] }>(`/http-credentials?workspaceId=${a.workspaceId}`).catch(
          () => ({
            items: [] as Credential[],
          }),
        ),
        api<{ pipelines: Funnel[] }>(`/workspaces/${a.workspaceId}/pipelines`).catch(() => ({
          pipelines: [] as Funnel[],
        })),
        api<Choice[]>(`/departments?workspaceId=${a.workspaceId}`).catch(() => [] as Choice[]),
        api<Choice[]>(`/workspaces/${a.workspaceId}/assignees`).catch(() => null),
        api<FieldDef[]>(`/deal-fields?workspaceId=${a.workspaceId}`).catch(() => null),
      ]);
      setPeople(team);
      setDealFields(deal);
      setCredentials(vault.items);
      setFunnels(funnel.pipelines);
      setDepartments(lines.map((x) => ({ id: x.id, name: x.name })));
      setAiAgents(ais?.map((x) => ({ id: x.id, name: x.name })) ?? null);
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

  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(saved);
  useEffect(() => {
    if (!dirty) return;
    const ask = (e: BeforeUnloadEvent) => {
      if (!leaving.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [dirty]);

  useEffect(() => {
    if (!said) return;
    const later = setTimeout(() => setSaid(null), said.undoable ? UNDO_MS : SAID_MS);
    return () => clearTimeout(later);
  }, [said]);

  if (failed || !agent || !draft) {
    return (
      <main className="page bot-editor fe" aria-busy={!failed}>
        <header className="fe-top">
          <div className="fe-card fe-bar">
            <BackToFlows />
            {!failed && (
              <Skeleton>
                <Bone w={180} />
              </Skeleton>
            )}
          </div>
          {!failed && (
            <Skeleton label="">
              <div className="fe-card fe-bar">
                <Bone kind="button" w="min(400px, 38vw)" />
              </div>
            </Skeleton>
          )}
        </header>
        {failed ? (
          <div className="fe-state" role="alert">
            <p>{tr('flow.couldntLoadTheAgent')}</p>
            <button type="button" onClick={() => void load()}>
              {tr('common.tryAgain')}
            </button>
          </div>
        ) : (
          <div className="fe-state">
            <Skeleton>
              <div className="fe-loading">
                {[96, 150, 120].map((h) => (
                  <Bone key={h} w="min(220px, 26vw)" h={h} kind="block" />
                ))}
              </div>
              <div className="fe-card fe-bar fe-tools">
                <Bone kind="button" w="min(560px, 80vw)" />
              </div>
            </Skeleton>
          </div>
        )}
      </main>
    );
  }

  const canManage = agent.canManage;
  const set = (patch: Partial<Draft>) => {
    setDraft((d) => (d ? { ...d, ...patch } : d));
    setSaid(null);
  };
  const boardOf = (d: Draft): Board => ({ flow: d.flow, positions: d.positions });
  /** Shows a board; a change of the flow clears the test's light (49-flow-canvas criterion 11). */
  const showBoard = (next: Board) => {
    if (next.flow !== now.current.draft?.flow) {
      setTestPath([]);
      setTestState(null);
      setTestTrace([]);
      // a new block may take the id of a removed one, not its problems
      setProblems((ps) => ps.filter((p) => !p.stepId || next.flow.steps[p.stepId]));
    }
    set(next);
  };
  /**
   * Every edit of the flow or of its blocks' places goes through here: it is refused for who only
   * reads and while the builder stores, and it can be undone. `field` is the text being typed.
   */
  const edit = (next: Board, field?: string | null): boolean => {
    const d = now.current.draft;
    if (!d || !canManage || storing.current) return false;
    const before = boardOf(d);
    if (
      next.flow === before.flow &&
      JSON.stringify(next.positions) === JSON.stringify(before.positions)
    )
      return true;
    setHistory((h) => record(h, before, Date.now(), field));
    showBoard(next);
    return true;
  };
  const goBack = (way: typeof undo) => {
    const { draft: d, history: h } = now.current;
    if (!d || !canManage || storing.current) return;
    const to = way(h, boardOf(d));
    if (!to) return;
    setHistory(to.history);
    showBoard(to.board);
    setTestPath([]);
    setTestState(null);
    setTestTrace([]);
  };
  const setFlow = (flow: Flow) => edit({ flow, positions: draft.positions });
  const setStep = (stepId: string, step: Step) => {
    // an edit answers that block's problems until the next save or test (criterion 8)
    setProblems((ps) => ps.filter((p) => p.stepId !== stepId));
    const field = typedField(draft.flow.steps[stepId], step);
    edit(
      {
        flow: { ...draft.flow, steps: { ...draft.flow.steps, [stepId]: step } },
        positions: draft.positions,
      },
      field && `${stepId} ${field}`,
    );
  };

  async function run(fn: () => Promise<void>, ok: string, unsaved = false) {
    setError(null);
    setSaid(null);
    setBusy(true);
    try {
      await fn();
      setSaid({ text: ok });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_flow') {
        // the problems are of the stored flow, not of the one on the board
        if (unsaved) {
          setError(tr('flow.saveBeforeTurningOn'));
          return;
        }
        const found = (err.body.problems as Problem[] | undefined) ?? [];
        setProblems(found);
        showTab('flow');
        const steps = now.current.draft?.flow.steps ?? {};
        const waits = found.filter((p) => p.stepId && lacksAgent(steps[p.stepId] as Step));
        // the variable may be far from the block that was changed, and a phone draws the board too
        // small to read what a block asks: show where it is
        const lost = found.find((p) => p.code === 'unknown_variable')?.stepId ?? waits[0]?.stepId;
        if (lost) showPanel({ kind: 'step', id: lost });
        if (waits.length > 0 && waits.length === found.length) {
          setError(agentToChoose(tr, aiAgents?.length === 0));
          return;
        }
      } else if (err instanceof ApiError && err.code?.startsWith('invalid_')) showTab('settings');
      setError(botErrorText(tr, err instanceof ApiError ? err.code : undefined));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    const draft = now.current.draft;
    if (!draft || now.current.busy || storing.current) return;
    const hours: Record<string, string[]> = {};
    for (const d of weekdays(tr)) {
      const r = parseRanges((draft.hours[d.key] ?? []).join(','));
      if (r === null) {
        setError(hoursFormatText(tr));
        showTab('settings');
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
          // the field is hidden while the switch is off: it keeps the saved value
          continuous: draft.continuous
            ? { on: true, dailyMessages: Number(draft.dailyMessages) }
            : { ...(agent as AgentDetail).continuous, on: false },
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

  /** Ctrl/⌘ + S: keeps what is still being typed (a word in a list of words), then saves. */
  function saveByKey() {
    if (!canManage) return;
    const typing = document.activeElement;
    if (typing instanceof HTMLElement && typing.matches('input, textarea, select')) {
      flushSync(() => typing.blur());
      typing.focus({ preventScroll: true });
    }
    const { draft: d, saved: s } = now.current;
    if (JSON.stringify(d) !== JSON.stringify(s)) void save();
  }

  async function setActive(active: boolean) {
    await run(
      async () => {
        await api(`/bot-agents/${id}`, { method: 'PATCH', body: { active } });
        setAgent({ ...agent, active } as AgentDetail);
      },
      active ? tr('flow.agentTurnedOn') : tr('flow.agentTurnedOff'),
      savedFlow.current !== JSON.stringify(cleanFlow((now.current.draft as Draft).flow)),
    );
  }

  async function remove() {
    await run(async () => {
      await api(`/bot-agents/${id}`, { method: 'DELETE' });
      leaving.current = true;
      window.location.href = '/bots';
    }, tr('flow.deleted'));
  }

  const ids = orderedIds(draft.flow);
  const nameOf = (list: { id: string; name: string }[]) =>
    Object.fromEntries(list.map((x) => [x.id, x.name]));
  const names = {
    agents: nameOf(aiAgents ?? []),
    flows: nameOf(flows),
    tags: nameOf(tags),
    departments: nameOf(departments),
    stages: stageNames(funnels),
    pipelines: nameOf(funnels.length > 1 ? funnels : funnels.map((p) => ({ ...p, name: '' }))),
  };
  const light = testPath.length ? pathLight(tr, draft.flow, testPath) : null;
  const waiting = waitingStep(draft.flow, testState);
  const orphans = unreachableSteps(draft.flow);
  const boxes = testTrace.length ? traceBoxes(tr, testTrace, names, draft.flow) : null;
  const fieldLabels = Object.fromEntries(fields.map((f) => [f.key, f.label]));
  const loops = loopsWithoutWait(draft.flow);
  const flowProblems = problems.filter((p) => !p.stepId);
  /** The step panel and the builder take the same side: one at a time. */
  const showPanel = (p: PanelKind | null) => {
    if (p) setBuilder(false);
    setPanel(p);
  };
  /** The panels belong to the canvas: they go with it, and what they hold stays. */
  const showTab = (t: 'flow' | 'settings') => {
    if (t === 'settings') setPanel(null);
    setTab(t);
  };
  const openBuilder = () => {
    setPanel(null);
    setBuilder(true);
  };
  const test = () => {
    setProposed(null);
    showTab('flow');
    showPanel({ kind: 'test' });
  };
  /** Any link asks first while something is not saved, also the ones that do not reload the page. */
  const guard = (e: MouseEvent) => {
    const link = e.target instanceof Element ? e.target.closest('a[href]') : null;
    if (!(link instanceof HTMLAnchorElement) || !dirty) return;
    if (link.target === '_blank' || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setLeaveTo(link.href);
  };
  const settingsOpen = tab === 'settings';

  return (
    <main className="page bot-editor fe" onClickCapture={guard}>
      <header className="fe-top">
        <div className="fe-card fe-bar fe-where">
          <BackToFlows />
          <h1 title={agent.name}>{agent.name}</h1>
          {!canManage && (
            <span className={agent.active ? 'badge' : 'badge neutral'}>
              {agent.active ? tr('common.active') : tr('common.inactive')}
            </span>
          )}
          {dirty && (
            <span className="fe-unsaved" title={tr('flow.unsavedChanges')}>
              <span className="fe-word">{tr('flow.unsaved')}</span>
            </span>
          )}
          {!sheet && (
            <>
              <Sep />
              <Tabs
                tabs={[
                  { id: 'flow', label: tr('common.flow') },
                  { id: 'settings', label: tr('flow.settings') },
                ]}
                value={tab}
                onChange={showTab}
              />
            </>
          )}
        </div>
        {(canManage || sheet) && (
          <div className="fe-card fe-bar fe-actions">
            {canManage && !sheet && (
              <>
                <button
                  type="button"
                  className="builder-open"
                  aria-expanded={builder}
                  aria-label={tr('builder.useTheBuilder')}
                  onClick={openBuilder}
                >
                  <Icon name="spark" size={16} />
                  <span className="fe-word">{tr('builder.useTheBuilder')}</span>
                </button>
                <Tip label={tr('common.test')} shortcut="flow-test">
                  <button type="button" aria-expanded={panel?.kind === 'test'} onClick={test}>
                    <Icon name="play" size={15} /> {tr('common.test')}
                  </button>
                </Tip>
                <Sep />
                <Switch
                  label={tr('common.active')}
                  checked={agent.active}
                  busy={busy}
                  onChange={(next) => void setActive(next)}
                />
                <Sep />
              </>
            )}
            {canManage && (
              <Tip label={tr('common.save')} shortcut="flow-save">
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => void save()}
                >
                  {tr('common.save')}
                </button>
              </Tip>
            )}
            <MoreMenu
              name={agent.name}
              items={[
                ...(sheet
                  ? [
                      {
                        id: 'tab',
                        label: settingsOpen ? tr('flow.seeTheFlow') : tr('flow.settings'),
                        icon: <Icon name={settingsOpen ? 'bot' : 'settings'} size={16} />,
                        onSelect: () => showTab(settingsOpen ? 'flow' : 'settings'),
                      },
                    ]
                  : []),
                ...(sheet && canManage
                  ? [
                      {
                        id: 'builder',
                        label: tr('builder.useTheBuilder'),
                        icon: <Icon name="spark" size={16} />,
                        onSelect: openBuilder,
                      },
                      {
                        id: 'test',
                        label: tr('common.test'),
                        icon: <Icon name="play" size={16} />,
                        onSelect: test,
                      },
                      {
                        id: 'active',
                        label: tr('common.active'),
                        checked: agent.active,
                        disabled: busy,
                        onSelect: () => void setActive(!agent.active),
                      },
                    ]
                  : []),
                ...(canManage
                  ? [
                      {
                        id: 'delete',
                        label: tr('flow.deleteAgent'),
                        danger: true,
                        question: [
                          tr('flow.deleteTheAgentAgentThisCant', {
                            agent: agent.name,
                            deletedWithFlow: deletedWithFlow(
                              tr,
                              Array.isArray(webhooks) ? webhooks.map((w) => w.name) : [],
                            ),
                          }),
                          tr('flow.theNumbersAndGroupsAreLeft'),
                        ].join(' '),
                        confirmLabel: tr('common.delete'),
                        onSelect: remove,
                      },
                    ]
                  : []),
              ]}
            />
          </div>
        )}
      </header>

      <div className="fe-said">
        {error && (
          <p className="error" role="alert">
            {error}
            <button
              type="button"
              className="icon"
              aria-label={tr('common.close')}
              onClick={() => setError(null)}
            >
              <Icon name="close" size={16} />
            </button>
          </p>
        )}
        {!settingsOpen &&
          flowProblems.map((p) => (
            <p key={p.code} className="error">
              {problemTexts(tr)[p.code] ?? p.code}
            </p>
          ))}
        {said && (
          <p className="fe-card" role="status">
            {said.text}
            {said.undoable && history.past.length > 0 && (
              <button type="button" onClick={() => goBack(undo)}>
                {tr('flow.undo')} <Keycaps id="flow-undo" mac={mac} />
              </button>
            )}
          </p>
        )}
      </div>

      <BuilderHost
        me={me}
        workspaceId={agent.workspaceId}
        focus={{ kind: 'flow', id }}
        dirty={dirty}
        open={builder && canManage}
        onOpenChange={setBuilder}
        onStored={(items, undone) => {
          setProposed(null);
          if (undone && items.some((i) => i.id === id && i.created)) {
            leaving.current = true;
            window.location.href = '/bots';
          } else {
            setProblems([]);
            return load();
          }
          return undefined;
        }}
        onProposalChange={() => setProposed(null)}
        onStoring={(on) => {
          storing.current = on;
        }}
        onShowFlow={(item, names) => {
          setPanel(null);
          setProposed({ item, names });
          setTab('flow');
        }}
      >
        <section
          className="fe-stage"
          aria-label={tr('common.flow')}
          inert={settingsOpen}
          hidden={!!proposed}
        >
          <FlowBoard
            flow={draft.flow}
            positions={draft.positions}
            edit={edit}
            visible={!settingsOpen && !proposed}
            loads={loads}
            beside={builder && canManage}
            onCloseBeside={() => setBuilder(false)}
            canUndo={history.past.length > 0}
            canRedo={history.future.length > 0}
            onUndo={() => goBack(undo)}
            onRedo={() => goBack(redo)}
            onSave={saveByKey}
            onSay={(text, undoable) => setSaid({ text, ...(undoable ? { undoable } : {}) })}
            problems={problems}
            names={names}
            noAiAgents={aiAgents?.length === 0}
            entryText={tr('flow.whenItStepsInEntrylabel', {
              entrylabel: entryLabels(tr)[draft.mode],
            })}
            canManage={canManage}
            highlight={light}
            waiting={waiting}
            trace={boxes}
            onTrace={openEntry}
            show={shownStep}
            panel={panel}
            onPanel={showPanel}
            known={known}
            renderStep={(stepId) => (
              <StepFields
                id={stepId}
                step={draft.flow.steps[stepId] as Step}
                isStart={draft.flow.start === stepId}
                unreachable={orphans.includes(stepId)}
                endless={loops.includes(stepId)}
                ids={ids}
                tags={tags}
                fields={fields}
                aiAgents={aiAgents}
                flows={flows}
                credentials={credentials}
                funnels={funnels}
                people={people}
                dealFields={dealFields}
                departments={departments}
                maxMessages={Number(draft.maxMessages) || 20}
                problems={problems.filter((p) => p.stepId === stepId)}
                variables={stepVariables(tr, draft.flow, stepId, outside, fields, known)}
                readOnly={!canManage}
                onChange={(s) => setStep(stepId, s)}
                onStart={() => void setFlow({ ...draft.flow, start: stepId })}
              />
            )}
            trigger={
              <>
                <fieldset className="step-fields" disabled={!canManage}>
                  <legend className="sr">{tr('flow.trigger')}</legend>
                  <Fields>
                    {' '}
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
                  </Fields>
                  {(draft.mode === 'off_hours' || draft.mode === 'after_minutes') && (
                    <p className="muted">
                      {tr(
                        draft.mode === 'off_hours'
                          ? 'flow.theHoursAreInSettings'
                          : 'flow.theMinutesAreInSettings',
                      )}{' '}
                      <button type="button" className="link" onClick={() => showTab('settings')}>
                        {tr('flow.openSettings')}
                      </button>
                    </p>
                  )}
                  <label>
                    {tr('flow.startsAt')}
                    <select
                      value={draft.flow.steps[draft.flow.start] ? draft.flow.start : ''}
                      onChange={(e) => void setFlow({ ...draft.flow, start: e.target.value })}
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
                    workspaceId={agent.workspaceId}
                    items={webhooks}
                    onChanged={loadWebhooks}
                  />
                )}
              </>
            }
            tester={
              <Tester
                workspaceId={agent.workspaceId}
                flow={draft.flow}
                maxMessages={Number(draft.maxMessages) || 20}
                keywords={parseKeywords(draft.keywords.join(','))}
                onTurn={(path, state, first) => {
                  setTestPath((t) => (first ? path : [...t, ...path]));
                  setTestState(state);
                }}
                onProblems={setProblems}
                onTrace={setTestTrace}
                asked={askedEntry}
                names={names}
                fieldLabels={fieldLabels}
                onShowStep={(stepId) => {
                  if (sheet) setPanel(null);
                  setShownStep((s) => ({ id: stepId, seq: (s?.seq ?? 0) + 1 }));
                }}
              />
            }
          />
        </section>
        {proposed && !settingsOpen && (
          <section className="fe-stage fe-proposal" aria-label={tr('common.flow')}>
            <div className="fe-card fe-bar builder-bar" role="status">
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
              room={
                sheet || !builder
                  ? { top: TOP_ROOM }
                  : { top: TOP_ROOM, left: PREVIEW_ROOM, right: PANEL_ROOM }
              }
            />
          </section>
        )}
        <section
          className={`fe-settings${builder ? ' beside' : ''}`}
          aria-label={tr('flow.settings')}
          hidden={!settingsOpen}
        >
          <FlowSettings agent={agent} draft={draft} set={set} />
        </section>
      </BuilderHost>

      {leaveTo && (
        <ConfirmDialog
          label={tr('flow.leaveWithoutSaving')}
          question={tr('flow.leaveWithoutSavingText')}
          confirmLabel={tr('flow.leave')}
          onConfirm={() => {
            leaving.current = true;
            window.location.href = leaveTo;
          }}
          onClose={() => setLeaveTo(null)}
        />
      )}
    </main>
  );
}

/** The way out of the page: it has no menu at the side. */
function BackToFlows() {
  const tr = useT();
  return (
    <Tip label={tr('flow.backToFlows')}>
      <a className="fe-back" href="/bots" aria-label={tr('flow.backToFlows')}>
        <Icon name="back" size={18} />
      </a>
    </Tip>
  );
}

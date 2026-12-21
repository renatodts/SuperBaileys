'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type AgentDetail,
  botErrorText,
  cleanFlow,
  ENTRY_LABEL,
  type EntryMode,
  type Flow,
  PROBLEM_TEXT,
  type Problem,
  parseKeywords,
  parseRanges,
  rangesText,
  type SimState,
  type Step,
  unreachableSteps,
  WEEKDAYS,
} from '../../../lib/bots';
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
import type { FieldDef, TagDef } from '../../../lib/crm';
import type { Me } from '../../../lib/types';
import { TopBar } from '../../chrome';
import { ConfirmButton, ErrorLine } from '../../ui';
import { Icon } from '../../visual';
import type { Choice } from './ai-step';
import { FlowCanvas, type PanelKind } from './canvas';
import { StepFields } from './step-fields';
import { Tester } from './tester';

interface Draft {
  name: string;
  flow: Flow;
  mode: EntryMode;
  minutes: string;
  timezone: string;
  hours: Record<string, string>;
  maxMessages: string;
  reentryHours: string;
  simulate: boolean;
  delayMin: string;
  delayMax: string;
  keywords: string;
  /** Where the canvas draws each block (49-flow-canvas criterion 9). */
  positions: Positions;
}

function draftOf(a: AgentDetail): Draft {
  return {
    name: a.name,
    flow: structuredClone(a.flow),
    positions: positionsFor(a.flow, a.layout),
    mode: a.entry.mode,
    minutes: String(a.entry.minutes ?? 5),
    timezone: a.entry.timezone,
    hours: Object.fromEntries(WEEKDAYS.map((d) => [d.key, rangesText(a.entry.hours[d.key])])),
    maxMessages: String(a.maxMessages),
    reentryHours: String(a.reentryHours),
    simulate: a.simulate.on,
    delayMin: String(a.simulate.minSeconds),
    delayMax: String(a.simulate.maxSeconds),
    keywords: a.handoffKeywords.join(', '),
  };
}

/** Steps in the order the editor shows them: start first, then as they were added. */
const orderedIds = (flow: Flow) => [
  ...(flow.steps[flow.start] ? [flow.start] : []),
  ...Object.keys(flow.steps).filter((k) => k !== flow.start),
];

/** The agent's page (11-bot criteria 3-6, 23, 32-34): settings, numbers, the flow and "Testar". */
export function AgentEditor({ me, id }: { me: Me; id: string }) {
  const [agent, setAgent] = useState<AgentDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tags, setTags] = useState<TagDef[]>([]);
  const [fields, setFields] = useState<FieldDef[]>([]);
  const [aiAgents, setAiAgents] = useState<Choice[]>([]);
  const [flows, setFlows] = useState<Choice[]>([]);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [linked, setLinked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<PanelKind | null>(null);
  const [testPath, setTestPath] = useState<Visit[]>([]);
  const [testState, setTestState] = useState<SimState | null>(null);
  /** The layout as loaded or last saved: "Salvar" sends `layout` only when it differs. */
  const savedLayout = useRef<FlowLayout | null>(null);
  /** The flow as loaded or last saved (JSON): a move-only save leaves `flow_version` alone. */
  const savedFlow = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const a = await api<AgentDetail>(`/bot-agents/${id}`);
      setAgent(a);
      const d = draftOf(a);
      setDraft(d);
      savedLayout.current = layoutOf(d.flow, d.positions);
      savedFlow.current = JSON.stringify(cleanFlow(d.flow));
      setLinked(new Set(a.numbers.map((n) => n.id)));
      setFailed(false);
      const [t, f] = await Promise.all([
        api<TagDef[]>(`/tags?companyId=${a.companyId}`),
        api<FieldDef[]>(`/custom-fields?companyId=${a.companyId}`),
      ]);
      setTags(t);
      setFields(f);
      // "Chat com IA" and "Ir para outro bot" pick from these (16-ai-step criteria 1, 26)
      const [ais, list] = await Promise.all([
        api<Choice[]>(`/ai-agents?companyId=${a.companyId}`).catch(() => [] as Choice[]),
        api<{ items: Choice[] }>(`/bot-agents?companyId=${a.companyId}`).catch(() => ({
          items: [] as Choice[],
        })),
      ]);
      setAiAgents(ais.map((x) => ({ id: x.id, name: x.name })));
      setFlows(list.items.filter((x) => x.id !== a.id).map((x) => ({ id: x.id, name: x.name })));
    } catch {
      setFailed(true);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const hoursProblem = useMemo(
    () => (draft ? WEEKDAYS.some((d) => parseRanges(draft.hours[d.key] ?? '') === null) : false),
    [draft],
  );

  if (failed) {
    return (
      <div className="app">
        <TopBar me={me} current="bots" />
        <main className="page">
          <p className="empty">Não foi possível carregar o agente.</p>
        </main>
      </div>
    );
  }
  if (!agent || !draft) {
    return (
      <div className="app">
        <TopBar me={me} current="bots" />
        <main className="page">
          <p className="empty">Carregando…</p>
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
        setProblems((err.body.problems as Problem[] | undefined) ?? []);
      }
      setError(botErrorText(err instanceof ApiError ? err.code : undefined));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!draft) return;
    const hours: Record<string, string[]> = {};
    for (const d of WEEKDAYS) {
      const r = parseRanges(draft.hours[d.key] ?? '');
      if (r === null) {
        setError('Horário inválido: use o formato 08:00-18:00, separado por vírgulas.');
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
          handoffKeywords: parseKeywords(draft.keywords),
        },
      });
      savedLayout.current = layout;
      savedFlow.current = flowJson;
      const a = await api<AgentDetail>(`/bot-agents/${id}`);
      setAgent(a);
    }, 'Salvo.');
  }

  async function setActive(active: boolean) {
    await run(
      async () => {
        await api(`/bot-agents/${id}`, { method: 'PATCH', body: { active } });
        setAgent({ ...agent, active } as AgentDetail);
      },
      active ? 'Agente ativado.' : 'Agente desativado.',
    );
  }

  async function saveNumbers() {
    await run(async () => {
      await api(`/bot-agents/${id}/numbers`, { method: 'PUT', body: { numberIds: [...linked] } });
      const a = await api<AgentDetail>(`/bot-agents/${id}`);
      setAgent(a);
      setLinked(new Set(a.numbers.map((n) => n.id)));
    }, 'Números salvos.');
  }

  async function remove() {
    await run(async () => {
      await api(`/bot-agents/${id}`, { method: 'DELETE' });
      window.location.href = '/bots';
    }, 'Excluído.');
  }

  const ids = orderedIds(draft.flow);
  const nameOf = (list: { id: string; name: string }[]) =>
    Object.fromEntries(list.map((x) => [x.id, x.name]));
  const names = {
    agents: nameOf(aiAgents),
    flows: nameOf(flows),
    tags: nameOf(tags),
  };
  const light = testPath.length ? pathLight(draft.flow, testPath) : null;
  const waiting = waitingStep(draft.flow, testState);
  const orphans = unreachableSteps(draft.flow);
  const canManage = agent.canManage;
  const flowProblems = problems.filter((p) => !p.stepId);

  return (
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className="page bot-editor">
        <a className="back-link" href="/bots">
          <Icon name="back" size={16} /> Bots
        </a>
        <div className="sales-head">
          <div>
            <h1>{agent.name}</h1>
            <p className="muted">
              <span className={agent.active ? 'badge' : 'badge neutral'}>
                {agent.active ? 'Ativo' : 'Inativo'}
              </span>
            </p>
          </div>
          {canManage && (
            <div className="row-actions">
              <label className="check">
                <input
                  type="checkbox"
                  checked={agent.active}
                  disabled={busy}
                  onChange={(e) => void setActive(e.target.checked)}
                />
                Ativo
              </label>
              <button type="button" className="primary" disabled={busy} onClick={() => void save()}>
                Salvar
              </button>
            </div>
          )}
        </div>
        <ErrorLine error={error} />
        {notice && (
          <p className="notice" role="status">
            {notice}
          </p>
        )}

        <section className="bot-box" aria-label="Configuração">
          <h2>Configuração</h2>
          <div className="bot-grid">
            <label>
              Nome
              <input
                value={draft.name}
                maxLength={60}
                onChange={(e) => set({ name: e.target.value })}
              />
            </label>
            <label>
              Quando entra
              <select
                value={draft.mode}
                onChange={(e) => set({ mode: e.target.value as EntryMode })}
              >
                {(Object.keys(ENTRY_LABEL) as EntryMode[]).map((m) => (
                  <option key={m} value={m}>
                    {ENTRY_LABEL[m]}
                  </option>
                ))}
              </select>
            </label>
            {draft.mode === 'after_minutes' && (
              <label>
                Minutos sem resposta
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
              Limite de mensagens do bot por atendimento
              <input
                type="number"
                min={1}
                max={100}
                value={draft.maxMessages}
                onChange={(e) => set({ maxMessages: e.target.value })}
              />
            </label>
            <label>
              Voltar a atender depois de (horas)
              <input
                type="number"
                min={1}
                max={168}
                step={1}
                value={draft.reentryHours}
                onChange={(e) => set({ reentryHours: e.target.value })}
                aria-describedby="reentry-help"
              />
              <small id="reentry-help" className="muted">
                Depois que o bot termina um atendimento, ele só volta a atender a mesma conversa
                após esse tempo.
              </small>
            </label>
            <div className="wide simulate">
              <label className="check">
                <input
                  type="checkbox"
                  role="switch"
                  aria-checked={draft.simulate}
                  checked={draft.simulate}
                  onChange={(e) => set({ simulate: e.target.checked })}
                  aria-describedby="simulate-help"
                />
                Simular atendente
              </label>
              <small id="simulate-help" className="muted">
                Responde com uma pausa e mostra “digitando…” antes de cada mensagem, como uma
                pessoa.
              </small>
              {draft.simulate && (
                <div className="simulate-range">
                  <label>
                    Esperar de (segundos)
                    <input
                      type="number"
                      min={1}
                      max={120}
                      step={1}
                      value={draft.delayMin}
                      onChange={(e) => set({ delayMin: e.target.value })}
                    />
                  </label>
                  <label>
                    até (segundos)
                    <input
                      type="number"
                      min={1}
                      max={120}
                      step={1}
                      value={draft.delayMax}
                      onChange={(e) => set({ delayMax: e.target.value })}
                    />
                  </label>
                </div>
              )}
            </div>
            <label className="wide">
              Palavras que chamam um atendente
              <input
                value={draft.keywords}
                onChange={(e) => set({ keywords: e.target.value })}
                placeholder="atendente, humano, pessoa"
              />
            </label>
          </div>
          {draft.mode === 'off_hours' && (
            <fieldset className="hours">
              <legend>Horário de atendimento (o bot entra fora dele)</legend>
              <label>
                Fuso horário
                <input value={draft.timezone} onChange={(e) => set({ timezone: e.target.value })} />
              </label>
              {WEEKDAYS.map((d) => {
                const bad = parseRanges(draft.hours[d.key] ?? '') === null;
                return (
                  <label key={d.key}>
                    {d.label}
                    <input
                      value={draft.hours[d.key] ?? ''}
                      placeholder="Fechado"
                      aria-invalid={bad}
                      onChange={(e) => set({ hours: { ...draft.hours, [d.key]: e.target.value } })}
                    />
                  </label>
                );
              })}
              <p className="muted">
                Ex.: 08:00-12:00, 13:00-18:00. Um dia em branco fica fechado o dia todo.
              </p>
              {hoursProblem && <p className="error">Confira os horários marcados.</p>}
            </fieldset>
          )}
        </section>

        <section className="bot-box" aria-label="Números">
          <h2>Números</h2>
          <p className="muted">
            Desative a saudação e a mensagem de ausência do app WhatsApp Business neste número para
            o bot não ser interrompido.
          </p>
          {agent.companyNumbers.length === 0 ? (
            <p className="empty">Esta empresa ainda não tem números.</p>
          ) : (
            <ul className="number-picks">
              {agent.companyNumbers.map((n) => (
                <li key={n.id}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={linked.has(n.id)}
                      disabled={!canManage}
                      onChange={(e) => {
                        const next = new Set(linked);
                        if (e.target.checked) next.add(n.id);
                        else next.delete(n.id);
                        setLinked(next);
                      }}
                    />
                    {n.label}
                  </label>
                  {n.agentId && n.agentId !== agent.id && (
                    <span className="muted"> (ligado a outro agente: será movido)</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {canManage && agent.companyNumbers.length > 0 && (
            <button type="button" disabled={busy} onClick={() => void saveNumbers()}>
              Salvar números
            </button>
          )}
        </section>

        <section className="flow" aria-label="Fluxo">
          <h2>Fluxo</h2>
          {flowProblems.map((p) => (
            <p key={p.code} className="error">
              {PROBLEM_TEXT[p.code] ?? p.code}
            </p>
          ))}
          <FlowCanvas
            flow={draft.flow}
            positions={draft.positions}
            onChange={(f, p) => setFlow(f, p)}
            problems={problems}
            names={names}
            entryText={`Quando entra: ${ENTRY_LABEL[draft.mode]}`}
            canManage={canManage}
            highlight={light}
            waiting={waiting}
            panel={panel}
            onPanel={setPanel}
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
                maxMessages={Number(draft.maxMessages) || 20}
                problems={problems.filter((p) => p.stepId === stepId)}
                readOnly={!canManage}
                onChange={(s) => setStep(stepId, s)}
                onStart={() => setFlow({ ...draft.flow, start: stepId })}
                onRemove={() => {
                  const r = removeBlock(draft.flow, draft.positions, stepId);
                  setPanel(null);
                  setFlow(r.flow, r.positions);
                }}
              />
            )}
            trigger={
              <fieldset className="step-fields" disabled={!canManage}>
                <legend className="sr">Gatilho</legend>
                <label>
                  Quando entra
                  <select
                    value={draft.mode}
                    onChange={(e) => set({ mode: e.target.value as EntryMode })}
                  >
                    {(Object.keys(ENTRY_LABEL) as EntryMode[]).map((m) => (
                      <option key={m} value={m}>
                        {ENTRY_LABEL[m]}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Começa em
                  <select
                    value={draft.flow.steps[draft.flow.start] ? draft.flow.start : ''}
                    onChange={(e) => setFlow({ ...draft.flow, start: e.target.value })}
                  >
                    <option value="">Escolha um passo</option>
                    {ids.map((i) => (
                      <option key={i} value={i}>
                        {i}
                      </option>
                    ))}
                  </select>
                </label>
              </fieldset>
            }
            tester={
              <Tester
                companyId={agent.companyId}
                flow={draft.flow}
                maxMessages={Number(draft.maxMessages) || 20}
                keywords={parseKeywords(draft.keywords)}
                onTurn={(path, state, first) => {
                  setTestPath((t) => (first ? path : [...t, ...path]));
                  setTestState(state);
                }}
                onProblems={setProblems}
                onShowFlow={() => setPanel(null)}
              />
            }
          />
        </section>

        {canManage && (
          <section aria-label="Excluir agente" className="danger-zone">
            <h2>Excluir agente</h2>
            <p className="muted">
              Os números ficam sem bot e as conversas em andamento vão para "Aguardando".
            </p>
            <ConfirmButton
              label="Excluir agente"
              question={`Excluir o agente ${agent.name}? Isso não pode ser desfeito.`}
              confirmLabel="Excluir"
              onConfirm={remove}
            />
          </section>
        )}
      </main>
    </div>
  );
}

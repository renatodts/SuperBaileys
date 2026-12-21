'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  type AgentDetail,
  blankStep,
  botErrorText,
  cleanFlow,
  ENTRY_LABEL,
  type EntryMode,
  type Flow,
  newStepId,
  PROBLEM_TEXT,
  type Problem,
  parseKeywords,
  parseRanges,
  rangesText,
  removeStep,
  STEP_LABEL,
  type Step,
  type StepType,
  unreachableSteps,
  WEEKDAYS,
} from '../../../lib/bots';
import { ApiError, api } from '../../../lib/client';
import type { FieldDef, TagDef } from '../../../lib/crm';
import type { Me } from '../../../lib/types';
import { TopBar } from '../../chrome';
import { ConfirmButton, ErrorLine } from '../../ui';
import { Icon } from '../../visual';
import { AiStepFields, BridgeFields, type Choice } from './ai-step';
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
}

function draftOf(a: AgentDetail): Draft {
  return {
    name: a.name,
    flow: structuredClone(a.flow),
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

  const load = useCallback(async () => {
    try {
      const a = await api<AgentDetail>(`/bot-agents/${id}`);
      setAgent(a);
      setDraft(draftOf(a));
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
  const setFlow = (flow: Flow) => set({ flow });
  const setStep = (stepId: string, step: Step) =>
    setFlow({ ...draft.flow, steps: { ...draft.flow.steps, [stepId]: step } });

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
    await run(async () => {
      setProblems([]);
      await api(`/bot-agents/${id}`, {
        method: 'PATCH',
        body: {
          name: draft.name,
          flow: cleanFlow(draft.flow),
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

  function addStep() {
    if (!draft) return;
    const stepId = newStepId(draft.flow);
    setFlow({
      ...draft.flow,
      start: draft.flow.steps[draft.flow.start] ? draft.flow.start : stepId,
      steps: { ...draft.flow.steps, [stepId]: blankStep('message') },
    });
  }

  const ids = orderedIds(draft.flow);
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

        <div className="flow-layout">
          <section className="flow" aria-label="Fluxo">
            <h2>Fluxo</h2>
            {flowProblems.map((p) => (
              <p key={p.code} className="error">
                {PROBLEM_TEXT[p.code] ?? p.code}
              </p>
            ))}
            {ids.length === 0 && <p className="empty">Nenhum passo. Adicione o primeiro.</p>}
            <ol className="steps">
              {ids.map((stepId) => (
                <StepCard
                  key={stepId}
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
                  onChange={(s) => setStep(stepId, s)}
                  onStart={() => setFlow({ ...draft.flow, start: stepId })}
                  onRemove={() => setFlow(removeStep(draft.flow, stepId))}
                />
              ))}
            </ol>
            {canManage && (
              <button type="button" onClick={addStep}>
                <Icon name="plus" size={16} /> Adicionar passo
              </button>
            )}
          </section>
          <Tester
            companyId={agent.companyId}
            flow={draft.flow}
            maxMessages={Number(draft.maxMessages) || 20}
            keywords={parseKeywords(draft.keywords)}
          />
        </div>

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

function NextSelect({
  label,
  value,
  ids,
  self,
  optional,
  onChange,
}: {
  label: string;
  value: string | undefined;
  ids: string[];
  self: string;
  optional?: boolean;
  onChange: (v: string) => void;
}) {
  return (
    <label>
      {label}
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">
          {optional ? 'Fim do fluxo (atendente assume)' : 'Escolha um passo'}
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

function StepCard({
  id,
  step,
  isStart,
  unreachable,
  ids,
  tags,
  fields,
  aiAgents,
  flows,
  maxMessages,
  problems,
  onChange,
  onStart,
  onRemove,
}: {
  id: string;
  step: Step;
  isStart: boolean;
  unreachable: boolean;
  ids: string[];
  tags: TagDef[];
  fields: FieldDef[];
  aiAgents: Choice[];
  flows: Choice[];
  maxMessages: number;
  problems: Problem[];
  onChange: (s: Step) => void;
  onStart: () => void;
  onRemove: () => void;
}) {
  const text = (
    label: string,
    value: string | undefined,
    required: boolean,
    set: (v: string) => void,
  ) => (
    <label className="wide">
      {label}
      <textarea
        rows={3}
        maxLength={4096}
        value={value ?? ''}
        required={required}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  );
  return (
    <li className={problems.length > 0 ? 'step bad' : 'step'} aria-label={`Passo ${id}`}>
      <header>
        <strong>{id}</strong>
        {isStart ? (
          <span className="badge">Início</span>
        ) : (
          <button type="button" className="link" onClick={onStart}>
            Começar aqui
          </button>
        )}
        <select
          aria-label="Tipo do passo"
          value={step.type}
          onChange={(e) => onChange(blankStep(e.target.value as StepType, step))}
        >
          {(Object.keys(STEP_LABEL) as StepType[]).map((t) => (
            <option key={t} value={t}>
              {STEP_LABEL[t]}
            </option>
          ))}
        </select>
        <button type="button" className="link" onClick={onRemove}>
          Remover
        </button>
      </header>
      {unreachable && (
        <p className="step-warn" role="status">
          Nenhum passo leva a este. Ele fica salvo, mas o bot nunca chega aqui.
        </p>
      )}
      {problems.map((p) => (
        <p key={p.code} className="error">
          {PROBLEM_TEXT[p.code] ?? p.code}
        </p>
      ))}
      <div className="bot-grid">
        {step.type === 'message' && (
          <>
            {text('Texto', step.text, true, (v) => onChange({ ...step, text: v }))}
            <NextSelect
              label="Vai para"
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
            {text('Pergunta do menu', step.text, true, (v) => onChange({ ...step, text: v }))}
            <div className="wide options">
              {step.options.map((o, i) => (
                <div className="option" key={`${id}-${i.toString()}`}>
                  <span className="muted">{i + 1}.</span>
                  <input
                    aria-label={`Opção ${i + 1}`}
                    value={o.label}
                    maxLength={60}
                    placeholder="Texto da opção"
                    onChange={(e) =>
                      onChange({
                        ...step,
                        options: step.options.map((x, j) =>
                          j === i ? { ...x, label: e.target.value } : x,
                        ),
                      })
                    }
                  />
                  <NextSelect
                    label="Vai para"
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
                  <button
                    type="button"
                    className="link"
                    disabled={step.options.length <= 1}
                    onClick={() =>
                      onChange({ ...step, options: step.options.filter((_, j) => j !== i) })
                    }
                  >
                    Remover opção
                  </button>
                </div>
              ))}
              {step.options.length < 10 && (
                <button
                  type="button"
                  onClick={() =>
                    onChange({ ...step, options: [...step.options, { label: '', next: '' }] })
                  }
                >
                  Adicionar opção
                </button>
              )}
            </div>
            {text('Resposta quando o cliente erra a opção (opcional)', step.invalid, false, (v) =>
              onChange({ ...step, invalid: v }),
            )}
          </>
        )}
        {step.type === 'question' && (
          <>
            {text('Pergunta', step.text, true, (v) => onChange({ ...step, text: v }))}
            <label>
              Guardar a resposta em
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
                <option value="name">Nome do contato</option>
                {fields.map((f) => (
                  <option key={f.key} value={`field:${f.key}`}>
                    Campo: {f.label}
                  </option>
                ))}
                <option value="var">Variável do atendimento</option>
              </select>
            </label>
            {step.save.to === 'var' && (
              <label>
                Nome da variável (use {'{{nome_da_variavel}}'} nos textos)
                <input
                  value={step.save.name}
                  maxLength={40}
                  pattern="[a-z][a-z0-9_]*"
                  onChange={(e) =>
                    onChange({ ...step, save: { to: 'var', name: e.target.value.toLowerCase() } })
                  }
                />
              </label>
            )}
            <NextSelect
              label="Vai para"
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
              Verificar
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
                <option value="var">Variável</option>
                <option value="field">Campo do contato</option>
                <option value="name">Nome do contato</option>
                <option value="tag">Etiqueta do contato</option>
              </select>
            </label>
            {step.when.source === 'var' && (
              <label>
                Variável
                <input
                  value={step.when.key ?? ''}
                  onChange={(e) =>
                    onChange({ ...step, when: { ...step.when, key: e.target.value } })
                  }
                />
              </label>
            )}
            {step.when.source === 'field' && (
              <label>
                Campo
                <select
                  value={step.when.key ?? ''}
                  onChange={(e) =>
                    onChange({ ...step, when: { ...step.when, key: e.target.value } })
                  }
                >
                  <option value="">Escolha</option>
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
                Tem a etiqueta
                <select
                  value={step.when.key ?? ''}
                  onChange={(e) =>
                    onChange({
                      ...step,
                      when: { ...step.when, key: e.target.value, op: 'has_tag' },
                    })
                  }
                >
                  <option value="">Escolha</option>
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
                  Regra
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
                    <option value="equals">é igual a</option>
                    <option value="contains">contém</option>
                    <option value="filled">está preenchido</option>
                  </select>
                </label>
                {step.when.op !== 'filled' && (
                  <label>
                    Valor
                    <input
                      value={step.when.value ?? ''}
                      maxLength={200}
                      onChange={(e) =>
                        onChange({ ...step, when: { ...step.when, value: e.target.value } })
                      }
                    />
                  </label>
                )}
              </>
            )}
            <NextSelect
              label="Se sim, vai para"
              value={step.yes}
              ids={ids}
              self={id}
              onChange={(v) => onChange({ ...step, yes: v })}
            />
            <NextSelect
              label="Se não, vai para"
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
              Adicionar a etiqueta
              <select
                value={step.tagId}
                onChange={(e) => onChange({ ...step, tagId: e.target.value })}
              >
                <option value="">Escolha</option>
                {tags.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <NextSelect
              label="Vai para"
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
            maxMessages={maxMessages}
            onChange={onChange}
          />
        )}
        {step.type === 'bridge' && <BridgeFields step={step} flows={flows} onChange={onChange} />}
        {step.type === 'handoff' &&
          text('Mensagem antes de transferir (opcional)', step.text, false, (v) =>
            onChange({ ...step, text: v }),
          )}
        {step.type === 'end' && (
          <>
            {text('Mensagem de despedida (opcional)', step.text, false, (v) =>
              onChange({ ...step, text: v }),
            )}
            <label className="check">
              <input
                type="checkbox"
                checked={step.resolve === true}
                onChange={(e) => onChange({ ...step, resolve: e.target.checked })}
              />
              Resolver a conversa
            </label>
          </>
        )}
      </div>
    </li>
  );
}

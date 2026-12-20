'use client';

import Link from 'next/link';
import {
  AI_TURNS_DEFAULT,
  type AiRoute,
  fieldsText,
  parseFields,
  type Step,
} from '../../../lib/bots';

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

/** "Chat com IA" (16-ai-step criteria 1, 2, 36, 40): agent, goal, opening, routes, limits. */
export function AiStepFields({
  id,
  step,
  ids,
  aiAgents,
  maxMessages,
  onChange,
}: {
  id: string;
  step: AiStep;
  ids: string[];
  aiAgents: Choice[];
  maxMessages: number;
  onChange: (s: Step) => void;
}) {
  const setRoute = (i: number, r: Partial<AiRoute>) =>
    onChange({ ...step, routes: step.routes.map((x, j) => (j === i ? { ...x, ...r } : x)) });
  const turns = step.maxTurns ?? AI_TURNS_DEFAULT;
  return (
    <>
      {aiAgents.length === 0 ? (
        <p className="muted">
          Agente de IA: Nenhum agente de IA nesta empresa. Crie um em{' '}
          <Link href="/bots/ai">Agentes de IA</Link>.
        </p>
      ) : (
        <label>
          Agente de IA
          <select
            value={step.agentId}
            onChange={(e) => onChange({ ...step, agentId: e.target.value })}
          >
            <option value="">Escolha</option>
            {aiAgents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="wide">
        Objetivo desta etapa
        <textarea
          rows={3}
          maxLength={2000}
          value={step.goal}
          required
          placeholder="Ex.: entender o produto, informar o preço e fechar o pedido"
          onChange={(e) => onChange({ ...step, goal: e.target.value })}
        />
      </label>
      <label className="wide">
        Mensagem de abertura (opcional)
        <textarea
          rows={2}
          maxLength={4096}
          value={step.opening ?? ''}
          placeholder="Sem abertura, o agente fala primeiro com base na conversa."
          onChange={(e) => onChange({ ...step, opening: e.target.value })}
        />
      </label>
      <fieldset className="wide routes">
        <legend>Rotas</legend>
        <p className="muted">
          O agente chama uma rota quando a conversa chega a um final. Os campos que a rota pede
          viram variáveis do fluxo, como {'{{produto}}'}.
        </p>
        {step.routes.map((r, i) => (
          <fieldset className="route" key={`${id}-r${i.toString()}`} aria-label={`Rota ${i + 1}`}>
            <label>
              Nome
              <input
                value={r.name}
                maxLength={30}
                placeholder="pedido_fechado"
                pattern="[a-z][a-z0-9_]*"
                onChange={(e) =>
                  setRoute(i, { name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })
                }
              />
            </label>
            <label className="wide">
              Quando usar
              <input
                value={r.when}
                maxLength={300}
                placeholder="quando o cliente confirmar a compra"
                onChange={(e) => setRoute(i, { when: e.target.value })}
              />
            </label>
            <label>
              Campos que a rota pede
              <input
                // keyed by its value: after "Remover" the route that moves up shows its own fields
                key={`${i.toString()}-${fieldsText(r)}`}
                defaultValue={fieldsText(r)}
                placeholder="produto, valor"
                onBlur={(e) => {
                  const fields = parseFields(e.target.value);
                  setRoute(i, fields.length ? { fields } : { fields: [] });
                }}
              />
            </label>
            <StepSelect
              label="Vai para"
              value={r.next}
              ids={ids}
              self={id}
              empty="Escolha um passo"
              onChange={(v) => setRoute(i, { next: v })}
            />
            <button
              type="button"
              className="link"
              onClick={() => onChange({ ...step, routes: step.routes.filter((_, j) => j !== i) })}
            >
              Remover
            </button>
          </fieldset>
        ))}
        {step.routes.length < 10 && (
          <button
            type="button"
            onClick={() =>
              onChange({ ...step, routes: [...step.routes, { name: '', when: '', next: '' }] })
            }
          >
            Adicionar rota
          </button>
        )}
        <p className="muted">Atendente: sempre disponível, transfere para um atendente</p>
      </fieldset>
      <label>
        Máximo de respostas da IA
        <input
          type="number"
          min={1}
          max={50}
          value={step.maxTurns ?? AI_TURNS_DEFAULT}
          onChange={(e) => onChange({ ...step, maxTurns: Number(e.target.value) })}
        />
      </label>
      <StepSelect
        label="Sem decisão vai para"
        value={step.noDecision}
        ids={ids}
        self={id}
        empty="Transferir para atendente"
        onChange={(v) => onChange({ ...step, noDecision: v || undefined } as AiStep)}
      />
      {turns > maxMessages && (
        <p className="step-warn wide" role="status">
          O limite de mensagens do bot ({maxMessages}) é menor que o máximo de respostas desta
          etapa.
        </p>
      )}
    </>
  );
}

/** "Ir para outro bot" (criterion 26). */
export function BridgeFields({
  step,
  flows,
  onChange,
}: {
  step: BridgeStep;
  flows: Choice[];
  onChange: (s: Step) => void;
}) {
  const target = flows.find((f) => f.id === step.flowId);
  return (
    <>
      <label>
        Fluxo
        <select value={step.flowId} onChange={(e) => onChange({ ...step, flowId: e.target.value })}>
          <option value="">Escolha</option>
          {flows.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </label>
      {target && (
        <p className="muted wide">A conversa continua no fluxo {target.name}, com as variáveis.</p>
      )}
      {flows.length === 0 && <p className="muted wide">Nenhum outro fluxo nesta empresa.</p>}
    </>
  );
}

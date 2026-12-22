'use client';

import Link from 'next/link';
import type { DealFill, DealStep, Step } from '../../../lib/bots';
import { dealUsesAi } from '../../../lib/deal-step';
import type { Funnel } from '../../../lib/sales';
import { StageOptions } from '../../sales/funnels';
import type { Choice } from './ai-step';

const WRITTEN = 'Texto ou variável';
const BY_AI = 'IA preenche pela conversa';

/** What a filled field shows under its "Como preencher": the text, or a hint for the AI. */
function FillInput({
  name,
  fill,
  placeholder,
  onChange,
}: {
  name: string;
  fill: DealFill;
  placeholder: string;
  onChange: (f: DealFill) => void;
}) {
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
      {name}: orientação para a IA (opcional)
      <input
        value={fill.about ?? ''}
        maxLength={200}
        onChange={(e) => onChange({ from: 'ai', about: e.target.value })}
      />
    </label>
  );
}

const blankFill = (from: string): DealFill =>
  from === 'ai' ? { from: 'ai' } : { from: 'text', text: '' };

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
  const { value, stage } = step;
  const picked = stage?.from === 'stage' ? stage.id : '';
  // 63-sales-pipelines criteria 15, 16: a picked stage says its funnel, also in a flow saved before
  const several = funnels.length > 1;
  const pipelineId =
    step.pipelineId || funnels.find((p) => p.stages.some((s) => s.id === picked))?.id || '';
  const known = funnels.some((p) => p.id === pipelineId);
  const shown = known
    ? funnels.filter((p) => p.id === pipelineId)
    : funnels.filter((p) => p.isDefault || !several);
  function setFunnel(id: string) {
    const { pipelineId: _old, stage: was, ...rest } = step;
    // a picked stage is of the funnel left behind; a written one is looked up in the new funnel
    const kept = was && was.from !== 'stage' ? { stage: was } : {};
    onChange({ ...rest, ...kept, ...(id ? { pipelineId: id } : {}) });
  }
  function setStage(v: string) {
    const { stage: _old, ...others } = step;
    const funnel = funnels.find((p) => p.stages.some((s) => s.id === v))?.id ?? pipelineId;
    const rest = { ...others, ...(several && funnel ? { pipelineId: funnel } : {}) };
    if (!v) onChange(rest);
    else if (v === '$text' || v === '$ai') onChange({ ...rest, stage: blankFill(v.slice(1)) });
    else onChange({ ...rest, stage: { from: 'stage', id: v } });
  }
  function setValue(v: string) {
    const { value: _old, ...rest } = step;
    onChange(v ? { ...rest, value: blankFill(v) } : rest);
  }
  return (
    <>
      <p className="muted wide">
        Cria um negócio do cliente no funil de vendas, depois que a mensagem do bot é enviada. Em
        grupos, este passo é pulado. Um negócio aberto com o mesmo título não é repetido.
      </p>
      <label>
        Como preencher o título
        <select
          value={step.title.from}
          onChange={(e) => onChange({ ...step, title: blankFill(e.target.value) })}
        >
          <option value="text">{WRITTEN}</option>
          <option value="ai">{BY_AI}</option>
        </select>
      </label>
      <FillInput
        name="Título"
        fill={step.title}
        placeholder="Pedido de {{nome}}"
        onChange={(title) => onChange({ ...step, title })}
      />
      <label>
        Como preencher o valor
        <select value={value?.from ?? ''} onChange={(e) => setValue(e.target.value)}>
          <option value="">Sem valor</option>
          <option value="text">{WRITTEN}</option>
          <option value="ai">{BY_AI}</option>
        </select>
      </label>
      {value && (
        <FillInput
          name="Valor em reais"
          fill={value}
          placeholder="349,90 ou {{total}}"
          onChange={(v) => onChange({ ...step, value: v })}
        />
      )}
      {(several || (step.pipelineId && !known)) && (
        <label>
          Funil
          <select value={pipelineId} onChange={(e) => setFunnel(e.target.value)}>
            <option value="">Funil padrão</option>
            {pipelineId && !known && <option value={pipelineId}>Funil não encontrado</option>}
            {funnels.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Etapa do funil
        <select
          value={!stage ? '' : stage.from === 'stage' ? stage.id : `$${stage.from}`}
          onChange={(e) => setStage(e.target.value)}
        >
          <option value="">Primeira etapa</option>
          <StageOptions
            funnels={shown}
            current={picked ? { id: picked, name: 'Etapa não encontrada' } : undefined}
          />
          <option value="$text">{WRITTEN}</option>
          <option value="$ai">{BY_AI}</option>
        </select>
      </label>
      {stage && stage.from !== 'stage' && (
        <FillInput
          name="Nome da etapa"
          fill={stage}
          placeholder="{{etapa}}"
          onChange={(s) => onChange({ ...step, stage: s })}
        />
      )}
      {dealUsesAi(step) &&
        (aiAgents.length === 0 ? (
          <p className="muted">
            Nenhum agente de IA nesta empresa. Crie um em <Link href="/bots/ai">Agentes de IA</Link>
            .
          </p>
        ) : (
          <label>
            Agente de IA
            <select
              value={step.agentId ?? ''}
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
        ))}
    </>
  );
}

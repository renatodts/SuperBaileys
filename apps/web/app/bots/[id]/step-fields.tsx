'use client';

import { Switch } from '@superbaileys/ui';
import {
  blankStep,
  PROBLEM_TEXT,
  type Problem,
  STEP_LABEL,
  type Step,
  type StepType,
} from '../../../lib/bots';
import type { Credential } from '../../../lib/credentials';
import type { FieldDef, TagDef } from '../../../lib/crm';
import type { Funnel } from '../../../lib/sales';
import { AiStepFields, BridgeFields, type Choice } from './ai-step';
import { DealStepFields } from './deal-step';
import { HttpStepFields } from './http-step';

function NextSelect({
  label,
  value,
  ids,
  self,
  optional,
  empty = 'Fim do fluxo (atendente assume)',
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
  return (
    <label>
      {label}
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">{optional ? empty : 'Escolha um passo'}</option>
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
  ids,
  tags,
  fields,
  aiAgents,
  flows,
  credentials,
  funnels,
  maxMessages,
  problems,
  onChange,
  onStart,
  onRemove,
  readOnly,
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
  credentials: Pick<Credential, 'id' | 'name' | 'host'>[];
  funnels: Funnel[];
  maxMessages: number;
  problems: Problem[];
  onChange: (s: Step) => void;
  onStart: () => void;
  onRemove: () => void;
  readOnly?: boolean;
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
    <fieldset className="step-fields" disabled={readOnly}>
      <legend className="sr">Passo {id}</legend>
      <header>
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
          Nenhum bloco leva a este.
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
        {step.type === 'http' && (
          <>
            <HttpStepFields step={step} credentials={credentials} onChange={onChange} />
            <NextSelect
              label="Deu certo, vai para"
              value={step.next}
              ids={ids}
              self={id}
              optional
              onChange={(v) => onChange({ ...step, next: v })}
            />
            <NextSelect
              label="Deu erro, vai para"
              value={step.error}
              ids={ids}
              self={id}
              optional
              empty="Atendente assume"
              onChange={(v) => onChange({ ...step, error: v })}
            />
          </>
        )}
        {step.type === 'deal' && (
          <>
            <DealStepFields step={step} funnels={funnels} aiAgents={aiAgents} onChange={onChange} />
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
        {step.type === 'handoff' &&
          text('Mensagem antes de transferir (opcional)', step.text, false, (v) =>
            onChange({ ...step, text: v }),
          )}
        {step.type === 'end' && (
          <>
            {text('Mensagem de despedida (opcional)', step.text, false, (v) =>
              onChange({ ...step, text: v }),
            )}
            <Switch
              label="Resolver a conversa"
              checked={step.resolve === true}
              onChange={(next) => onChange({ ...step, resolve: next })}
            />
          </>
        )}
      </div>
    </fieldset>
  );
}

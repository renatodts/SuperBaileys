'use client';

import Link from 'next/link';
import {
  HTTP_HEADERS_MAX,
  HTTP_METHODS,
  HTTP_SAVES_MAX,
  type HttpMethod,
  type HttpStep,
  type Step,
  siteOf,
} from '../../../lib/bots';
import type { Credential } from '../../../lib/credentials';
import { Icon } from '../../visual';

/** "Requisição HTTP" (51-http-integrations criterion 7), without its two "vai para" fields. */
export function HttpStepFields({
  step,
  credentials,
  onChange,
}: {
  step: HttpStep;
  credentials: Pick<Credential, 'id' | 'name' | 'host'>[];
  onChange: (s: Step) => void;
}) {
  const headers = step.headers ?? [];
  const save = step.save ?? [];
  const setHeader = (i: number, h: Partial<{ name: string; value: string }>) =>
    onChange({ ...step, headers: headers.map((x, j) => (j === i ? { ...x, ...h } : x)) });
  const setSave = (i: number, v: Partial<{ path: string; name: string }>) =>
    onChange({ ...step, save: save.map((x, j) => (j === i ? { ...x, ...v } : x)) });
  const known = credentials.some((c) => c.id === step.credentialId);

  function pick(id: string) {
    const host = credentials.find((c) => c.id === id)?.host;
    onChange({
      ...step,
      credentialId: id,
      // the credential already says which system is called
      ...(host && !siteOf(step.url) ? { url: `https://${host}/` } : {}),
    });
  }

  return (
    <>
      <label>
        Método
        <select
          value={step.method}
          onChange={(e) => onChange({ ...step, method: e.target.value as HttpMethod })}
        >
          {HTTP_METHODS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </label>
      <label>
        Endereço
        <input
          value={step.url}
          maxLength={2000}
          inputMode="url"
          placeholder="https://api.loja.com.br/pedidos/{{numero}}"
          onChange={(e) => onChange({ ...step, url: e.target.value })}
        />
      </label>
      <label>
        Credencial
        <select value={step.credentialId ?? ''} onChange={(e) => pick(e.target.value)}>
          <option value="">Sem credencial</option>
          {credentials.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} · {c.host}
            </option>
          ))}
          {step.credentialId && !known && (
            <option value={step.credentialId}>Credencial não encontrada</option>
          )}
        </select>
      </label>
      {credentials.length === 0 && (
        <p className="muted">
          Se o sistema pede acesso, guarde-o em <Link href="/bots/credentials">Credenciais</Link>.
        </p>
      )}
      <fieldset className="mcp-headers">
        <legend>Cabeçalhos (opcional)</legend>
        {headers.map((h, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id of their own
          <div className="mcp-header" key={i}>
            <input
              aria-label={`Nome do cabeçalho ${i + 1}`}
              value={h.name}
              maxLength={100}
              placeholder="X-Loja"
              onChange={(e) => setHeader(i, { name: e.target.value })}
            />
            <input
              aria-label={`Valor do cabeçalho ${i + 1}`}
              value={h.value}
              maxLength={1000}
              onChange={(e) => setHeader(i, { value: e.target.value })}
            />
            <button
              type="button"
              aria-label={`Remover cabeçalho ${i + 1}`}
              onClick={() => onChange({ ...step, headers: headers.filter((_, j) => j !== i) })}
            >
              <Icon name="close" />
            </button>
          </div>
        ))}
        {headers.length < HTTP_HEADERS_MAX && (
          <button
            type="button"
            onClick={() => onChange({ ...step, headers: [...headers, { name: '', value: '' }] })}
          >
            <Icon name="plus" />
            Adicionar cabeçalho
          </button>
        )}
        <span className="muted">Para chaves e senhas, use uma credencial.</span>
      </fieldset>
      {step.method !== 'GET' && (
        <label className="wide">
          Corpo (JSON)
          <textarea
            rows={5}
            maxLength={8000}
            spellCheck={false}
            value={step.body ?? ''}
            placeholder={'{"cliente": "{{nome}}"}'}
            onChange={(e) => onChange({ ...step, body: e.target.value })}
          />
        </label>
      )}
      <fieldset className="mcp-headers">
        <legend>Salvar da resposta (opcional)</legend>
        {save.map((v, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id of their own
          <div className="mcp-header" key={i}>
            <input
              aria-label={`Campo da resposta ${i + 1}`}
              value={v.path}
              maxLength={200}
              placeholder="pedido.status"
              onChange={(e) => setSave(i, { path: e.target.value })}
            />
            <input
              aria-label={`Variável ${i + 1}`}
              value={v.name}
              maxLength={40}
              placeholder="status"
              onChange={(e) => setSave(i, { name: e.target.value.toLowerCase() })}
            />
            <button
              type="button"
              aria-label={`Remover variável ${i + 1}`}
              onClick={() => onChange({ ...step, save: save.filter((_, j) => j !== i) })}
            >
              <Icon name="close" />
            </button>
          </div>
        ))}
        {save.length < HTTP_SAVES_MAX && (
          <button
            type="button"
            onClick={() => onChange({ ...step, save: [...save, { path: '', name: '' }] })}
          >
            <Icon name="plus" />
            Adicionar variável
          </button>
        )}
        <span className="muted">
          À esquerda, o campo da resposta; à direita, a variável para usar nos próximos passos, como{' '}
          {'{{status}}'}.
        </span>
      </fieldset>
    </>
  );
}

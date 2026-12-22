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
import { useT } from '../../i18n';
import { Hint } from '../../ui';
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
  const tr = useT();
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
        {tr('flow.method')}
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
        {tr('flow.address')}
        <input
          value={step.url}
          maxLength={2000}
          inputMode="url"
          placeholder={tr('flow.httpsApiStoreComOrdersNumber')}
          onChange={(e) => onChange({ ...step, url: e.target.value })}
        />
      </label>
      <label>
        {tr('flow.credential')}
        <select value={step.credentialId ?? ''} onChange={(e) => pick(e.target.value)}>
          <option value="">{tr('flow.noCredential')}</option>
          {credentials.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} · {c.host}
            </option>
          ))}
          {step.credentialId && !known && (
            <option value={step.credentialId}>{tr('flow.credentialNotFound')}</option>
          )}
        </select>
      </label>
      {credentials.length === 0 && (
        <p className="muted">
          {tr('flow.ifTheSystemAsksForAccess')}{' '}
          <Link href="/bots/credentials">{tr('common.credentials')}</Link>.
        </p>
      )}
      <fieldset className="mcp-headers">
        <legend>{tr('flow.headers')}</legend>
        {headers.map((h, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id of their own
          <div className="mcp-header" key={i}>
            <input
              aria-label={tr('flow.headerNameI', { i: i + 1 })}
              value={h.name}
              maxLength={100}
              placeholder="X-Loja"
              onChange={(e) => setHeader(i, { name: e.target.value })}
            />
            <input
              aria-label={tr('flow.headerValueI', { i: i + 1 })}
              value={h.value}
              maxLength={1000}
              onChange={(e) => setHeader(i, { value: e.target.value })}
            />
            <button
              type="button"
              aria-label={tr('flow.removeHeaderI', { i: i + 1 })}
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

            {tr('flow.addHeader')}
          </button>
        )}
        <span className="muted">{tr('flow.forKeysAndPasswordsUseA')}</span>
      </fieldset>
      {step.method !== 'GET' && (
        <label className="wide">
          {tr('flow.body')}
          <textarea
            aria-describedby="http-body-help"
            rows={5}
            maxLength={8000}
            spellCheck={false}
            value={step.body ?? ''}
            placeholder={tr('flow.customerNome')}
            onChange={(e) => onChange({ ...step, body: e.target.value })}
          />
          <Hint id="http-body-help">{tr('flow.inJson')}</Hint>
        </label>
      )}
      <fieldset className="mcp-headers">
        <legend>{tr('flow.saveFromTheResponse')}</legend>
        {save.map((v, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id of their own
          <div className="mcp-header" key={i}>
            <input
              aria-label={tr('flow.responseFieldI', { i: i + 1 })}
              value={v.path}
              maxLength={200}
              placeholder={tr('flow.orderStatus')}
              onChange={(e) => setSave(i, { path: e.target.value })}
            />
            <input
              aria-label={tr('flow.variableI', { i: i + 1 })}
              value={v.name}
              maxLength={40}
              placeholder="status"
              onChange={(e) => setSave(i, { name: e.target.value.toLowerCase() })}
            />
            <button
              type="button"
              aria-label={tr('flow.removeVariableI', { i: i + 1 })}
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

            {tr('flow.addVariable')}
          </button>
        )}
        <span className="muted">
          {tr('flow.onTheLeftTheResponseField')} {'{{status}}'}.
        </span>
      </fieldset>
    </>
  );
}

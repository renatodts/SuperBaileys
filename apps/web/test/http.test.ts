import { describe, expect, it } from 'vitest';
import { type AuditItem, auditSentence } from '../lib/accounts';
import {
  blankStep,
  cleanFlow,
  type Flow,
  httpCallText,
  removeStep,
  type SimHttpCall,
  siteOf,
  unreachableSteps,
} from '../lib/bots';
import { blockDescription, connect, disconnect, missingOutputs, previewOf } from '../lib/canvas';
import {
  credentialBody,
  credentialErrorText,
  draftOfCredential,
  EMPTY_CREDENTIAL,
  usesText,
} from '../lib/credentials';
import { eventText } from '../lib/format';

// 51-http-integrations in the browser: the block, its fields and the vault (criteria 1-7, 18, 20).

const flow: Flow = {
  version: 2,
  start: 'h',
  steps: {
    h: {
      type: 'http',
      method: 'POST',
      url: ' https://API.loja.com/pedidos/{{numero}} ',
      credentialId: '',
      headers: [
        { name: ' X-Loja ', value: '7' },
        { name: '', value: '' },
      ],
      body: ' ',
      save: [
        { path: ' status ', name: 'status' },
        { path: '', name: '' },
      ],
      next: 'ok',
      error: 'falha',
    },
    ok: { type: 'end' },
    falha: { type: 'end' },
  },
};
const names = { agents: {}, flows: {}, tags: {}, stages: {}, pipelines: {} };

describe('the HTTP block (criteria 6, 7)', () => {
  it('has the outputs "Deu certo" and "Deu erro", both optional', () => {
    const blank = blankStep('http');
    expect(blank).toEqual({ type: 'http', method: 'GET', url: '' });
    expect(missingOutputs(blank)).toBe(false);
    expect(blockDescription({ ...flow, steps: { h: blank } }, 'h')).toBe(
      'Deu certo → fim do fluxo (atendente assume); Deu erro → atendente assume',
    );
    let f = disconnect(flow, 'h', 'error');
    expect(f.steps.h).not.toHaveProperty('error');
    f = connect(f, 'h', 'error', 'ok');
    expect(f.steps.h).toMatchObject({ next: 'ok', error: 'ok' });
    expect(removeStep(f, 'ok').steps.h).not.toHaveProperty('next');
    expect(removeStep(f, 'ok').steps.h).not.toHaveProperty('error');
    expect(unreachableSteps(flow)).toEqual([]);
  });

  it('shows method and site', () => {
    expect(previewOf(flow.steps.h as never, names)).toBe('POST api.loja.com');
    expect(previewOf(blankStep('http'), names)).toBe('');
    expect(siteOf('https://api.loja.com:8443?x=1')).toBe('api.loja.com:8443');
    expect(siteOf('http://api.loja.com')).toBe('');
  });

  it('sends only what was filled in', () => {
    expect(cleanFlow(flow).steps.h).toEqual({
      type: 'http',
      method: 'POST',
      url: 'https://API.loja.com/pedidos/{{numero}}',
      headers: [{ name: 'X-Loja', value: '7' }],
      save: [{ path: 'status', name: 'status' }],
      next: 'ok',
      error: 'falha',
    });
    const get = { ...flow.steps.h, method: 'GET', body: '{}' } as never;
    expect(cleanFlow({ ...flow, steps: { h: get } }).steps.h).not.toHaveProperty('body');
  });
});

it('says what a tested call did (criterion 20)', () => {
  const call: SimHttpCall = {
    method: 'GET',
    site: 'a.com',
    sent: true,
    ok: true,
    status: 200,
    durationMs: 12,
    saved: {},
    preview: '',
  };
  expect(httpCallText(call)).toBe('GET a.com: 200 em 12 ms');
  expect(httpCallText({ ...call, sent: false })).toBe('GET a.com: resposta simulada');
  expect(httpCallText({ ...call, ok: false, message: 'O sistema respondeu 500.' })).toBe(
    'GET a.com: O sistema respondeu 500.',
  );
});

it('shows a call in the history (criterion 18)', () => {
  const e = { event: 'bot_http', agentName: 'Pedidos', site: 'a.com' };
  expect(eventText({ ...e, status: 200 })).toBe('Requisição HTTP a a.com: 200');
  expect(eventText({ ...e, error: 'O sistema não respondeu a tempo.' })).toBe(
    'Requisição HTTP a a.com: O sistema não respondeu a tempo.',
  );
});

describe('the vault (criteria 1-5)', () => {
  const saved = {
    id: '1',
    name: 'Loja',
    kind: 'basic' as const,
    host: 'a.com',
    headerName: null,
    flows: ['Pedidos'],
  };
  it('never fills the form with a secret, and leaves a blank one out', () => {
    const d = draftOfCredential(saved);
    expect(d).toMatchObject({ value: '', username: '', password: '' });
    expect(credentialBody(d)).toEqual({ name: 'Loja', kind: 'basic', host: 'a.com' });
    expect(credentialBody({ ...d, username: 'u' })).toMatchObject({
      secret: { username: 'u', password: '' },
    });
    expect(
      credentialBody({
        ...EMPTY_CREDENTIAL,
        name: 'K',
        host: 'b.com',
        headerName: 'X',
        value: 'v',
      }),
    ).toEqual({
      name: 'K',
      kind: 'header',
      host: 'b.com',
      headerName: 'X',
      secret: { value: 'v' },
    });
  });

  it('has words for each refusal', () => {
    expect(credentialErrorText('credential_in_use', { flows: ['A', 'B'] })).toContain('A, B');
    expect(credentialErrorText('invalid_credential', { field: 'host' })).toContain('api.loja');
    expect(credentialErrorText('secret_required')).toBe('Informe a chave ou senha de novo.');
    expect(usesText(0)).toBe('Nenhum fluxo usa');
    expect(usesText(1)).toBe('Usada em 1 fluxo');
  });

  it('audits which parts changed', () => {
    const item = {
      actorName: 'Ana',
      action: 'http_credential.update',
      detail: { name: 'Loja', changed: ['host', 'secret'] },
    } as unknown as AuditItem;
    expect(auditSentence(item)).toBe('Ana alterou a credencial Loja (endereço, segredo)');
  });
});

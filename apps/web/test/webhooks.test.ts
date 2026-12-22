import { describe, expect, it } from 'vitest';
import {
  callText,
  deletedWithFlow,
  draftOfWebhook,
  newWebhookDraft,
  type Webhook,
  webhookAddress,
  webhookBody,
  webhookErrorText,
  webhookExample,
} from '../lib/webhooks';
import { pt } from './tr';

// 51-http-integrations criteria 21, 22, 31, 37: the form's request, the example and the texts.

const stored: Webhook = {
  id: 'w1',
  name: 'Pedido pago',
  active: true,
  number: { id: 'n1', label: 'Loja' },
  phonePath: 'cliente.telefone',
  namePath: null,
  vars: [{ path: 'pedido.numero', name: 'numero' }],
  allowNew: false,
  signHeader: 'X-Assinatura',
  calls: [],
};

describe('webhook form', () => {
  it('starts with the default phone field and new contacts off', () => {
    expect(webhookBody({ ...newWebhookDraft('n1'), name: ' Pago ' })).toEqual({
      name: 'Pago',
      numberId: 'n1',
      phonePath: 'telefone',
      namePath: null,
      vars: [],
      allowNew: false,
      active: true,
      signing: null,
    });
  });

  it('keeps the stored signature secret when the field is blank', () => {
    const draft = draftOfWebhook(stored);
    expect(draft).toMatchObject({ signed: true, signSecret: '' });
    expect(webhookBody(draft).signing).toEqual({ header: 'X-Assinatura' });
    expect(webhookBody({ ...draft, signSecret: 'nova' }).signing).toEqual({
      header: 'X-Assinatura',
      secret: 'nova',
    });
    expect(webhookBody({ ...draft, signed: false }).signing).toBeNull();
  });

  it('leaves out empty variable rows only', () => {
    const vars = [
      { path: ' ', name: '' },
      { path: 'a.b', name: '' },
    ];
    expect(webhookBody({ ...draftOfWebhook(stored), vars }).vars).toEqual([
      { path: 'a.b', name: '' },
    ]);
  });
});

describe('address and example', () => {
  it('shows the full address and a body that fits the chosen fields', () => {
    expect(webhookAddress('https://painel.example', 'w1', 's3')).toBe(
      'https://painel.example/api/hooks/w1/s3',
    );
    const example = webhookExample(pt, {
      phonePath: 'cliente.telefone',
      namePath: 'cliente.nome',
      vars: [
        { path: 'pedido.itens.0.nome', name: 'item' },
        { path: '__proto__.x', name: 'x' },
      ],
    });
    const parsed = JSON.parse(example);
    expect(parsed.cliente).toEqual({ telefone: '11987654321', nome: 'Maria Souza' });
    expect(parsed.pedido).toEqual({ itens: [{ nome: 'valor de item' }] });
    expect(({} as { x?: string }).x).toBeUndefined();
  });

  it('survives fields that contradict each other', () => {
    const w = { phonePath: 'a', namePath: 'a.b', vars: [{ path: 'a', name: 'c' }] };
    expect(() => JSON.parse(webhookExample(pt, w))).not.toThrow();
  });
});

describe('texts', () => {
  it('puts each call in words', () => {
    expect(callText(pt, { status: 'started', reason: null })).toBe('Iniciou');
    expect(callText(pt, { status: 'repeated', reason: null })).toBe('Repetido');
    expect(callText(pt, { status: 'pending', reason: null })).toBe('Em andamento');
    expect(callText(pt, { status: 'refused', reason: 'invalid_signature' })).toBe(
      'Recusado: assinatura inválida',
    );
    expect(callText(pt, { status: 'skipped', reason: 'busy' })).toBe(
      'Não iniciou: a conversa está em andamento',
    );
    expect(callText(pt, { status: 'skipped', reason: 'algo_novo' })).toBe(
      'Não iniciou: motivo desconhecido',
    );
  });

  it('names the field that is wrong and the webhooks a flow takes with it', () => {
    expect(webhookErrorText(pt, 'invalid_webhook', { field: 'phonePath' })).toMatch(/telefone/);
    expect(webhookErrorText(pt, 'name_taken')).toMatch(/já tem um webhook/);
    expect(webhookErrorText(pt, undefined)).toMatch(/Tente de novo/);
    expect(deletedWithFlow(pt, [])).toBe('');
    expect(deletedWithFlow(pt, ['Pago'])).toBe(' O webhook Pago também será excluído.');
    expect(deletedWithFlow(pt, ['A', 'B'])).toBe(' Os webhooks A, B também serão excluídos.');
  });
});

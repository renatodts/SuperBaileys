import { describe, expect, it } from 'vitest';
import type { Flow } from '../lib/bots';
import type { FieldDef } from '../lib/crm';
import {
  cutText,
  liveOutside,
  matchChoices,
  slotAt,
  slotToSwap,
  stepVariables,
} from '../lib/variables';
import type { Webhook } from '../lib/webhooks';
import { pt as tr } from './tr';

// 96-flow-variables criteria 3, 4, 5, 8, 9: what the list offers, where it opens, what a pick replaces.

const flow: Flow = {
  version: 2,
  start: 'a',
  steps: {
    a: { type: 'question', text: 'Qual?', save: { to: 'var', name: 'produto' }, next: 'b' },
    b: { type: 'message', text: 'Certo' },
  },
};
const fields = [
  { key: 'cidade', label: 'Cidade' },
  { key: 'produto', label: 'Produto favorito' },
] as FieldDef[];
const none = { vars: [], loops: false };

describe('the list of a step', () => {
  it('has the contact and what came before the step, one row for each name', () => {
    const names = (id: string) =>
      stepVariables(tr, flow, id, none, fields, undefined).choices.map((c) => [c.group, c.name]);
    expect(names('a')).toEqual([
      ['contact', 'nome'],
      ['contact', 'cidade'],
      ['contact', 'produto'],
    ]);
    expect(names('b')).toEqual([
      ['service', 'produto'],
      ['contact', 'nome'],
      ['contact', 'cidade'],
    ]);
    const { choices } = stepVariables(tr, flow, 'a', none, fields, undefined);
    expect(matchChoices(choices, 'FAVÓR').map((c) => c.name)).toEqual(['produto']);
  });

  it('takes the own webhooks from the screen once they were read', () => {
    const api = {
      loops: false,
      vars: [
        { name: 'velha', from: 'webhook' as const, label: 'Loja', own: true as const },
        { name: 'cpf', from: 'flow' as const, label: 'Triagem' },
      ],
    };
    const now = [{ name: 'Loja', vars: [{ path: 'n', name: 'nova' }] }] as Webhook[];
    expect(liveOutside(api, null).vars.map((v) => v.name)).toEqual(['velha', 'cpf']);
    expect(liveOutside(api, now).vars.map((v) => v.name)).toEqual(['nova', 'cpf']);
  });
});

describe('the place in the text', () => {
  it('is the variable being typed, closed or not', () => {
    expect(slotAt('Oi {{no', 7)).toEqual({ from: 3, to: 7, query: 'no' });
    expect(slotAt('Oi {{no}}!', 7)).toEqual({ from: 3, to: 9, query: 'no' });
    expect(slotAt('Oi {{nome}}!', 11)).toBeNull();
    expect(slotAt('{"a": {', 7)).toBeNull();
  });
  it('leaves the text and the JSON braces after the cursor alone', () => {
    expect(slotAt('{"n":"{{"}}', 8, true)?.to).toBe(8);
    expect(slotAt('{"n":{{}}', 7, true)?.to).toBe(7);
    expect(slotAt('{{ x, "b": 1}}', 2)?.to).toBe(2);
    expect(slotAt('{{no me}}', 3)).toEqual({ from: 0, to: 3, query: 'n' });
  });
  it('is the whole variable the cursor was put in', () => {
    expect(slotToSwap('Oi {{nome}}!', 6)).toEqual({ from: 3, to: 11, query: '' });
    expect(slotToSwap('Oi {{nome}}!', 3)).toBeNull();
  });
  it('never cuts a variable in the line of a block', () => {
    expect(cutText('Pedido de {{produto}} feito', 16)).toBe('Pedido de …');
    expect(cutText('Pedido  {{produto}}', 40)).toBe('Pedido {{produto}}');
  });
});

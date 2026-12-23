import { describe, expect, it } from 'vitest';
import {
  crmMemoryOf,
  type Flow,
  memoryPart,
  type RunContext,
  render,
  shownText,
  startTurn,
  storedText,
} from '../src/index.js';

// 61-crm-tools criteria 18, 20: the new field types in message texts, conditions and the AI.

const ctx = (fields: RunContext['fields']): RunContext => ({
  name: 'Ana',
  fields,
  currency: 'BRL',
  tagIds: new Set(),
  moneyFields: new Set(['renda']),
  parseField: () => 'missing',
});

describe('a value as text', () => {
  it('shown: amounts, dates and lists as a person reads them', () => {
    expect(shownText(1234.5, 'BRL')).toBe('R$ 1.234,50');
    expect(shownText(1234.5)).toBe('1234.5');
    expect(shownText('2026-02-28')).toBe('28/02/2026');
    expect(shownText(['A', 'B'])).toBe('A, B');
    expect(shownText(undefined)).toBe('');
  });

  it('stored: what another system reads back', () => {
    expect(storedText(1234.5)).toBe('1234.5');
    expect(storedText('2026-02-28')).toBe('2026-02-28');
    expect(storedText(['A', 'B'])).toBe('A | B');
    expect(storedText(['A | B', 'C'])).toBe('["A | B","C"]');
    expect(storedText(null)).toBe('');
  });
});

describe('in a flow', () => {
  it('a message shows the amount and the list', () => {
    const c = ctx({ renda: 1234.5, planos: ['Ouro', 'Prata'] });
    expect(render('{{renda}} em {{planos}}', c, {})).toBe('R$ 1.234,50 em Ouro, Prata');
  });

  const answers = (value: string, op: 'equals' | 'contains', key: string, fields: object) => {
    const flow: Flow = {
      version: 1,
      start: 'c',
      steps: {
        c: { type: 'condition', when: { source: 'field', key, op, value }, yes: 's', no: 'n' },
        s: { type: 'end', text: 'sim' },
        n: { type: 'end', text: 'não' },
      },
    };
    return startTurn(flow, ctx(fields as RunContext['fields'])).texts;
  };

  it('an amount equals the same amount however it is typed', () => {
    for (const typed of ['1234,50', '1.234,50', 'R$ 1.234,50']) {
      expect(answers(typed, 'equals', 'renda', { renda: 1234.5 })).toEqual(['sim']);
    }
    expect(answers('1234', 'equals', 'renda', { renda: 1234.5 })).toEqual(['não']);
    expect(answers('0', 'equals', 'renda', {})).toEqual(['não']);
    // an amount in another currency equals nothing (103-platform-currency)
    expect(answers('US$ 1.234,50', 'equals', 'renda', { renda: 1234.5 })).toEqual(['não']);
  });

  it('a list contains one of its choices', () => {
    expect(answers('prata', 'contains', 'planos', { planos: ['Ouro', 'Prata'] })).toEqual(['sim']);
    expect(answers('bronze', 'contains', 'planos', { planos: ['Ouro'] })).toEqual(['não']);
  });
});

it('the AI reads what each field accepts under the list of fields', () => {
  const part = memoryPart(
    crmMemoryOf(['save_field'], { fields: ['Plano'], tags: [], formats: ['Plano: "A", "B"'] }),
  );
  expect(part).toContain('save_field: Plano.\n  - Plano: "A", "B"');
});

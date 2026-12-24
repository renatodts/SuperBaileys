import { describe, expect, it } from 'vitest';
import {
  type DealStep,
  dealEffect,
  dealStepProblems,
  dealTool,
  dealUsesAi,
  readDealAnswer,
  usesDealData,
} from '../src/deal.js';
import { argText } from '../src/deal-data.js';
import { checkFlow, type Flow } from '../src/flow.js';
import type { RunContext } from '../src/run.js';
import { dealToolSpec, toolArgs, toolSpec } from '../src/tools.js';

// 87-bot-deal-fields: the owner, the expected close date and the deal fields, in the step and in the
// AI's deal tools, before anything of the workspace is read.

const AGENT = '00000000-0000-4000-8000-000000000001';
const USER = '00000000-0000-4000-8000-000000000002';
const step = (over: Partial<DealStep> = {}): DealStep => ({
  type: 'deal',
  title: { from: 'text', text: 'Pedido' },
  ...over,
});
const flowOf = (s: DealStep) => ({ version: 2, start: 'd', steps: { d: s } }) as Flow;
const ctx: RunContext = {
  name: 'Bia',
  fields: { cidade: 'Lins' },
  currency: 'BRL',
  tagIds: new Set(),
  parseField: () => 'missing',
};
const text = (t: string) => ({ from: 'text' as const, text: t });

describe('the step (2, 3)', () => {
  it('takes the new keys in a version 2 flow, and one without them stays as it was', () => {
    const s = step({
      owner: { from: 'user', id: USER },
      closeOn: { from: 'days', days: 7 },
      fields: [{ key: 'cep', fill: text('{{cep}}') }],
    });
    expect(checkFlow(flowOf(s)).ok).toBe(true);
    expect(usesDealData(flowOf(s))).toBe(true);
    expect(usesDealData(flowOf(step()))).toBe(false);
    expect(dealEffect(step(), ctx, {})).not.toHaveProperty('data');
  });

  it.each<[string, Partial<DealStep>, string[]]>([
    ['0 days', { closeOn: { from: 'days', days: 0 } }, []],
    ['3650 days', { closeOn: { from: 'days', days: 3650 } }, []],
    ['3651 days', { closeOn: { from: 'days', days: 3651 } }, ['invalid_deal_step']],
    ['days before', { closeOn: { from: 'days', days: -1 } }, ['invalid_deal_step']],
    ['half a day', { closeOn: { from: 'days', days: 1.5 } }, ['invalid_deal_step']],
    [
      'a field twice',
      {
        fields: [
          { key: 'cep', fill: text('1') },
          { key: 'cep', fill: text('2') },
        ],
      },
      ['invalid_deal_step'],
    ],
    ['a long text', { owner: text('x'.repeat(501)) }, ['invalid_deal_step']],
    [
      'a long hint',
      { agentId: AGENT, fields: [{ key: 'cep', fill: { from: 'ai', about: 'x'.repeat(201) } }] },
      ['invalid_deal_step'],
    ],
    ['an AI owner and no agent', { owner: { from: 'ai' } }, ['missing_agent']],
    ['an AI date and no agent', { closeOn: { from: 'ai' } }, ['missing_agent']],
    [
      'an AI field and no agent',
      { fields: [{ key: 'cep', fill: { from: 'ai' } }] },
      ['missing_agent'],
    ],
  ])('checks %s', (_n, over, codes) => {
    expect(dealStepProblems(step(over))).toEqual(codes);
  });

  it('hands over what was written, from variables and from the AI, not read yet', () => {
    const s = step({
      owner: text('{{vendedor}}'),
      closeOn: { from: 'ai' },
      fields: [
        { key: 'cep', fill: text('{{cep}}') },
        { key: 'origem', fill: { from: 'ai' } },
        { key: 'obs', fill: { from: 'ai' } },
      ],
      agentId: AGENT,
    });
    expect(dealUsesAi(s)).toBe(true);
    const e = dealEffect(
      s,
      ctx,
      { vendedor: 'Rui', cep: '01310' },
      { closeOn: '2027-01-31', fields: { origem: 'Site', outro: 'x' } },
    );
    expect(e.data).toEqual({
      owner: { name: 'Rui' },
      closeOn: { day: '2027-01-31' },
      fields: [
        { key: 'cep', value: '01310' },
        { key: 'origem', value: 'Site' },
        { key: 'obs', value: '' },
      ],
    });
    // a blank variable leaves the datum out
    expect(dealEffect(step({ owner: text('{{nada}}') }), ctx, {})).not.toHaveProperty('data');
  });
});

const spec = {
  owner: { names: ['Ana', 'Rui'], about: 'quem atendeu' },
  closeOn: { today: 'terça-feira, 2026-12-22' },
  fields: [{ key: 'origem', label: 'Origem', hint: 'uma destas: Site, Loja' }],
};
const props = (t: { parameters: unknown }) =>
  (t.parameters as { properties: Record<string, { description: string; enum?: string[] }> })
    .properties;

describe('what the model is offered (6, 8, 10)', () => {
  it('the fill has an argument for each datum left to it', () => {
    const p = props(dealTool(step({ owner: { from: 'ai' }, agentId: AGENT }), [], 'BRL', spec));
    expect(Object.keys(p)).toEqual(['owner', 'close_on', 'field_origem']);
    expect(p.owner).toMatchObject({ enum: ['Ana', 'Rui'] });
    expect(p.owner?.description).toContain('quem atendeu');
    expect(p.close_on?.description).toContain('2026-12-22');
    expect(p.field_origem?.description).toContain('Site, Loja');
  });

  it('a deal tool with nothing picked is the same as ever', () => {
    for (const id of ['create_deal', 'move_deal'] as const) {
      const { description, parameters } = dealToolSpec(id, [], 'BRL');
      expect(description).toBe(toolSpec(id).description);
      expect(Object.keys(parameters.properties as object)).toEqual(
        Object.keys(toolSpec(id).parameters.properties as object),
      );
      expect(dealToolSpec(id, [], 'BRL', { fields: [] }).parameters).toEqual(parameters);
      expect(Object.keys(props(dealToolSpec(id, [], 'BRL', spec)))).toEqual(
        expect.arrayContaining(['owner', 'close_on', 'field_origem']),
      );
    }
    expect(dealToolSpec('move_deal', [], 'BRL', spec).parameters).toMatchObject({ required: [] });
    expect(dealToolSpec('create_deal', [], 'BRL', spec).parameters).toMatchObject({
      required: ['title'],
    });
  });
});

describe('what the model gives keeps its form (4, 11)', () => {
  it.each([
    [12345, '12345'],
    [true, 'true'],
    [false, 'false'],
    [['Site', 'Loja'], 'Site | Loja'],
    [' x ', 'x'],
    ['', undefined],
    [[], undefined],
    [null, undefined],
    [{ a: 1 }, undefined],
  ])('%j', (given, read) => {
    expect(argText(given)).toBe(read);
  });

  it('in the fill and in the tools', () => {
    const args = { owner: 'Ana', close_on: '2027-01-31', field_n: 12345, field_ok: true };
    const call = (a: unknown) => ({
      toolCalls: [{ id: '1', function: { name: 'register_deal', arguments: JSON.stringify(a) } }],
    });
    expect(readDealAnswer(call(args) as never)).toEqual({
      owner: 'Ana',
      closeOn: '2027-01-31',
      fields: { n: '12345', ok: 'true' },
    });
    expect(readDealAnswer(call({ field_n: null }) as never)).toBeNull();
    expect(toolArgs('move_deal', JSON.stringify({ field_l: ['a', 'b'] }))).toEqual({
      field_l: 'a | b',
    });
    // without a datum the stage is still required, and other tools never get a list
    expect(toolArgs('move_deal', '{"deal":"A"}')).toBeNull();
    expect(toolArgs('move_deal', '{"field_l":" "}')).toBeNull();
    expect(toolArgs('create_deal', '{"title":"A","value":["1"]}')).toEqual({ title: 'A' });
  });
});

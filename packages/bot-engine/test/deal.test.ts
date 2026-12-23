import { describe, expect, it } from 'vitest';
import { CURRENCIES, type Currency, moneyText } from '../src/currency.js';
import {
  cleanTitle,
  DEAL_TOOL,
  type DealStep,
  dealEffect,
  dealMessages,
  dealStepProblems,
  dealTool,
  parseMoney,
  pickPlace,
  readDealAnswer,
} from '../src/deal.js';
import { checkFlow, type Flow } from '../src/flow.js';
import { answerTurn, dealTurn, type RunContext, startTurn } from '../src/run.js';

// 57-flow-deal-step: the step's rules, the deal its fields make and the AI fill.

const AGENT = '00000000-0000-4000-8000-000000000001';
const STAGE = '00000000-0000-4000-8000-000000000002';
const step = (over: Partial<DealStep> = {}): DealStep => ({
  type: 'deal',
  title: { from: 'text', text: 'Pedido {{produto}}' },
  ...over,
});
const ctx = (over: Partial<RunContext> = {}): RunContext => ({
  name: 'Bia',
  fields: { cidade: 'Lins' },
  currency: 'BRL',
  tagIds: new Set(),
  parseField: () => 'missing',
  ...over,
});
const flowOf = (steps: Record<string, unknown>, start = 'd') =>
  ({ version: 2, start, steps }) as Flow;

describe('the rules of the step (3)', () => {
  it('refuses a blank title, long texts and an AI field with no agent', () => {
    expect(dealStepProblems(step())).toEqual([]);
    expect(dealStepProblems(step({ title: { from: 'text', text: '  ' } }))).toEqual([
      'invalid_deal_step',
    ]);
    expect(dealStepProblems(step({ value: { from: 'text', text: 'x'.repeat(501) } }))).toEqual([
      'invalid_deal_step',
    ]);
    expect(
      dealStepProblems(step({ agentId: AGENT, stage: { from: 'ai', about: 'x'.repeat(201) } })),
    ).toEqual(['invalid_deal_step']);
    expect(dealStepProblems(step({ value: { from: 'ai' } }))).toEqual(['missing_agent']);
    expect(dealStepProblems(step({ value: { from: 'ai' }, agentId: AGENT }))).toEqual([]);
  });

  it('is part of a version 2 flow, its output checked', () => {
    expect(checkFlow(flowOf({ d: step({ stage: { from: 'stage', id: STAGE } }) })).ok).toBe(true);
    const r = checkFlow(flowOf({ d: step({ next: 'nada' }) }));
    expect(r.ok ? [] : r.problems).toEqual([{ stepId: 'd', code: 'missing_step' }]);
  });
});

describe('values and titles (8, 8a)', () => {
  it.each([
    ['349,90', 34990],
    ['349.9', 34990],
    ['R$ 1.234,56', 123456],
    ['1.234', 123400],
    ['1,234.56', 123456],
    ['1.234.567', 123456700],
    ['r$10', 1000],
    ['50 reais', 5000],
    [' R$ 0,50 ', 50],
    ['0', 0],
    ['999999999,99', 99_999_999_999],
  ])('reads %s', (raw, cents) => {
    expect(parseMoney(raw, 'BRL')).toBe(cents);
  });
  it.each([
    '',
    'caro',
    '-5',
    '1.23.4',
    '1.234.56',
    '1,234,56',
    '12,345.678',
    '1000000000',
    '10 a 20',
    '5%',
    '2 349,90',
    '10 20',
    '3 1.200,00',
    '0.125',
    '0,500',
  ])('refuses %j', (raw) => {
    expect(parseMoney(raw, 'BRL')).toBeNull();
  });

  // 103-platform-currency criterion 10
  it.each<[string, Currency, number | null]>([
    ['US$ 50', 'USD', 5000],
    ['$1,234.50', 'USD', 123450],
    ['50 dólares', 'USD', 5000],
    ['50', 'USD', 5000],
    ['R$ 50', 'USD', null],
    ['50 reais', 'USD', null],
    ['US$ 50', 'BRL', null],
    ['$50', 'BRL', null],
    ['US$ 50', 'UYU', null],
    ['50 €', 'EUR', 5000],
    ['S/ 50', 'PEN', 5000],
  ])('reads %s in %s as %s', (raw, currency, cents) => {
    expect(parseMoney(raw, currency)).toBe(cents);
  });
  it.each(CURRENCIES)('reads back what it writes in %s', (currency) => {
    expect(moneyText(1234.5, currency)).toContain('1.234,50');
    expect(parseMoney(moneyText(1234.5, currency), currency)).toBe(123450);
  });

  it('cleans a title to one line and never splits an emoji', () => {
    expect(cleanTitle(' a\n\u0000b\t c ')).toBe('a b c');
    const cut = cleanTitle(`${'x'.repeat(118)}😀😀`);
    expect(cut.length).toBeLessThanOrEqual(120);
    expect(cut).toBe(`${'x'.repeat(118)}…`);
  });

  it('fills variables, names a blank title and drops an unreadable value with a note', () => {
    expect(
      dealEffect(step({ value: { from: 'text', text: '{{total}}' } }), ctx(), {
        produto: 'X2',
        total: '99,5',
      }),
    ).toEqual({
      type: 'createDeal',
      title: 'Pedido X2',
      valueCents: 9950,
      stage: null,
      notes: [],
    });
    const blank = step({
      title: { from: 'text', text: '{{nada}}' },
      value: { from: 'text', text: 'uns 50' },
    });
    expect(dealEffect(blank, ctx(), {})).toMatchObject({
      title: 'Negócio de Bia',
      valueCents: null,
      notes: ['title', 'value'],
    });
    expect(dealEffect(blank, ctx({ name: null }), {}).title).toBe('Novo negócio');
    // an empty value is no value, not a mistake
    expect(
      dealEffect(step({ value: { from: 'text', text: '{{nada}}' } }), ctx(), { produto: 'a' })
        .notes,
    ).toEqual([]);
  });

  it('matches a stage by id or by name without case or accents (6)', () => {
    const only = {
      id: 'p',
      name: 'Funil',
      isDefault: true,
      stages: [
        { id: 'a', name: 'Novo' },
        { id: 'b', name: 'Negociação' },
      ],
    };
    const at = (stage: { id: string } | { name: string } | null) => {
      const r = pickPlace([only], { stage });
      return [r?.stage?.id, r?.missed];
    };
    expect(at(null)).toEqual(['a', []]);
    expect(at({ name: ' negociacao' })).toEqual(['b', []]);
    expect(at({ id: 'b' })).toEqual(['b', []]);
    expect(at({ id: 'x' })).toEqual(['a', ['stage']]);
    expect(pickPlace([{ ...only, stages: [] }], { stage: { name: 'Novo' } })?.stage).toBeNull();
    expect(pickPlace([], { stage: null })).toBeNull();
  });

  it('picks the funnel: a picked stage first, then the funnel named, then the default (63: 15, 16)', () => {
    const funnel = (id: string, isDefault: boolean) => ({
      id,
      name: id,
      isDefault,
      stages: [
        { id: `${id}1`, name: 'Novo' },
        { id: `${id}2`, name: 'Proposta' },
      ],
    });
    const all = [funnel('a', false), funnel('b', true)];
    const at = (wanted: Parameters<typeof pickPlace>[1]) => {
      const r = pickPlace(all, wanted);
      return [r?.funnel.id, r?.stage?.id, r?.missed];
    };
    expect(at({ stage: null })).toEqual(['b', 'b1', []]);
    // picked in a funnel that is not the default any more
    expect(at({ stage: { id: 'a2' } })).toEqual(['a', 'a2', []]);
    expect(at({ stage: null, pipelineId: 'a' })).toEqual(['a', 'a1', []]);
    expect(at({ stage: { name: 'proposta' }, pipelineId: 'a' })).toEqual(['a', 'a2', []]);
    expect(at({ stage: { id: 'gone' }, pipelineId: 'a' })).toEqual(['a', 'a1', ['stage']]);
    expect(at({ stage: null, pipelineId: 'gone' })).toEqual(['b', 'b1', ['pipeline']]);
    expect(at({ stage: { name: 'Proposta' }, pipelineId: 'gone' })).toEqual([
      'b',
      'b2',
      ['pipeline'],
    ]);
  });
});

describe('the run (5, 7, 11)', () => {
  it('creates the deal and goes on in the same turn', () => {
    const flow = flowOf({
      d: step({ next: 'm' }),
      m: { type: 'message', text: 'Anotado', next: 'q' },
      q: { type: 'question', text: 'Mais?', save: { to: 'var', name: 'x' } },
    });
    const t = startTurn(flow, ctx());
    expect(t.effects).toEqual([
      { type: 'createDeal', title: 'Pedido', valueCents: null, stage: null, notes: [] },
    ]);
    expect(t.texts).toEqual(['Anotado', 'Mais?']);
    expect(t.awaitAi).toBeUndefined();
    expect(t.visited?.map((v) => v.id)).toEqual(['d', 'm', 'q']);
  });

  const fill = step({ title: { from: 'ai' }, agentId: AGENT });
  it('waits for the AI, then goes on with what it found or without it', () => {
    const flow = flowOf({ d: { ...fill, next: 'e' }, e: { type: 'end', text: 'ok' } });
    const t = startTurn(flow, ctx());
    expect(t).toMatchObject({ awaitAi: true, effects: [], state: { stepId: 'd' } });
    const got = dealTurn(flow, t.state, { title: 'Fone' }, ctx());
    expect(got.effects).toMatchObject([{ title: 'Fone', notes: [] }]);
    expect(got).toMatchObject({ texts: ['ok'], end: { reason: 'end' }, state: { dealFills: 1 } });
    const failed = dealTurn(flow, t.state, null, ctx(), 'ai_timeout');
    expect(failed.effects).toMatchObject([
      { title: 'Negócio de Bia', notes: ['ai_timeout', 'title'] },
    ]);
    expect(failed.end?.reason).toBe('end');
  });

  it('a last deal step hands off, as a message with no next step does', () => {
    const flow = flowOf({ d: fill });
    const t = startTurn(flow, ctx());
    expect(dealTurn(flow, t.state, { title: 'a' }, ctx()).end).toEqual({
      reason: 'end',
      resolve: false,
    });
  });

  it('asks the AI at most 3 times in a run', () => {
    const flow = flowOf(
      {
        q: { type: 'question', text: '?', save: { to: 'var', name: 'x' }, next: 'd' },
        d: { ...fill, next: 'q' },
      },
      'q',
    );
    let state = startTurn(flow, ctx()).state;
    for (let i = 0; i < 3; i++) {
      const asked = answerTurn(flow, state, 'a', ctx());
      expect(asked.awaitAi).toBe(true);
      state = dealTurn(flow, asked.state, { title: `n${i}` }, ctx()).state;
    }
    const last = answerTurn(flow, state, 'a', ctx());
    expect(last.awaitAi).toBeUndefined();
    expect(last.effects).toMatchObject([{ type: 'createDeal', notes: ['ai_limit', 'title'] }]);
  });

  it('keeps the count of AI turns in a row while the next fill is owed', () => {
    const flow = flowOf({
      d: { ...fill, next: 'd2' },
      d2: { ...fill, next: 'q' },
      q: {
        type: 'question',
        text: '?',
        save: { to: 'var', name: 'x' },
      },
    });
    const ai = { turns: 1, chain: 2 };
    const s = { ...startTurn(flow, ctx()).state, ai };
    const second = dealTurn(flow, s, { title: 'a' }, ctx());
    expect(second.state.ai).toEqual(ai);
    expect(dealTurn(flow, second.state, { title: 'b' }, ctx()).state.ai).toBeUndefined();
  });

  it('a group run passes over it: no deal, no AI', () => {
    const flow = flowOf({ d: { ...fill, next: 'e' }, e: { type: 'end', text: 'ok' } });
    const t = startTurn(flow, ctx({ group: true }));
    expect(t.effects).toEqual([]);
    expect(t.awaitAi).toBeUndefined();
    expect(t.texts).toEqual(['ok']);
    expect(t.visited?.map((v) => v.id)).toEqual(['d', 'e']);
  });
});

describe('the request of a fill (7)', () => {
  it('offers only the AI fields, the stages as a list', () => {
    const tool = dealTool(
      step({ value: { from: 'ai', about: 'o total' }, stage: { from: 'ai' }, agentId: AGENT }),
      ['Novo', 'Proposta'],
      'BRL',
    );
    const props = tool.parameters.properties as Record<string, { enum?: string[] }>;
    expect(Object.keys(props)).toEqual(['value', 'stage']);
    expect(props.stage?.enum).toEqual(['Novo', 'Proposta']);
    expect(JSON.stringify(props.value)).toContain('o total');
  });

  it('quotes the conversation in one message and lists the open titles', () => {
    const [system, user, ...rest] = dealMessages(
      { produto: 'X2' },
      [
        { direction: 'in', kind: 'text', text: 'quero o X2', caption: null },
        { direction: 'out', kind: 'text', text: 'claro', caption: null },
      ],
      ['Fone X2'],
    );
    expect(rest).toEqual([]);
    // a title may hold the customer's words: data, never beside the rules
    expect(system?.content).not.toContain('Fone X2');
    expect(user?.content).toContain('- Fone X2');
    expect(user?.content).toContain('Cliente: quero o X2\nEmpresa: claro');
    expect(user?.content).toContain('- produto: X2');
    expect(system?.content).not.toContain('histórico');
  });

  it('a purchase of an earlier service is history, not the conversation (115 criterion 6)', () => {
    const [system, user] = dealMessages(
      {},
      [
        { direction: 'in', kind: 'text', text: 'quero o X1', earlier: 'closed' },
        { direction: 'in', kind: 'text', text: 'quero o X2' },
      ],
      [],
    );
    expect(system?.content).toContain('não tire dele produto, valor');
    const [before, now] = (user?.content ?? '').split('Conversa:\n');
    expect(before).toContain('- Cliente: quero o X1');
    expect(now).toBe('Cliente: quero o X2');
  });

  const answer = (args: string, name = DEAL_TOOL) => ({
    toolCalls: [{ id: '1', type: 'function' as const, function: { name, arguments: args } }],
  });
  it('reads the tool call; anything unusable is nothing', () => {
    expect(readDealAnswer(answer('{"title":" Fone ","value":349.9}'))).toEqual({
      title: 'Fone',
      value: '349.90',
    });
    for (const bad of [
      answer('{"title":'),
      answer('null'),
      answer('{"title":""}'),
      answer('{"title":"a"}', 'outra'),
      { toolCalls: [] },
    ]) {
      expect(readDealAnswer(bad)).toBeNull();
    }
  });
});

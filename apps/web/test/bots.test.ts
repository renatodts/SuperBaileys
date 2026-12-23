import { describe, expect, it } from 'vitest';
import {
  blankStep,
  botBlockedText,
  cleanFlow,
  entrySummary,
  type Flow,
  loopsWithoutWait,
  newStepId,
  parseKeywords,
  parseRanges,
  removeStep,
  resolveChoice,
  unreachableSteps,
} from '../lib/bots';
import { activityText } from '../lib/crm';
import { eventText } from '../lib/format';
import { pt } from './tr';

// 11-bot presentation helpers (criteria 3, 30, 31, 32).

const flow: Flow = {
  version: 1,
  start: 'a',
  steps: {
    a: { type: 'menu', text: 'm', options: [{ label: 'x', next: 'b' }] },
    b: { type: 'message', text: 'b', next: 'c' },
    c: {
      type: 'condition',
      when: { source: 'var', key: 'k', op: 'filled', value: 'x' },
      yes: 'b',
      no: 'c',
    },
  },
};

describe('the flow editor (criterion 3)', () => {
  it('removes a step and empties the links to it', () => {
    const f = removeStep(flow, 'b');
    expect(Object.keys(f.steps)).toEqual(['a', 'c']);
    expect(f.steps.a).toEqual({ type: 'menu', text: 'm', options: [{ label: 'x', next: '' }] });
    expect(f.steps.c).toMatchObject({ yes: '', no: 'c' });
    expect(removeStep(flow, 'a').start).toBe('b');
  });

  it('cleans empty optional parts before sending', () => {
    const f = cleanFlow({
      ...flow,
      steps: {
        ...flow.steps,
        b: { type: 'message', text: 'b', next: '' },
        d: { type: 'end', text: ' ', resolve: false },
      },
    });
    expect(f.steps.b).toEqual({ type: 'message', text: 'b' });
    expect(f.steps.d).toEqual({ type: 'end' });
    expect(f.steps.c).toEqual({
      type: 'condition',
      when: { source: 'var', key: 'k', op: 'filled' },
      yes: 'b',
      no: 'c',
    });
  });

  it('names new steps and keeps the text when the type changes', () => {
    expect(newStepId(flow)).toBe('passo-1');
    expect(blankStep('menu', { type: 'message', text: 'oi' })).toEqual({
      type: 'menu',
      text: 'oi',
      options: [{ label: '', next: '' }],
    });
  });
});

describe('entry settings (criterion 32)', () => {
  it('parses hour ranges and refuses malformed ones', () => {
    expect(parseRanges('08:00-12:00, 13:00 - 18:00')).toEqual(['08:00-12:00', '13:00-18:00']);
    expect(parseRanges('')).toEqual([]);
    expect(parseRanges('8:00-12:00')).toBeNull();
    expect(parseRanges('18:00-08:00')).toBeNull();
    expect(parseRanges('00:00-24:00')).toEqual(['00:00-24:00']);
  });

  it('parses keywords and summarises the mode', () => {
    expect(parseKeywords(' atendente, Humano ,humano,, ')).toEqual(['atendente', 'Humano']);
    expect(
      entrySummary(pt, { mode: 'after_minutes', minutes: 15, timezone: 'UTC', hours: {} }),
    ).toBe('Após 15 min sem resposta humana');
    expect(entrySummary(pt, { mode: 'off_hours', minutes: null, timezone: 'UTC', hours: {} })).toBe(
      'Só fora do horário de atendimento',
    );
  });
});

describe('history lines (criteria 30, 31)', () => {
  it('shows the bot starting and leaving with its reason', () => {
    expect(eventText(pt, { event: 'bot_webhook', agentName: 'Atende', webhook: 'Pago' })).toBe(
      'Fluxo iniciado pelo webhook Pago',
    );
    expect(eventText(pt, { event: 'bot_start', agentName: 'Atende' })).toBe(
      'Bot Atende começou a atender',
    );
    expect(eventText(pt, { event: 'bot_end', agentName: 'Atende', reason: 'customer_asked' })).toBe(
      'Bot Atende saiu: cliente pediu atendente',
    );
    expect(eventText(pt, { event: 'bot_end', agentName: 'Atende', reason: 'human' })).toBe(
      'Bot Atende saiu: atendente assumiu',
    );
  });

  it('shows the bot switch in the contact history', () => {
    const base = { id: '1', actorName: 'Ana', createdAt: '' };
    expect(
      activityText(pt, { ...base, action: 'contact.bot', detail: { from: false, to: true } }),
    ).toBe('Ana desligou o bot');
    expect(
      activityText(pt, { ...base, action: 'contact.bot', detail: { from: true, to: false } }),
    ).toBe('Ana ligou o bot');
  });
});

describe('unreachable steps (criterion 4)', () => {
  it('lists the steps no path from the start reaches', () => {
    expect(unreachableSteps(flow)).toEqual([]);
    const orphan: Flow = { ...flow, steps: { ...flow.steps, solto: { type: 'end' } } };
    expect(unreachableSteps(orphan)).toEqual(['solto']);
  });
});

describe('117-flow-loops: a loop that never waits for the customer (7)', () => {
  const loop = (back: Flow['steps'][string]): Flow => ({
    version: 2,
    start: 'a',
    steps: {
      a: { type: 'message', text: 'a', next: 'c' },
      c: { type: 'condition', when: { source: 'name', op: 'filled' }, yes: 'b', no: 'fim' },
      b: back,
      fim: { type: 'end' },
    },
  });
  it('lists the steps of the loop, and none when a step of it waits', () => {
    expect(loopsWithoutWait(loop({ type: 'message', text: 'b', next: 'a' }))).toEqual([
      'a',
      'c',
      'b',
    ]);
    expect(loopsWithoutWait(loop({ type: 'message', text: 'b', next: 'fim' }))).toEqual([]);
    const question = { type: 'question', text: 'b', save: { to: 'name' }, next: 'a' } as const;
    expect(loopsWithoutWait(loop(question))).toEqual([]);
    const ai = {
      type: 'ai',
      agentId: 'x',
      goal: 'g',
      routes: [{ name: 'r', when: 'w', next: 'a' }],
    } as const;
    expect(loopsWithoutWait(loop(ai as unknown as Flow['steps'][string]))).toEqual([]);
  });
});

describe('12-bot-resolve: Resolver and the panel', () => {
  const bot = { available: true, off: false, contactDisabled: false };
  it('asks, applies the remembered choice, or resolves plainly (criteria 1, 5, 5a)', () => {
    expect(resolveChoice('ask', bot)).toBe('ask');
    expect(resolveChoice('on', bot)).toBe('on');
    expect(resolveChoice('off', bot)).toBe('off');
    expect(resolveChoice('on', { ...bot, off: true })).toBe('ask');
    expect(resolveChoice('off', { ...bot, available: false })).toBe('plain');
    expect(resolveChoice('ask', { ...bot, contactDisabled: true })).toBe('plain');
    expect(resolveChoice('ask', undefined)).toBe('plain');
  });

  it('says why the bot cannot answer now (criterion 12a)', () => {
    expect(botBlockedText(pt, bot, 'none')).toBeNull();
    expect(botBlockedText(pt, bot, 'bot')).toBeNull();
    expect(botBlockedText(pt, bot, 'user')).toBe(
      'O bot espera enquanto um atendente está com a conversa.',
    );
    expect(botBlockedText(pt, { ...bot, available: false }, 'none')).toBe(
      'Nenhum bot ativo neste número.',
    );
    expect(botBlockedText(pt, { ...bot, contactDisabled: true }, 'none')).toBe(
      'O bot está desligado para este contato.',
    );
  });

  it('shows the switch in the history (criterion 16)', () => {
    expect(eventText(pt, { event: 'bot_on', actorName: 'Ana' })).toBe(
      'Ana ligou o bot nesta conversa',
    );
    expect(eventText(pt, { event: 'bot_off', actorName: 'Ana' })).toBe(
      'Ana desligou o bot nesta conversa',
    );
    expect(eventText(pt, { event: 'bot_end', agentName: 'X', reason: 'conversation_off' })).toBe(
      'Bot X saiu: bot desligado na conversa',
    );
  });
});

describe('16-ai-step in the editor (criteria 1, 3, 24, 28)', () => {
  const ai: Flow = {
    version: 1,
    start: 'v',
    steps: {
      v: {
        type: 'ai',
        agentId: 'a',
        goal: 'Vender',
        opening: ' ',
        routes: [{ name: 'fechado', when: 'comprou', fields: [], next: 'fim' }],
        noDecision: 'fim',
      },
      fim: { type: 'end' },
      p: { type: 'bridge', flowId: 'f' },
    },
  };

  it('cleans the ai step and writes version 2', () => {
    const c = cleanFlow(ai);
    expect(c.version).toBe(2);
    expect(c.steps.v).toEqual({
      type: 'ai',
      agentId: 'a',
      goal: 'Vender',
      routes: [{ name: 'fechado', when: 'comprou', next: 'fim' }],
      noDecision: 'fim',
    });
    expect(blankStep('ai')).toEqual({ type: 'ai', agentId: '', goal: '', routes: [] });
    expect(blankStep('bridge')).toEqual({ type: 'bridge', flowId: '' });
  });

  it('removing a step clears the routes and "No decision" that pointed at it', () => {
    const r = removeStep(ai, 'fim');
    expect(r.steps.v).toMatchObject({ routes: [{ next: '' }] });
    expect((r.steps.v as { noDecision?: string }).noDecision).toBeUndefined();
    expect(unreachableSteps(ai)).toEqual(['p']);
  });

  it('describes routes and bridges in the history', () => {
    expect(
      eventText(pt, {
        event: 'bot_route',
        agentName: 'Principal',
        aiAgentName: 'Vendas',
        route: 'suporte',
      }),
    ).toBe('Bot Principal: IA Vendas escolheu a rota suporte');
    expect(eventText(pt, { event: 'bot_bridge', agentName: 'Principal', to: 'Suporte' })).toBe(
      'Bot Principal: passou para o fluxo Suporte',
    );
    expect(eventText(pt, { event: 'bot_end', agentName: 'X', reason: 'ai_error' })).toBe(
      'Bot X saiu: a IA não respondeu',
    );
  });
});

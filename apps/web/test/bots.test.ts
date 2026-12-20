import { describe, expect, it } from 'vitest';
import {
  blankStep,
  cleanFlow,
  entrySummary,
  type Flow,
  newStepId,
  parseKeywords,
  parseRanges,
  removeStep,
  unreachableSteps,
} from '../lib/bots';
import { activityText } from '../lib/crm';
import { eventText } from '../lib/format';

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
    expect(entrySummary({ mode: 'after_minutes', minutes: 15, timezone: 'UTC', hours: {} })).toBe(
      'Após 15 min sem resposta humana',
    );
    expect(entrySummary({ mode: 'off_hours', minutes: null, timezone: 'UTC', hours: {} })).toBe(
      'Só fora do horário de atendimento',
    );
  });
});

describe('history lines (criteria 30, 31)', () => {
  it('shows the bot starting and leaving with its reason', () => {
    expect(eventText({ event: 'bot_start', agentName: 'Atende' })).toBe(
      'Bot Atende começou a atender',
    );
    expect(eventText({ event: 'bot_end', agentName: 'Atende', reason: 'customer_asked' })).toBe(
      'Bot Atende saiu: cliente pediu atendente',
    );
    expect(eventText({ event: 'bot_end', agentName: 'Atende', reason: 'human' })).toBe(
      'Bot Atende saiu: atendente assumiu',
    );
  });

  it('shows "Não usar bot" in the contact history', () => {
    const base = { id: '1', actorName: 'Ana', createdAt: '' };
    expect(
      activityText({ ...base, action: 'contact.bot', detail: { from: false, to: true } }),
    ).toBe('Ana marcou "Não usar bot"');
    expect(
      activityText({ ...base, action: 'contact.bot', detail: { from: true, to: false } }),
    ).toBe('Ana desmarcou "Não usar bot"');
  });
});

describe('unreachable steps (criterion 4)', () => {
  it('lists the steps no path from the start reaches', () => {
    expect(unreachableSteps(flow)).toEqual([]);
    const orphan: Flow = { ...flow, steps: { ...flow.steps, solto: { type: 'end' } } };
    expect(unreachableSteps(orphan)).toEqual(['solto']);
  });
});

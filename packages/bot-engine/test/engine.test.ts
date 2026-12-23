import { describe, expect, it } from 'vitest';
import {
  answerTurn,
  checkFlow,
  type Flow,
  type RunContext,
  render,
  STEPS_PER_TURN,
  starterFlow,
  startTurn,
  wantsHuman,
} from '../src/index.js';

const TAG = '11111111-1111-4111-8111-111111111111';

function ctx(over: Partial<RunContext> = {}): RunContext {
  return {
    name: 'Ana',
    fields: {},
    currency: 'BRL',
    tagIds: new Set(),
    parseField: (key, raw) => {
      if (key === 'idade')
        return /^\d+$/.test(raw) ? { ok: true, value: Number(raw) } : { ok: false };
      if (key === 'nascimento')
        return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? { ok: true, value: raw } : { ok: false };
      if (key === 'plano')
        return ['Básico', 'Pro'].includes(raw) ? { ok: true, value: raw } : { ok: false };
      return 'missing';
    },
    ...over,
  };
}

const flow = (steps: Flow['steps'], start = Object.keys(steps)[0] as string): Flow => ({
  version: 1,
  start,
  steps,
});

describe('checkFlow (criterion 4)', () => {
  it('starts with an AI step, which only runs with an agent (112-ai-starter-flow 1, 3)', () => {
    const agentId = '11111111-1111-4111-8111-111111111111';
    const started = starterFlow(agentId);
    expect(Object.values(started.steps).map((s) => s.type)).toEqual(['ai', 'handoff']);
    expect(checkFlow(started)).toMatchObject({ ok: true, unreachable: [] });
    const waiting = checkFlow(starterFlow());
    expect(waiting).toEqual({ ok: false, problems: [{ stepId: 'ia', code: 'missing_agent' }] });
  });

  it('names a next pointing at a missing step', () => {
    const r = checkFlow(flow({ a: { type: 'message', text: 'oi', next: 'b' } }));
    expect(r).toEqual({ ok: false, problems: [{ stepId: 'a', code: 'missing_step' }] });
  });

  it('refuses step ids that name an Object.prototype member (49-flow-canvas review 8)', () => {
    const steps: Flow['steps'] = Object.fromEntries([['constructor', { type: 'handoff' }]]);
    const r = checkFlow(flow(steps));
    expect(r.ok === false && r.problems).toContainEqual({
      stepId: 'constructor',
      code: 'invalid_step_id',
    });
  });

  it('names a missing start', () => {
    const r = checkFlow({ ...flow({ a: { type: 'handoff' } }), start: 'x' });
    expect(r.ok === false && r.problems).toEqual([{ code: 'missing_start' }]);
  });

  it('refuses a menu with 0 or 11 options', () => {
    const zero = checkFlow(flow({ a: { type: 'menu', text: 'm', options: [] } }));
    expect(zero.ok === false && zero.problems).toEqual([{ stepId: 'a', code: 'invalid_options' }]);
    const options = Array.from({ length: 11 }, (_, i) => ({ label: `o${i}`, next: 'b' }));
    const eleven = checkFlow(
      flow({ a: { type: 'menu', text: 'm', options }, b: { type: 'handoff' } }),
    );
    expect(eleven.ok === false && eleven.problems).toEqual([
      { stepId: 'a', code: 'invalid_options' },
    ]);
  });

  it('refuses 101 steps and accepts 100', () => {
    const steps = (n: number) =>
      Object.fromEntries(
        Array.from({ length: n }, (_, i) => [`s${i}`, { type: 'handoff' as const }]),
      );
    expect(checkFlow(flow(steps(100), 's0')).ok).toBe(true);
    const r = checkFlow(flow(steps(101), 's0'));
    expect(r.ok === false && r.problems).toEqual([{ code: 'too_many_steps' }]);
  });

  it('refuses a text of 4097 characters and accepts 4096', () => {
    expect(checkFlow(flow({ a: { type: 'message', text: 'x'.repeat(4096) } })).ok).toBe(true);
    const r = checkFlow(flow({ a: { type: 'message', text: 'x'.repeat(4097) } }));
    expect(r.ok === false && r.problems).toEqual([{ stepId: 'a', code: 'text_too_long' }]);
  });

  it('accepts an unreachable step and lists it', () => {
    const r = checkFlow(flow({ a: { type: 'handoff' }, b: { type: 'end' } }));
    expect(r.ok && r.unreachable).toEqual(['b']);
  });

  it('refuses a bad step id, an unknown key and a broken condition', () => {
    const bad = checkFlow({ version: 1, start: 'A B', steps: { 'A B': { type: 'handoff' } } });
    expect(bad.ok).toBe(false);
    expect(checkFlow({ ...flow({ a: { type: 'handoff' } }), extra: 1 }).ok).toBe(false);
    const cond = checkFlow(
      flow({
        a: { type: 'condition', when: { source: 'var', op: 'equals' }, yes: 'b', no: 'b' },
        b: { type: 'handoff' },
      }),
    );
    expect(cond.ok === false && cond.problems).toEqual([
      { stepId: 'a', code: 'invalid_condition' },
    ]);
  });
});

describe('a turn of the flow', () => {
  const menuFlow = flow({
    oi: { type: 'message', text: 'Olá, {{nome}}!', next: 'menu' },
    menu: {
      type: 'menu',
      text: 'Escolha:',
      options: [
        { label: 'Preços', next: 'precos' },
        { label: 'Falar com atendente', next: 'humano' },
      ],
    },
    precos: { type: 'message', text: 'Custa R$ 10.', next: 'fim' },
    fim: { type: 'end', text: 'Até mais!' },
    humano: { type: 'handoff', text: 'Chamando alguém.' },
  });

  it('runs from start until the menu (criterion 7)', () => {
    const r = startTurn(menuFlow, ctx());
    expect(r.texts).toEqual(['Olá, Ana!', 'Escolha:\n1. Preços\n2. Falar com atendente']);
    expect(r.state.stepId).toBe('menu');
    expect(r.end).toBeUndefined();
  });

  it('follows an option by number or by label ignoring case and accents (criterion 8)', () => {
    const s = startTurn(menuFlow, ctx()).state;
    const byNumber = answerTurn(menuFlow, s, '2', ctx());
    expect(byNumber.texts).toEqual(['Chamando alguém.']);
    expect(byNumber.end).toEqual({ reason: 'handoff', resolve: false });
    expect(byNumber.state.answers).toEqual([
      { question: 'Escolha:', answer: 'Falar com atendente' },
    ]);
    const byLabel = answerTurn(menuFlow, s, '  PRECOS ', ctx());
    expect(byLabel.texts).toEqual(['Custa R$ 10.', 'Até mais!']);
    expect(byLabel.end).toEqual({ reason: 'end', resolve: false });
  });

  it('repeats the menu on an invalid answer and hands off after the third (criterion 8)', () => {
    let s = startTurn(menuFlow, ctx()).state;
    const first = answerTurn(menuFlow, s, '7', ctx());
    expect(first.texts).toEqual([
      'Não entendi. Responda com o número de uma das opções.\n\nEscolha:\n1. Preços\n2. Falar com atendente',
    ]);
    expect(first.end).toBeUndefined();
    s = first.state;
    s = answerTurn(menuFlow, s, 'abc', ctx()).state;
    const third = answerTurn(menuFlow, s, 'xyz', ctx());
    expect(third.end).toEqual({ reason: 'invalid_answer', resolve: false });
    expect(third.texts).toEqual([]);
  });

  it('ends with flow_changed when the waiting step was removed (criterion 22)', () => {
    const r = answerTurn(
      menuFlow,
      { stepId: 'sumiu', vars: {}, answers: [], retries: 0 },
      '1',
      ctx(),
    );
    expect(r.end).toEqual({ reason: 'flow_changed', resolve: false });
  });

  it('hands off as a loop after 10 steps, each text said once (criterion 20)', () => {
    const loop = flow({
      a: { type: 'message', text: 'A', next: 'b' },
      b: { type: 'message', text: 'B', next: 'a' },
    });
    const r = startTurn(loop, ctx());
    expect(r.texts).toEqual(['A', 'B']);
    expect(r.end).toEqual({ reason: 'loop', resolve: false });
  });

  it('end with resolve, and a step with no next ends without resolving (criterion 29)', () => {
    expect(startTurn(flow({ a: { type: 'end', resolve: true } }), ctx()).end).toEqual({
      reason: 'end',
      resolve: true,
    });
    const r = startTurn(flow({ a: { type: 'message', text: 'só isso' } }), ctx());
    expect(r.end).toEqual({ reason: 'end', resolve: false });
  });
});

describe('questions, conditions and tags (S2)', () => {
  const q = flow({
    nome: { type: 'question', text: 'Seu nome?', save: { to: 'name' }, next: 'idade' },
    idade: {
      type: 'question',
      text: 'Idade?',
      save: { to: 'field', key: 'idade' },
      next: 'cidade',
    },
    cidade: { type: 'question', text: 'Cidade?', save: { to: 'var', name: 'cidade' }, next: 'sp' },
    sp: {
      type: 'condition',
      when: { source: 'var', key: 'cidade', op: 'equals', value: 'sao paulo' },
      yes: 'tag',
      no: 'fim',
    },
    tag: { type: 'tag', tagId: TAG, next: 'fim' },
    fim: { type: 'end', text: 'Obrigado, {{nome}} de {{cidade}} ({{idade}} anos).' },
  });

  it('saves to name, field and variable, branches, tags and renders (criteria 25-29)', () => {
    const c = ctx({ name: null });
    let r = startTurn(q, c);
    expect(r.texts).toEqual(['Seu nome?']);
    r = answerTurn(q, r.state, '  Bruno ', c);
    expect(r.effects).toEqual([{ type: 'setName', value: 'Bruno' }]);
    expect(r.texts).toEqual(['Idade?']);
    r = answerTurn(q, r.state, 'abc', c);
    expect(r.texts).toEqual(['Resposta inválida. Idade?']);
    expect(r.effects).toEqual([]);
    r = answerTurn(q, r.state, '31', c);
    expect(r.effects).toEqual([{ type: 'setField', key: 'idade', value: 31 }]);
    r = answerTurn(q, r.state, 'São Paulo', c);
    expect(r.effects).toEqual([{ type: 'addTag', tagId: TAG }]);
    expect(r.texts).toEqual(['Obrigado, Bruno de São Paulo (31 anos).']);
    expect(r.state.answers).toEqual([
      { question: 'Seu nome?', answer: 'Bruno' },
      { question: 'Idade?', answer: '31' },
      { question: 'Cidade?', answer: 'São Paulo' },
    ]);
  });

  it('takes a date as DD/MM/AAAA, and keeps a deleted field as a variable (criterion 27)', () => {
    const d = flow({
      a: {
        type: 'question',
        text: 'Nascimento?',
        save: { to: 'field', key: 'nascimento' },
        next: 'b',
      },
      b: { type: 'question', text: 'Outro?', save: { to: 'field', key: 'apagado' } },
    });
    let r = startTurn(d, ctx());
    r = answerTurn(d, r.state, '5/3/1990', ctx());
    expect(r.effects).toEqual([{ type: 'setField', key: 'nascimento', value: '1990-03-05' }]);
    r = answerTurn(d, r.state, 'qualquer', ctx());
    expect(r.effects).toEqual([]);
    expect(r.state.vars).toEqual({ apagado: 'qualquer' });
  });

  it('refuses a select value outside its options', () => {
    const s = flow({
      a: { type: 'question', text: 'Plano?', save: { to: 'field', key: 'plano' } },
    });
    const r = answerTurn(s, startTurn(s, ctx()).state, 'Gold', ctx());
    expect(r.texts).toEqual(['Resposta inválida. Plano?']);
  });

  it('evaluates filled, contains and has_tag (criterion 28)', () => {
    const cond = (when: Extract<Flow['steps'][string], { type: 'condition' }>['when'], c = ctx()) =>
      startTurn(
        flow({
          c: { type: 'condition', when, yes: 'sim', no: 'nao' },
          sim: { type: 'end', text: 'sim' },
          nao: { type: 'end', text: 'nao' },
        }),
        c,
      ).texts[0];
    expect(cond({ source: 'field', key: 'idade', op: 'filled' })).toBe('nao');
    expect(
      cond({ source: 'field', key: 'idade', op: 'filled' }, ctx({ fields: { idade: 3 } })),
    ).toBe('sim');
    expect(cond({ source: 'name', op: 'contains', value: 'AN' })).toBe('sim');
    expect(cond({ source: 'tag', key: TAG, op: 'has_tag' })).toBe('nao');
    expect(cond({ source: 'tag', key: TAG, op: 'has_tag' }, ctx({ tagIds: new Set([TAG]) }))).toBe(
      'sim',
    );
  });

  it('renders unknown placeholders as empty and dates as DD/MM/AAAA', () => {
    expect(render('{{x}}|{{d}}|{{nome}}', ctx({ fields: { d: '2026-01-02' } }), {})).toBe(
      '|02/01/2026|Ana',
    );
  });

  it('drops the comma or space before an empty placeholder', () => {
    const noName = ctx({ name: null });
    expect(render('Olá, {{nome}}! Tudo bem?', noName, {})).toBe('Olá! Tudo bem?');
    expect(render('Pedido {{pedido}} confirmado', noName, {})).toBe('Pedido confirmado');
    expect(render('Olá, {{nome}}!', ctx(), {})).toBe('Olá, Ana!');
  });
});

describe('answers saved to a field (criterion 26)', () => {
  it('keeps a date-shaped answer as typed in a text field and converts it for a date field', () => {
    const c = ctx({
      parseField: (key, raw) =>
        key === 'pedido' || /^\d{4}-\d{2}-\d{2}$/.test(raw)
          ? { ok: true, value: raw }
          : { ok: false },
    });
    const f = flow({
      q1: { type: 'question', text: 'Pedido?', save: { to: 'field', key: 'pedido' }, next: 'q2' },
      q2: { type: 'question', text: 'Nascimento?', save: { to: 'field', key: 'nasc' } },
    });
    const first = startTurn(f, c);
    const second = answerTurn(f, first.state, '12/05/2024', c);
    expect(second.effects).toContainEqual({ type: 'setField', key: 'pedido', value: '12/05/2024' });
    const third = answerTurn(f, second.state, '03/04/1990', c);
    expect(third.effects).toContainEqual({ type: 'setField', key: 'nasc', value: '1990-04-03' });
  });
});

describe('wantsHuman (criterion 24)', () => {
  const kw = ['atendente', 'humano', 'pessoa'];
  it('matches whole words ignoring case and accents', () => {
    expect(wantsHuman('quero falar com um ATENDENTE', kw)).toBe(true);
    expect(wantsHuman('Humano, por favor!', kw)).toBe(true);
    expect(wantsHuman('atendentes', kw)).toBe(false);
    expect(wantsHuman('humanidade', kw)).toBe(false);
    expect(wantsHuman('falar com pessôa', kw)).toBe(true);
  });
});

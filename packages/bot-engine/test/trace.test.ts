import { describe, expect, it } from 'vitest';
import {
  aiTurn,
  answerTurn,
  type Flow,
  httpTurn,
  maskedPreview,
  maskSecrets,
  type RunContext,
  type StepTrace,
  savesSecret,
  secretsIn,
  secretsOf,
  startTurn,
} from '../src/index.js';

// 116-flow-test-trace: what each step had, did and why, only when the caller asks for it.

const AGENT = '11111111-1111-4111-8111-111111111111';
const ctx = (trace?: StepTrace[]): RunContext => ({
  name: 'Ana',
  fields: {},
  currency: 'BRL',
  tagIds: new Set(),
  parseField: () => 'missing',
  ...(trace ? { trace } : {}),
});

const flow: Flow = {
  version: 2,
  start: 'menu',
  steps: {
    menu: {
      type: 'menu',
      text: 'Escolha',
      options: [
        { label: 'Comprar', next: 'plano' },
        { label: 'Suporte', next: 'fim' },
      ],
    },
    plano: { type: 'question', text: 'Qual plano?', save: { to: 'var', name: 'plano' }, next: 'c' },
    c: {
      type: 'condition',
      when: { source: 'var', key: 'plano', op: 'equals', value: 'Pro' },
      yes: 'ia',
      no: 'fim',
    },
    ia: {
      type: 'ai',
      agentId: AGENT,
      goal: 'Vender',
      routes: [{ name: 'pagar', when: 'quer pagar', next: 'h' }],
      noDecision: 'fim',
      maxTurns: 1,
    },
    h: { type: 'http', method: 'GET', url: 'https://api.x.com', next: 'ok' } as never,
    ok: { type: 'message', text: 'Pronto' },
    fim: { type: 'handoff' },
  },
};

describe('trace of a turn', () => {
  it('says why each step went its way, with what it had when it began', () => {
    const t: StepTrace[] = [];
    const c = ctx(t);
    let s = startTurn(flow, c).state;
    s = answerTurn(flow, s, '9', c).state;
    s = answerTurn(flow, s, '1', c).state;
    s = answerTurn(flow, s, ' ', c).state;
    s = answerTurn(flow, s, 'pró', c).state;
    expect(t.map((e) => [e.id, e.why.code, e.via, e.to])).toEqual([
      ['menu', 'asked', undefined, undefined],
      ['menu', 'no_option', undefined, undefined],
      ['menu', 'option', 'opt:0', 'plano'],
      ['plano', 'asked', undefined, undefined],
      ['plano', 'refused', undefined, undefined],
      ['plano', 'saved', 'next', 'c'],
      ['c', 'condition', 'yes', 'ia'],
      ['ia', 'pending', undefined, undefined],
    ]);
    expect(t[1]?.why).toMatchObject({ answer: '9', attempt: 1, max: 3 });
    expect(t[4]?.why).toMatchObject({ reason: 'empty', attempt: 1 });
    expect(t[5]?.seen.vars).toEqual({});
    expect(t[6]).toMatchObject({
      seen: { name: 'Ana', vars: { plano: 'pró' } },
      why: {
        source: 'var',
        key: 'plano',
        op: 'equals',
        expected: 'Pro',
        found: 'pró',
        holds: true,
      },
      outs: [
        { via: 'yes', to: 'ia' },
        { via: 'no', to: 'fim' },
      ],
    });

    t.length = 0;
    const talk = aiTurn(flow, s, { kind: 'reply', text: 'Oi' }, c, 'Bia').state;
    aiTurn(flow, talk, { kind: 'no_decision' }, c, 'Bia');
    const route = {
      kind: 'route',
      name: 'pagar',
      text: '',
      vars: {},
      summary: 'Quer pagar',
    } as const;
    s = aiTurn(flow, s, route, c, 'Bia').state;
    httpTurn(flow, s, { ok: false, vars: {} }, c);
    expect(t.map((e) => [e.id, e.why.code, e.via])).toEqual([
      ['ia', 'ai_reply', undefined],
      ['ia', 'ai_limit', 'nodecision'],
      ['fim', 'end', undefined],
      ['ia', 'ai_route', 'route:0'],
      ['h', 'pending', undefined],
      ['h', 'http', 'error'],
    ]);
    expect(t[0]?.sent).toEqual(['Oi']);
    expect(t[3]?.outs[0]).toEqual({ via: 'route:0', label: 'pagar', when: 'quer pagar', to: 'h' });
  });

  it('a loop back says that it repeats nothing and waits', () => {
    const t: StepTrace[] = [];
    const round = {
      version: 2,
      start: 'm',
      steps: {
        m: { type: 'message', text: 'Oi', next: 'ia' },
        ia: {
          type: 'ai',
          agentId: AGENT,
          goal: 'Vender',
          routes: [{ name: 'volta', when: 'sempre', next: 'm' }],
        },
      },
    } as Flow;
    const s = startTurn(round, ctx(t)).state;
    const back = { kind: 'route', name: 'volta', text: '', vars: {}, summary: null } as const;
    aiTurn(round, s, back, ctx(t), 'Bia');
    expect(t.map((e) => [e.id, e.why.code])).toEqual([
      ['m', 'next'],
      ['ia', 'pending'],
      ['ia', 'ai_route'],
      ['m', 'said_before'],
      ['ia', 'loop_wait'],
    ]);
  });

  it('records nothing for a real run', () => {
    const c = ctx();
    startTurn(flow, c);
    expect(c.trace).toBeUndefined();
  });
});

describe('secrets of a trace', () => {
  it('hides a value everywhere, whatever holds it', () => {
    const vars = { access_token: 'abc-12345', acesso: 'zz9-secret', plano: 'Pro' };
    const secrets = secretsOf({ vars, secretVars: ['acesso'] }, { senha: 7 });
    const shown = maskSecrets(
      { vars, sent: ['Use abc-12345 e zz9-secret'], fields: { senha: 7 }, n: '17 dias' },
      secrets,
    );
    expect(JSON.stringify(shown)).not.toMatch(/abc-12345|zz9-secret/);
    expect(shown).toMatchObject({
      vars: { plano: 'Pro' },
      fields: { senha: '••••' },
      n: '17 dias',
    });
  });

  it('hides the secrets of an answer before it is cut, valid JSON or not', () => {
    const body = JSON.stringify({ data: { token: 'tok"en-99', plan: 'Pro' }, x: 'a'.repeat(50) });
    expect(secretsIn(body)).toEqual(['tok"en-99']);
    expect(maskedPreview(body, [], 40)).toBe('{"data":{"token":"••••","plan":"Pro"},"x');
    expect(maskedPreview('api_key=k-12345&plan=Pro', [], 99)).toBe('api_key=••••&plan=Pro');
  });

  it('hides them however the other system writes them', () => {
    for (const body of [
      '{"access_token":"ab\\/cd+ef==1234"}',
      '{"access_token":"ab\\u002Fcd1234"}',
      '{"token":12345678901234567890}',
      '{"pin":123,"cvv":"987"}',
      '{"headers":"Authorization: Bearer sk_live_1234"}',
      '{"body":"{\\"token\\":\\"abcd1234\\"}"}',
      '{"url":"https://x.com/?access_token=abcd1234"}',
      'Authorization: Bearer sk_live_1234',
    ])
      expect(maskedPreview(body, [], 200), body).not.toMatch(/1234|123|987|ab\\?\/cd/);
    expect(maskedPreview('{"usage":{"total_tokens":5000}}', [], 99)).toContain('5000');
  });

  it('knows a variable that keeps a secret, whole, in part or inside an object', () => {
    const jwt = `ey${'J0'.repeat(400)}`;
    const secrets = secretsIn(JSON.stringify({ data: { token: 'abc-12345' }, jwt, plan: 'Pro' }));
    expect(savesSecret('plan', 'Pro', secrets)).toBe(false);
    expect(savesSecret('data', '{"token":"abc-12345"}', secrets)).toBe(true);
    expect(savesSecret('x', jwt.slice(0, 500), secrets)).toBe(true);
    expect(savesSecret('data.token.value', '17', [])).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import { checkFlow, type Flow } from '../src/flow.js';
import {
  buildRequest,
  fillJson,
  type HttpStep,
  httpSiteOf,
  httpStepProblems,
  isFreeHeaderName,
  readSaves,
  requestValue,
} from '../src/http.js';
import { answerTurn, emptyState, httpStepOf, httpTurn, startTurn } from '../src/run.js';

// 51-http-integrations: the step's rules, its request and its answer (criteria 8, 10, 11, 14).

const step = (over: Partial<HttpStep> = {}): HttpStep => ({
  type: 'http',
  method: 'GET',
  url: 'https://api.loja.com/pedidos/{{numero}}?q={{busca}}',
  ...over,
});
const values = (vars: Record<string, string>) =>
  requestValue({ name: 'Bia "B"', fields: { cidade: 'São Paulo', idade: 30 } }, vars);
const ctx = () => ({
  name: 'Bia',
  fields: {},
  currency: 'BRL' as const,
  tagIds: new Set<string>(),
  parseField: () => 'missing' as const,
});

describe('the rules of the step (criterion 8)', () => {
  it.each([
    'http://api.loja.com/',
    'https://',
    'https://user:pw@api.loja.com/',
    'https://api.loja.com/#a',
    'https://{{site}}/a',
    'https://api.{{site}}.com/a',
    'https://api.loja.com:99999/',
    'https://api.loja.com\\@mau.com/',
    'https://api.loja.com/a\\..\\b',
    'https://api.loja.com/a?b=\\',
    `https://api.loja.com/${'a'.repeat(2000)}`,
    '/pedidos',
  ])('refuses the address %s', (url) => {
    expect(httpStepProblems(step({ url }))).toEqual(['invalid_http_url']);
  });

  it('reads the site of an address, without the default port', () => {
    expect(httpSiteOf('https://API.loja.com:443/a')).toBe('api.loja.com');
    expect(httpSiteOf('https://api.loja.com:8443?x={{ y }}')).toBe('api.loja.com:8443');
    expect(httpSiteOf('https://api.loja.com')).toBe('api.loja.com');
  });

  it('refuses a body that is not JSON, too long, or on a GET', () => {
    const body = (b: string, method: HttpStep['method'] = 'POST') =>
      httpStepProblems(step({ method, body: b }));
    expect(body('{"a": {{numero}}, "b": "x {{busca}}"}')).toEqual([]);
    expect(body('{"a": }')).toEqual(['invalid_http_body']);
    // valid only while the variable is a number
    expect(body('{"n": -{{numero}}}')).toEqual(['invalid_http_body']);
    expect(body('{ {{numero}}: 1 }')).toEqual(['invalid_http_body']);
    expect(body(`"${'a'.repeat(8000)}"`)).toEqual(['invalid_http_body']);
    expect(body('{}', 'GET')).toEqual(['invalid_http_body']);
  });

  it('refuses reserved, malformed and repeated headers', () => {
    for (const name of ['Authorization', 'cookie', 'Host', 'Content-Type', 'proxy-auth', 'a b']) {
      expect(isFreeHeaderName(name)).toBe(false);
      expect(httpStepProblems(step({ headers: [{ name, value: 'x' }] }))).toEqual([
        'invalid_http_header',
      ]);
    }
    const twice = [
      { name: 'X-A', value: '1' },
      { name: 'x-a', value: '2' },
    ];
    expect(httpStepProblems(step({ headers: twice }))).toEqual(['invalid_http_header']);
    expect(httpStepProblems(step({ headers: [{ name: 'X-A', value: 'a\nb' }] }))).toEqual([
      'invalid_http_header',
    ]);
    expect(httpStepProblems(step({ headers: [{ name: 'X-A', value: '{{nome}}' }] }))).toEqual([]);
  });

  it('refuses bad paths, names, repeats and the reserved name', () => {
    const save = (path: string, name: string) => httpStepProblems(step({ save: [{ path, name }] }));
    expect(save('pedido.itens.0.nome', 'item')).toEqual([]);
    expect(save('', 'tudo')).toEqual([]);
    expect(save('a..b', 'x')).toEqual(['invalid_http_save']);
    expect(save('a', 'Nome Inválido')).toEqual(['invalid_http_save']);
    expect(save('a', 'nome')).toEqual(['invalid_http_save']);
    const twice = [
      { path: 'a', name: 'x' },
      { path: 'b', name: 'x' },
    ];
    expect(httpStepProblems(step({ save: twice }))).toEqual(['invalid_http_save']);
  });

  it('checkFlow names the step and checks both outputs', () => {
    const r = checkFlow({
      version: 2,
      start: 'h',
      steps: { h: { ...step({ url: 'ftp://x' }), error: 'nada' } },
    });
    expect(r.ok ? [] : r.problems).toEqual(
      expect.arrayContaining([
        { stepId: 'h', code: 'invalid_http_url' },
        { stepId: 'h', code: 'missing_step' },
      ]),
    );
  });
});

describe('the request (criterion 11)', () => {
  it('percent-encodes the address', () => {
    const r = buildRequest(step(), values({ numero: 'a/b?c#d', busca: 'x&admin=1 é' }));
    expect(r?.url).toBe('https://api.loja.com/pedidos/a%2Fb%3Fc%23d?q=x%26admin%3D1%20%C3%A9');
  });

  it.each(['', '.', '..'])('makes no request when a path part becomes "%s"', (part) => {
    expect(buildRequest(step(), values({ numero: part, busca: 'x' }))).toBeNull();
  });
  it('a part with fixed text around the variable may be empty; so may the query', () => {
    const r = buildRequest(step({ url: 'https://a.com/p-{{x}}/?q={{y}}' }), values({}));
    expect(r?.url).toBe('https://a.com/p-/?q=');
    expect(buildRequest(step({ url: 'https://a.com/.{{x}}/b' }), values({ x: '.' }))).toBeNull();
  });

  it('keeps the shape of the JSON whatever the customer types', () => {
    const evil = '", "admin": true, "x": "';
    const body =
      '{"nome": "{{nome}}", "obs": "{{obs}}", "n": {{n}}, "livre": {{obs}}, "c": {{cidade}}}';
    const filled = fillJson(body, values({ obs: evil, n: '42' }));
    expect(JSON.parse(filled)).toEqual({
      nome: 'Bia "B"',
      obs: evil,
      n: 42,
      livre: evil,
      c: 'São Paulo',
    });
    expect(
      JSON.parse(fillJson('[{{a}},{{b}},{{c}},{{d}}]', values({ a: 'true', b: '007' }))),
    ).toEqual([true, '007', '', '']);
    // a backslash before the variable cannot open the string
    expect(JSON.parse(fillJson('{"a": "\\\\{{x}}"}', values({ x: '"' })))).toEqual({ a: '\\"' });
  });

  it('takes line breaks out of headers', () => {
    const r = buildRequest(
      step({ url: 'https://a.com/', headers: [{ name: 'X-Obs', value: '{{obs}}' }] }),
      values({ obs: 'a\r\nX-Admin: 1' }),
    );
    expect(r?.headers).toEqual([{ name: 'X-Obs', value: 'a  X-Admin: 1' }]);
  });
});

describe('the answer (criterion 14)', () => {
  it('reads dotted paths as text, cut at 500 characters', () => {
    const answer = JSON.stringify({
      pedido: { itens: [{ nome: 'Vela' }], total: 12.5, pago: false, obs: null },
      longo: 'x'.repeat(900),
    });
    const saves = [
      ['pedido.itens.0.nome', 'item'],
      ['pedido.total', 'total'],
      ['pedido.pago', 'pago'],
      ['pedido.itens', 'lista'],
      ['pedido.obs', 'obs'],
      ['pedido.nada.x', 'nada'],
      ['pedido.constructor', 'proto'],
      ['longo', 'longo'],
    ].map(([path, name]) => ({ path: path as string, name: name as string }));
    expect(readSaves(answer, saves)).toEqual({
      item: 'Vela',
      total: '12.5',
      pago: 'false',
      lista: '[{"nome":"Vela"}]',
      obs: '',
      nada: '',
      proto: '',
      longo: 'x'.repeat(500),
    });
    expect(readSaves('<html>', [{ path: '', name: 'tudo' }])).toEqual({ tudo: '' });
    expect(readSaves('[1,2]', [{ path: '', name: 'tudo' }])).toEqual({ tudo: '[1,2]' });
  });
});

describe('the turn (criterion 10)', () => {
  const flow = (over: Partial<HttpStep> = {}): Flow => ({
    version: 2,
    start: 'oi',
    steps: {
      oi: { type: 'message', text: 'Um momento', next: 'h' },
      h: { ...step({ url: 'https://a.com/' }), next: 'ok', error: 'falha', ...over },
      ok: { type: 'end', text: 'Status: {{status}}' },
      falha: { type: 'end', text: 'Tente depois' },
    },
  });

  it('stops at the step with the texts before it, then goes on by the output', () => {
    const f = flow();
    const first = startTurn(f, ctx());
    expect(first).toMatchObject({ texts: ['Um momento'], awaitHttp: true });
    expect(first.end).toBeUndefined();
    expect(httpStepOf(f, first.state)?.url).toBe('https://a.com/');
    const good = httpTurn(f, first.state, { ok: true, vars: { status: 'pago' } }, ctx());
    expect(good).toMatchObject({ texts: ['Status: pago'], end: { reason: 'end' } });
    expect(good.visited?.[0]).toEqual({ id: 'h', via: 'next' });
    // the values never enter the attendant's summary
    expect(good.state.answers).toEqual([]);
    const failed = httpTurn(f, first.state, { ok: false, vars: { status: '' } }, ctx());
    expect(failed.texts).toEqual(['Tente depois']);
    expect(failed.visited?.[0]).toEqual({ id: 'h', via: 'error' });
  });

  it('without outputs: an error hands off, a success ends as any step', () => {
    const { next: _n, error: _e, ...bare } = flow().steps.h as HttpStep;
    const f: Flow = { version: 2, start: 'h', steps: { h: bare } };
    const s = startTurn(f, ctx()).state;
    expect(httpTurn(f, s, { ok: false, vars: {} }, ctx()).end?.reason).toBe('http_error');
    expect(httpTurn(f, s, { ok: true, vars: {} }, ctx()).end?.reason).toBe('end');
  });

  it('a question that shows a call value reaches the summary without it (criterion 14)', () => {
    const f: Flow = {
      version: 2,
      start: 'h',
      steps: {
        h: { ...step({ url: 'https://a.com/' }), next: 'q' },
        q: {
          type: 'question',
          text: 'Seu CPF é {{cpf}}, {{nome}}?',
          save: { to: 'var', name: 'cpf' },
          next: 'm',
        },
        m: {
          type: 'menu',
          text: 'CPF {{cpf}} e {{segredo}}:',
          options: [{ label: 'Ok', next: 'h' }],
        },
      },
    };
    const s = startTurn(f, ctx()).state;
    const got = httpTurn(f, s, { ok: true, vars: { cpf: '111', segredo: 'xyz' } }, ctx());
    expect(got.texts).toEqual(['Seu CPF é 111, Bia?']);
    const typed = answerTurn(f, got.state, '222', ctx());
    const end = answerTurn(f, typed.state, '1', ctx());
    // the customer's own value under the same name is shown, the call's never
    expect(end.state.answers).toEqual([
      { question: 'Seu CPF é, Bia?', answer: '222' },
      { question: 'CPF 222 e:', answer: 'Ok' },
    ]);
    expect(end.awaitHttp).toBe(true);
  });

  it('an answer nested too deep to write is an empty value', () => {
    const deep = `${'['.repeat(100_000)}${']'.repeat(100_000)}`;
    expect(readSaves(deep, [{ path: '', name: 'a' }])).toEqual({ a: '' });
  });

  it('a call may follow a question', () => {
    const f: Flow = {
      version: 2,
      start: 'q',
      steps: {
        q: { type: 'question', text: 'Número?', save: { to: 'var', name: 'numero' }, next: 'h' },
        h: step({ url: 'https://a.com/{{numero}}' }),
      },
    };
    const s = startTurn(f, ctx()).state;
    const r = answerTurn(f, s, '10', ctx());
    expect(r.awaitHttp).toBe(true);
    expect(r.state.vars).toEqual({ numero: '10' });
    expect(httpStepOf(f, emptyState())).toBeNull();
  });
});

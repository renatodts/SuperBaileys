import { randomBytes } from 'node:crypto';
import { createAiClient } from '@superbaileys/ai';
import { type FakeProvider, startFakeProvider } from '@superbaileys/ai/testing';
import { createLogger } from '@superbaileys/config';
import {
  createDb,
  createSecretCipher,
  type DbHandle,
  hashPassword,
  schema,
  withSystem,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { inOneMinute } from './one-minute.js';

// 50-bot-builder through the api against real Postgres, Redis and a fake OpenAI-compatible
// provider: access, limits, turns, apply and undo (criteria 2-10, 16-23).

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const run = randomBytes(3).toString('hex');
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const SECRET = 'x'.repeat(40);
const KEY = 'sk-live-ABCDEF0123456789WXYZ';
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
let p: FakeProvider;
const logs: string[] = [];
const PASSWORD = 'correct horse battery';
const id = { a: '', b: '', x: '', y: '', other: '', bruno: '', yuri: '' };
const email = (n: string) => `${n}-${run}@x.com`;

beforeAll(async () => {
  p = await startFakeProvider();
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  appDb = createDb(tdb.appUrl, { max: 6 });
  const hash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    const [a, b] = await tx
      .insert(schema.agencies)
      .values([
        { name: 'Agência', slug: `a-${run}` },
        { name: 'Outra', slug: `b-${run}` },
      ])
      .returning();
    if (!a || !b) throw new Error('seed');
    const [x, y, other] = await tx
      .insert(schema.companies)
      .values([
        { agencyId: a.id, name: 'Padaria' },
        { agencyId: a.id, name: 'Oficina' },
        { agencyId: b.id, name: 'Alheia' },
      ])
      .returning();
    if (!x || !y || !other) throw new Error('seed');
    const users = await tx
      .insert(schema.users)
      .values(
        ['Mara', 'Bruno', 'Ana', 'Olga', 'Yuri', 'Sara'].map((name) => ({
          name,
          isSuperAdmin: name === 'Sara',
          email: email(name.toLowerCase()),
          passwordHash: hash,
        })),
      )
      .returning();
    const u = Object.fromEntries(users.map((r) => [r.name, r.id])) as Record<string, string>;
    await tx.insert(schema.agencyMembers).values([
      { agencyId: a.id, userId: u.Mara as string },
      { agencyId: b.id, userId: u.Olga as string },
    ]);
    await tx.insert(schema.companyMembers).values([
      { agencyId: a.id, companyId: x.id, userId: u.Bruno as string, role: 'admin' },
      { agencyId: a.id, companyId: x.id, userId: u.Ana as string, role: 'agent' },
      { agencyId: a.id, companyId: y.id, userId: u.Yuri as string, role: 'admin' },
    ]);
    Object.assign(id, {
      a: a.id,
      b: b.id,
      x: x.id,
      y: y.id,
      other: other.id,
      bruno: u.Bruno,
      yuri: u.Yuri,
    });
  });
  app = buildApp({
    checks: {},
    inbox: {
      db: appDb.db,
      ownerDb: owner.db,
      redis,
      ai: {
        cfg: {
          cipher: createSecretCipher(SECRET, 'ai_connections/v1'),
          privateHosts: ['127.0.0.1'],
        },
        client: createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 2000 }),
        settingsCipher: createSecretCipher(SECRET, 'ai_settings/v1'),
      },
    },
  });
  // Every log line of the run, to prove no key or bot text reaches one (Must never).
  app.log = createLogger('api', 'info', {
    write: (line: string) => logs.push(line),
  }) as unknown as FastifyInstance['log'];
  await app.ready();
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await appDb.close();
  await owner.close();
  await tdb.drop();
  await p.close();
});

const CSRF = { 'x-sb-csrf': '1' };
const cookies = new Map<string, string>();

async function login(name: string) {
  const cached = cookies.get(name);
  if (cached) return cached;
  const res = await app.inject({
    method: 'POST',
    url: '/auth/login',
    headers: { ...CSRF, 'x-forwarded-for': `10.9.7.${name.length}` },
    payload: { email: email(name), password: PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  const cookie = String(res.headers['set-cookie']).split(';')[0] as string;
  cookies.set(name, cookie);
  return cookie;
}

async function call(name: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) {
  const res = await app.inject({
    method,
    url,
    headers: { ...CSRF, cookie: await login(name) },
    ...(payload ? { payload } : {}),
  });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}

const tool = (name: string, args: object) => ({
  json: {
    choices: [
      {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } },
          ],
        },
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 10 },
  },
});
const says = (content: string) => ({
  json: {
    choices: [{ message: { role: 'assistant', content } }],
    usage: { prompt_tokens: 100, completion_tokens: 10 },
  },
});
type Scripted = ReturnType<typeof says | typeof tool> | { json: unknown; status: number };
interface Asked {
  max_tokens?: number;
  tools: { function: { name: string } }[];
  messages: { role: string; content: string }[];
}
const offers = (b: Asked, name: string) => b.tools.some((t) => t.function.name === name);
const PASSED = tool('verdict', {
  requests: [{ text: 'Bot de vendas', state: 'done' }],
  problems: [],
});
/** What the reader of a proposal answers, in order, the last one again and again (104). */
let readers: Scripted[] = [PASSED];
/** The builder is answered these in order, the last one again and again. */
const script = (...replies: Scripted[]) => {
  let i = 0;
  let c = 0;
  p.requests.length = 0;
  p.on('/chat/completions', (r) =>
    offers(JSON.parse(r.body) as Asked, 'verdict')
      ? (readers[Math.min(c++, readers.length - 1)] as { json: unknown })
      : (replies[Math.min(i++, replies.length - 1)] as { json: unknown }),
  );
};
const all = () => p.requests.map((r) => JSON.parse(r.body) as Asked);
const bodies = () => all().filter((b) => !offers(b, 'verdict'));
const checks = () => all().filter((b) => offers(b, 'verdict'));

let model = { connectionId: '', model: 'm1' };
const send = (over: object = {}, who = 'Mara') =>
  call(who.toLowerCase(), 'POST', '/bot-builder/messages', {
    companyId: id.x,
    model,
    messages: [{ role: 'user', content: 'Quero um bot de vendas' }],
    ...over,
  });
async function finish(turnId: string, who = 'mara') {
  for (let i = 0; i < 200; i++) {
    const r = await call(who, 'GET', `/bot-builder/turns/${turnId}`);
    if (r.status !== 200 || r.body.status === 'done') return r.body.result;
    await new Promise((x) => setTimeout(x, 25));
  }
  throw new Error('turn never finished');
}
async function turn(over: object = {}) {
  const r = await send(over);
  expect(r.status).toBe(202);
  return finish(r.body.turnId);
}
beforeEach(async () => {
  readers = [PASSED];
  const keys = await redis.keys(`builder:*${id.x}*`);
  if (keys.length > 0) await redis.del(keys);
});

async function turnWith(proposal: object) {
  script(tool('propose', proposal));
  return turn();
}

const proposal = {
  summary: 'Um bot que vende velas.',
  agents: [{ target: 'new:v', name: 'Vendedora', instructions: 'Venda velas.' }],
  flows: [
    {
      target: 'new:b',
      name: 'Velas',
      steps: [{ id: 'ia', type: 'ai', agentId: 'new:v', goal: 'Vender', routes: [] }],
    },
  ],
};

describe('access and models (criteria 2, 3)', () => {
  it('has no model until a connection has one', async () => {
    expect((await call('mara', 'GET', `/bot-builder?companyId=${id.x}`)).body).toEqual({
      models: [],
      suggested: null,
      lastApply: null,
    });
    const conn = await call('sara', 'POST', '/admin/ai/connections', {
      name: 'Fake',
      preset: 'custom',
      baseUrl: p.url,
      apiKey: KEY,
      defaultModel: 'm1',
      monthlyTokensPerCompany: 1_000_000,
    });
    expect(conn.status).toBe(201);
    for (const w of [id.x, id.y]) {
      const url = `/admin/ai/connections/${conn.body.id}/workspaces/${w}`;
      expect((await call('sara', 'PUT', url, { allowed: true })).status).toBe(204);
    }
    model = { connectionId: conn.body.id, model: 'm1' };
    const r = await call('bruno', 'GET', `/bot-builder?companyId=${id.x}`);
    expect(r.body.suggested).toEqual({ ...model, connection: 'Fake' });
  });

  it('answers 403 to an agent and 404 outside', async () => {
    const draft = { v: 1, items: [], summary: '', missing: [] };
    for (const [who, status] of [
      ['Ana', 403],
      ['Yuri', 404],
      ['Olga', 404],
    ] as const) {
      const n = who.toLowerCase();
      expect((await call(n, 'GET', `/bot-builder?companyId=${id.x}`)).status).toBe(status);
      expect((await send({}, who)).status).toBe(status);
      const a = await call(n, 'POST', '/bot-builder/apply', { companyId: id.x, draft });
      expect(a.status).toBe(status);
    }
  });

  it('refuses a model that is not a candidate and an unknown property', async () => {
    expect(await send({ model: { ...model, model: 'other' } })).toMatchObject({
      status: 400,
      body: { error: 'invalid_model' },
    });
    expect((await send({ active: true })).status).toBe(400);
  });
});

describe('a turn', () => {
  it('asks with choices; the request holds the catalog and no secret (criteria 6, 10)', async () => {
    script(tool('ask', { question: 'Qual tom?', options: ['Formal', 'Amigável'] }));
    const r = await turn();
    expect(r).toMatchObject({ reply: 'Qual tom?', choices: ['Formal', 'Amigável'], preview: null });
    const [b] = bodies();
    expect(b?.max_tokens).toBe(8000);
    expect(b?.tools.map((t) => t.function.name)).toEqual([
      'view_item',
      'ask',
      'propose',
      'delegate',
    ]);
    expect(b?.messages[0]?.content).toContain('Catálogo da empresa "Padaria"');
    expect(p.requests[0]?.body).not.toContain(KEY);
    expect(p.requests[0]?.body).not.toContain('Oficina');
  });

  it('fixes a refused proposal in the same turn, stores nothing, writes usage (4, 9)', async () => {
    const broken = structuredClone(proposal);
    (broken.flows[0]?.steps[0] as Record<string, unknown>).noDecision = 'sumiu';
    script(tool('propose', broken), tool('propose', proposal));
    const r = await turn();
    expect(r.reply).toBe('Um bot que vende velas.');
    expect(r.preview.items.map((i: { name: string }) => i.name)).toEqual(['Vendedora', 'Velas']);
    const second = bodies()[1]?.messages.at(-1);
    expect(second?.role).toBe('tool');
    expect(second?.content).toContain('aponta para um passo que não existe');
    const [flows, agents, usage] = await withSystem(owner.db, async (tx) => [
      await tx.select().from(schema.botAgents),
      await tx.select().from(schema.aiAgents),
      await tx.select().from(schema.aiUsage),
    ]);
    expect([flows, agents]).toEqual([[], []]);
    expect(usage?.every((u) => 'source' in u && u.source === 'builder')).toBe(true);
    // a question, the refused proposal, its correction and the check
    expect(usage).toHaveLength(4);
  });

  it('gives up with the previous draft when nothing valid comes (criterion 9)', async () => {
    script(tool('propose', proposal));
    const { draft } = await turn();
    const broken = { summary: 'x', flows: [{ target: 'new:b', start: 'nada' }] };
    script(tool('propose', broken), says('Pronto!'));
    const r = await turn({ draft });
    expect(r.reply).toContain('Não consegui montar uma proposta válida.');
    expect(r.draft).toEqual(draft);
  });

  it('never claims a proposal that was refused before it was kept (criterion 9)', async () => {
    script(
      tool('propose', { summary: 'x', flows: [{ target: 'F9', name: 'Y' }] }),
      says('Pronto, clique em Aplicar.'),
    );
    const r = await turn();
    expect(r.reply).toContain('Não consegui montar uma proposta válida.');
    expect(r.preview).toBeNull();
  });

  it('keeps every `propose` of one answer', async () => {
    const two = [
      { summary: 'a', agents: proposal.agents },
      { summary: 'b', flows: proposal.flows },
    ].map((args, i) => ({
      id: `call0000${i}`,
      type: 'function',
      function: { name: 'propose', arguments: JSON.stringify(args) },
    }));
    script({
      json: {
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: null, tool_calls: two },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      },
    } as unknown as ReturnType<typeof tool>);
    const r = await turn();
    expect(r.draft.items).toHaveLength(2);
    expect(bodies()).toHaveLength(1);
  });

  it('builds in parts with `more`', async () => {
    script(
      tool('propose', { summary: 'x', agents: proposal.agents, more: true }),
      tool('propose', { summary: 'Pronto.', flows: proposal.flows }),
    );
    const r = await turn();
    expect(r.draft.items).toHaveLength(2);
    expect(bodies()).toHaveLength(2);
  });

  it('stops at the call limit with its own code, and passes a provider failure on', async () => {
    script(tool('view_item', { target: 'F9' }));
    expect((await turn()).error).toEqual({ code: 'builder_limit' });
    expect(bodies()).toHaveLength(10);
    p.on('/chat/completions', { status: 401, json: { error: { message: 'bad key' } } });
    expect((await turn()).error).toMatchObject({ code: 'ai_auth', status: 401 });
  }, 20_000);

  it('proposes in the same turn after only announcing it (55: 3)', async () => {
    script(says('Vou montar o bot.'), tool('propose', proposal));
    const r = await turn();
    expect(r).toMatchObject({ reply: proposal.summary });
    expect(r.preview).not.toBeNull();
    expect(bodies()).toHaveLength(2);
    expect(bodies()[1]?.messages.at(-1)?.content).toContain('"propose"');
    script(says('Vou montar o bot.'), tool('ask', { question: 'Qual?', options: ['A', 'B'] }));
    expect(await turn()).toMatchObject({ reply: 'Qual?', choices: ['A', 'B'] });
  });

  it('a plain answer reaches the person as first written (55: 3)', async () => {
    const hi = 'Oi! O que o bot precisa fazer?';
    for (const next of [
      [says('OK')],
      [says('Outra resposta')],
      [{ json: {}, status: 500 }],
      [tool('view_item', { target: 'F9' }), says('OK')],
      [tool('view_item', { target: 'F9' }), { json: {}, status: 500 }],
      [tool('propose', { summary: 'x', flows: [{ target: 'F9' }] }), says('OK')],
    ]) {
      await redis.del(`builder:rate:${id.x}`);
      script(says(hi), ...next);
      const r = await turn();
      expect(r).toMatchObject({ reply: hi, preview: null });
      expect(r.error).toBeUndefined();
    }
  });

  it('an announcement the follow-up cannot fulfil never claims a proposal (55: 3)', async () => {
    script(says('Vou montar o bot.'), says('Ainda falta saber o horário.'));
    expect((await turn()).reply).toBe('Ainda falta saber o horário.');
    script(
      says('Vou montar o bot.'),
      tool('propose', { flows: [{ target: 'F9' }] }),
      says('Pronto!'),
    );
    expect((await turn()).reply).toContain('Não consegui montar uma proposta válida.');
  });

  it('a claim gives way to the correction, and never stands with nothing behind it (55: 3)', async () => {
    const claim = says('Pronto! Montei a proposta, confira a prévia.');
    script(claim, says('Ainda preciso do horário.'));
    expect((await turn()).reply).toBe('Ainda preciso do horário.');
    script(claim, says('OK'));
    expect((await turn()).reply).toContain('Não consegui montar uma proposta válida.');
    script(says('Vou deixar o bot mais simpático.'), says('Qual tom você prefere?'));
    expect((await turn()).reply).toBe('Qual tom você prefere?');
  });

  it('keeps the parts sent after the follow-up and never closed (55: 3)', async () => {
    await redis.del(`builder:rate:${id.x}`);
    script(says('Oi!'), tool('propose', { ...proposal, more: true }), says('OK'));
    const r = await turn();
    expect(r.draft.items).toHaveLength(2);
    expect(r.reply).toBe(proposal.summary);
  });

  it('is only for the person who started it, and is lost when nobody renews it (5)', async () => {
    script(says('Oi'));
    const r = await send();
    expect((await call('bruno', 'GET', `/bot-builder/turns/${r.body.turnId}`)).status).toBe(404);
    expect((await finish(r.body.turnId)).reply).toBe('Oi');
    await redis.del(`builder:turn:${r.body.turnId}`);
    expect((await call('mara', 'GET', `/bot-builder/turns/${r.body.turnId}`)).status).toBe(404);
  });
});

describe('the builder checks its own work (104-builder-review)', () => {
  const problem = (what: string, serious = true) => ({ what, fix: 'troque', serious });
  const verdict = (state: string, ...problems: object[]) =>
    tool('verdict', { requests: [{ text: 'Vender velas', state }], problems });
  const named = (name: string, over: object = {}) => ({
    ...proposal,
    summary: `Proposta ${name}.`,
    agents: [{ ...proposal.agents[0], name }],
    ...over,
  });
  const agent = (r: { draft: { items: { kind: string; patch: { name: string } }[] } }) =>
    r.draft.items.find((i) => i.kind === 'agent')?.patch.name;

  it('gives the reader the request and the result, never how it was made (1)', async () => {
    script(tool('propose', proposal));
    const r = await turn();
    expect(r.check).toEqual({
      status: 'ok',
      requests: [{ text: 'Bot de vendas', state: 'done' }],
    });
    const [asked] = checks();
    expect(asked?.tools.map((t) => t.function.name)).toEqual(['view_item', 'verdict']);
    expect(asked?.messages.map((m) => m.role)).toEqual(['system', 'user']);
    expect(asked?.messages[1]?.content).toContain('PESSOA: Quero um bot de vendas');
    expect(asked?.messages[1]?.content).toContain('ia (ai) > acaba e um atendente assume');
    script(says('Oi!'));
    expect((await turn()).check).toBeUndefined();
    expect(checks()).toHaveLength(0);
  });

  it('corrects what the reader found and has it checked again (3)', async () => {
    script(tool('propose', named('Um')), tool('propose', named('Dois')));
    readers = [verdict('not_done', problem('Falta o preço.')), verdict('done')];
    const r = await turn();
    expect(agent(r)).toBe('Dois');
    expect(r).toMatchObject({ reply: 'Proposta Dois.', check: { status: 'ok' } });
    expect(r.draft.open).toBeUndefined();
    expect(bodies()[1]?.messages.at(-1)?.content).toContain('Falta o preço.');
    expect(checks()[1]?.messages[1]?.content).toContain('Falta o preço.');
  });

  it('stops after three checks with the best proposal and what is left (3)', async () => {
    script(...['Um', 'Dois', 'Três'].map((n) => tool('propose', named(n))));
    readers = [
      verdict('done', problem('a'), problem('b')),
      verdict('done', problem('c')),
      verdict('done', problem('d'), problem('e'), problem('f', false)),
    ];
    const r = await turn();
    expect([bodies().length, checks().length]).toEqual([3, 3]);
    expect(agent(r)).toBe('Dois');
    expect(r).toMatchObject({ reply: 'Proposta Dois.', check: { status: 'open' } });
    expect(r.draft.open).toEqual(['c']);
    expect(r.preview.warnings).toContain('c');
  });

  it('keeps the proposal and its points when the builder leaves them, or asks (3)', async () => {
    readers = [verdict('done', problem('Preço inventado.'))];
    script(tool('propose', named('Um')), says('OK'));
    let r = await turn();
    expect(r).toMatchObject({ reply: 'Proposta Um.', check: { status: 'open' } });
    expect(r.draft.open).toEqual(['Preço inventado.']);
    script(tool('propose', named('Um')), tool('ask', { question: 'Quanto?', options: ['1', '2'] }));
    r = await turn();
    expect(r).toMatchObject({ reply: 'Quanto?', choices: ['1', '2'] });
    expect(r.draft.open).toEqual(['Preço inventado.']);
  });

  it('a check that cannot run never costs the proposal, nor hides what was known (5)', async () => {
    const broken = { json: {}, status: 400 };
    script(tool('propose', named('Um')));
    for (const reader of [says('Está bom!'), broken]) {
      readers = [reader];
      const r = await turn();
      expect(r.error).toBeUndefined();
      expect(r).toMatchObject({ reply: 'Proposta Um.', check: { status: 'skipped' } });
    }
    readers = [verdict('done', problem('Preço inventado.')), broken];
    script(tool('propose', named('Um')), tool('propose', named('Dois')));
    const r = await turn();
    expect(agent(r)).toBe('Dois');
    expect(r.check).toEqual({ status: 'unconfirmed', requests: [] });
    expect(r.draft.open).toEqual(['Preço inventado.']);
  }, 20_000);

  it('spends at most its share on checks and corrections (4)', async () => {
    const dear = verdict('done', problem('a'));
    dear.json.usage = { prompt_tokens: 75_000, completion_tokens: 0 };
    readers = [dear];
    script(tool('propose', named('Um')), tool('propose', named('Dois')));
    const r = await turn();
    expect([bodies().length, checks().length]).toEqual([1, 1]);
    expect(r).toMatchObject({ reply: 'Proposta Um.', check: { status: 'open' } });
  });

  it('writes the AI agents of a big request at once, and joins them in a flow (7)', async () => {
    const parts = ['new:v', 'new:t', 'new:q'].map((target) => ({
      target,
      brief: `Parte ${target}`,
    }));
    const flow = {
      summary: 'Vendas e trocas.',
      flows: [
        {
          target: 'new:b',
          name: 'Loja',
          start: 'ia',
          steps: [
            {
              id: 'ia',
              type: 'ai',
              agentId: 'new:v',
              goal: 'Vender',
              routes: [{ name: 'troca', when: 'trocar', next: 'tr' }],
            },
            { id: 'tr', type: 'ai', agentId: 'new:t', goal: 'Trocar', routes: [] },
          ],
        },
      ],
    };
    p.requests.length = 0;
    const joined: string[] = [];
    p.on('/chat/completions', (r) => {
      const b = JSON.parse(r.body) as Asked;
      const end = b.messages.at(-1)?.content ?? '';
      if (offers(b, 'verdict')) return PASSED;
      if (!offers(b, 'ask')) {
        const target = /Agente: (\S+)/.exec(end)?.[1];
        // one writer never gets there
        if (target === 'new:q' || !target) return says('Não sei.');
        return {
          ...tool('propose', {
            summary: 'x',
            // what is not its part is left out
            agents: [
              { target, name: `Agente ${target.slice(4)}`, instructions: 'Atenda bem.' },
              { target: 'new:outro', name: 'Outro', instructions: 'x' },
            ],
            flows: [{ target: 'new:z', name: 'Z' }],
          }),
          delayMs: 100,
        };
      }
      if (b.messages.at(-1)?.role !== 'tool') return tool('delegate', { parts });
      joined.push(end);
      return tool('propose', flow);
    });
    const r = await turn();
    expect(r.draft.items.map((i: { alias: string }) => i.alias)).toEqual([
      'new:v',
      'new:t',
      'new:b',
    ]);
    expect(joined[0]).toContain('new:v: escrito');
    expect(joined[0]).toContain('new:q: não foi escrito');
    expect(r).toMatchObject({ reply: 'Vendas e trocas.', check: { status: 'ok' } });
  });

  it('says what it is doing while it works (6)', async () => {
    script(tool('propose', named('Um')), tool('propose', named('Dois')));
    readers = [verdict('done', problem('a')), { ...verdict('done'), delayMs: 400 } as Scripted];
    const { body } = await send();
    let progress: unknown[] = [];
    for (let i = 0; i < 100 && progress.length < 4; i++) {
      const r = await call('mara', 'GET', `/bot-builder/turns/${body.turnId}`);
      progress = r.body.progress ?? progress;
      await new Promise((x) => setTimeout(x, 10));
    }
    expect(progress).toEqual([
      { code: 'working' },
      { code: 'checking' },
      { code: 'fixing', count: 1 },
      { code: 'rechecking' },
    ]);
    await finish(body.turnId);
  });
});

describe('limits (criterion 4)', () => {
  it('two turns at a time, ten a minute', () =>
    inOneMinute(async () => {
      p.on('/chat/completions', { ...says('Oi'), delayMs: 600 });
      const a = await send();
      const b = await send();
      expect([a.status, b.status]).toEqual([202, 202]);
      expect(await send()).toMatchObject({ status: 429, body: { error: 'builder_busy' } });
      await Promise.all([finish(a.body.turnId), finish(b.body.turnId)]);
      p.on('/chat/completions', says('Oi'));
      const more: string[] = [];
      for (let i = 0; i < 7; i++) {
        const r = await send();
        expect(r.status).not.toBe(400);
        if (r.status === 202) more.push(r.body.turnId);
      }
      expect(await send()).toMatchObject({ status: 429, body: { error: 'builder_rate_limited' } });
      // the budget test below counts the usage of every turn
      await Promise.all(more.map((t) => finish(t)));
    }));

  it('stops at its share of the budget, before the turn and inside it', async () => {
    const url = `/admin/ai/connections/${model.connectionId}`;
    const set = async (monthlyTokensPerCompany: number) => {
      const res = await app.inject({
        method: 'PATCH',
        url,
        headers: { ...CSRF, cookie: await login('sara') },
        payload: { monthlyTokensPerCompany },
      });
      expect(res.statusCode).toBe(200);
    };
    const used = await withSystem(owner.db, async (tx) =>
      (await tx.select().from(schema.aiUsage)).reduce(
        (n, u) => n + u.promptTokens + u.completionTokens,
        0,
      ),
    );
    // one more call of 110 tokens reaches 30%
    await set(Math.ceil((used + 100) / 0.3));
    script(tool('view_item', { target: 'F9' }));
    expect((await turn()).error).toEqual({ code: 'builder_budget' });
    expect(bodies()).toHaveLength(1);
    expect(await send()).toMatchObject({ status: 429, body: { error: 'builder_budget' } });
    await set(0);
    expect(await send()).toMatchObject({ status: 429, body: { error: 'budget_exhausted' } });
    await set(1_000_000);
  });
});

describe('apply and undo (criteria 16-23)', () => {
  it('stores the reviewed draft once, then takes it back', async () => {
    script(tool('propose', proposal));
    const { draft } = await turn();
    const applied = await call('mara', 'POST', '/bot-builder/apply', { companyId: id.x, draft });
    expect(applied.status).toBe(200);
    expect(applied.body.items.map((i: { name: string }) => i.name)).toEqual(['Vendedora', 'Velas']);
    const again = await call('mara', 'POST', '/bot-builder/apply', { companyId: id.x, draft });
    expect(again).toMatchObject({ status: 409, body: { error: 'already_applied' } });
    const state = await call('bruno', 'GET', `/bot-builder?companyId=${id.x}`);
    expect(state.body.lastApply).toMatchObject({ id: applied.body.applyId, by: 'Mara' });
    const undo = `/bot-builder/applies/${applied.body.applyId}/undo`;
    expect((await call('ana', 'POST', undo)).status).toBe(403);
    expect((await call('yuri', 'POST', undo)).status).toBe(404);
    expect((await call('bruno', 'POST', undo)).status).toBe(200);
    const list = await call('mara', 'GET', `/bot-agents?companyId=${id.x}`);
    expect(list.body.items).toEqual([]);
  });

  it('applies and undoes a flow with deal data only while the worker reads it (87-bot-deal-fields 17)', async () => {
    const key = 'flow:reads:deal-data';
    const say = () => redis.set(key, '1', 'EX', 90);
    const seven = { closeOn: { from: 'days', days: 7 } };
    const withDeal = (target: string, deal: object) => ({
      summary: 'Negócio.',
      flows: [
        {
          target,
          name: 'Prazo',
          start: 'd',
          steps: [
            { id: 'd', type: 'deal', title: 'Pedido', next: 'fim', ...deal },
            { id: 'fim', type: 'end' },
          ],
        },
      ],
    });
    const apply = (draft: unknown) =>
      call('mara', 'POST', '/bot-builder/apply', { companyId: id.x, draft });
    const flows = async () =>
      (await call('mara', 'GET', `/bot-agents?companyId=${id.x}`)).body.items.length;
    script(tool('propose', withDeal('new:p', seven)));
    const { draft } = await turn();
    const before = await flows();
    try {
      await redis.del(key);
      expect(await apply(draft)).toMatchObject({ status: 503, body: { error: 'updating' } });
      expect(await flows()).toBe(before);
      await say();
      // the same draft goes in once the worker is there: nothing of the refusal stayed
      expect((await apply(draft)).status).toBe(200);
      // a change that takes the deadline out, and its undo, which would bring it back
      const seen = await turnWith(withDeal('F1', {}));
      const changed = await apply(seen.draft);
      expect(changed.status).toBe(200);
      const undo = `/bot-builder/applies/${changed.body.applyId}/undo`;
      await redis.del(key);
      expect(await call('mara', 'POST', undo)).toMatchObject({ status: 503 });
      await say();
      expect((await call('mara', 'POST', undo)).status).toBe(200);
    } finally {
      await redis.del(key);
    }
  });

  it('refuses a draft that tries to switch a bot on', async () => {
    script(tool('propose', proposal));
    const { draft } = await turn();
    draft.items.find((i: { kind: string }) => i.kind === 'flow').patch.active = true;
    expect(
      await call('mara', 'POST', '/bot-builder/apply', { companyId: id.x, draft }),
    ).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
  });

  it('never logs a key or a text', () => {
    const all = logs.join('');
    expect(all).toContain('builder turn done');
    expect(all).not.toContain(KEY);
    expect(all).not.toContain('Venda velas');
    expect(all).not.toContain('bot de vendas');
  });
});

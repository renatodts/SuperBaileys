import { randomUUID } from 'node:crypto';
import type { Flow } from '@superbaileys/bot-engine';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CrmOutcome,
  commitCrmCall,
  type DealsRead,
  type DeferredCrm,
  dryRunCrmTool,
  runCrmTool,
} from '../src/ai-crm.js';
import { botOnInbound } from '../src/bot.js';
import {
  createAgent,
  setNumberBot,
  simulate as simulateFlow,
  updateAgent,
} from '../src/bot-agents.js';
import { type AiCall, type AiTurnRef, applyAiTurn, prepareAiTurn } from '../src/bot-ai.js';
import { applyDealFill } from '../src/bot-deal-ai.js';
import { companyToday, dealDataSpec, dealPrivacy, picksOf } from '../src/bot-deal-data.js';
import { createDb, type DbHandle } from '../src/client.js';
import { createField, deleteField } from '../src/contacts.js';
import { createDeal } from '../src/deal-create.js';
import { updateDeal } from '../src/deals.js';
import { type Actor, type InboundMessage, ingestInbound } from '../src/inbox.js';
import { companyFunnels, createPipeline, deletePipeline } from '../src/pipelines.js';
import {
  agencies,
  aiAgents,
  aiConnections,
  auditLog,
  botRuns,
  companies,
  companyMembers,
  contacts,
  conversations,
  dealSales,
  deals,
  messages,
  stores,
  users,
  waNumbers,
} from '../src/schema.js';
import { hashOfLink } from '../src/store-messages.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 86-bot-deal-fields against Postgres with RLS: the owner, the expected close date and the deal
// fields, by the "Negócio" step and by the AI's deal tools.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cipher = createSecretCipher('x'.repeat(40), 'ai_connections/v1');
const id = {
  agency: '',
  x: '',
  y: '',
  number: '',
  user: '',
  rui: '',
  twin: '',
  alien: '',
  ai: '',
};
let actor: Actor;
let mainId = '';
let today = '';

const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);
const asOwner = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);

const FIELDS = [
  { key: 'cep', label: 'CEP', type: 'text' as const },
  { key: 'origem', label: 'Origem', type: 'select' as const, options: ['Site', 'Loja'] },
  { key: 'gostos', label: 'Gostos', type: 'multiselect' as const, options: ['Azul', 'Verde'] },
  { key: 'entrega', label: 'Entrega', type: 'date' as const },
  { key: 'urgente', label: 'Urgente', type: 'boolean' as const },
];

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 6 });
  await asOwner(async (tx) => {
    const [a] = await tx.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    if (!a) throw new Error('seed');
    const [x, y] = await tx
      .insert(companies)
      .values([
        { agencyId: a.id, name: 'X' },
        { agencyId: a.id, name: 'Y' },
      ])
      .returning();
    const us = await tx
      .insert(users)
      .values(
        [
          ['Ana', 'ana'],
          ['Rui Sá', 'rui'],
          ['Lia', 'lia1'],
          ['Lia', 'lia2'],
          ['Zeca', 'zeca'],
        ].map(([name, mail]) => ({
          name: name as string,
          email: `${mail}@x.test`,
          passwordHash: 'x',
        })),
      )
      .returning();
    const [ana, rui, lia1, lia2, zeca] = us.map((u) => u.id) as [
      string,
      string,
      string,
      string,
      string,
    ];
    await tx.insert(companyMembers).values([
      ...[ana, rui, lia1, lia2].map((userId) => ({
        agencyId: a.id,
        companyId: x?.id as string,
        userId,
        role: 'agent' as const,
      })),
      { agencyId: a.id, companyId: y?.id as string, userId: zeca, role: 'agent' as const },
    ]);
    const [n] = await tx
      .insert(waNumbers)
      .values({ agencyId: a.id, companyId: x?.id as string, label: 'Loja' })
      .returning();
    const connId = randomUUID();
    await tx.insert(aiConnections).values({
      id: connId,
      agencyId: a.id,
      name: 'OpenRouter',
      preset: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: cipher.encrypt(Buffer.from('sk-test-key-1234'), `ai_connections:${connId}:api_key`),
      keyHint: '1234',
    });
    const [ai] = await tx
      .insert(aiAgents)
      .values({
        agencyId: a.id,
        companyId: x?.id as string,
        name: 'Vendas',
        connectionId: connId,
        model: 'm1',
        instructions: 'Seja breve.',
      })
      .returning();
    Object.assign(id, {
      agency: a.id,
      x: x?.id,
      y: y?.id,
      user: ana,
      rui,
      twin: lia1,
      alien: zeca,
      number: n?.id,
      ai: ai?.id,
    });
  });
  actor = { id: id.user, name: 'Ana', roleIn: (c) => (c === id.x || c === id.y ? 'admin' : null) };
  mainId = (await inX((tx) => createAgent(tx, actor, { companyId: id.x, name: 'Principal' }))).id;
  await inX(async (tx) => {
    for (const f of FIELDS) await createField(tx, actor, { companyId: id.x, ...f }, 'deal');
  });
  await withTenant(app.db, { agencyId: id.agency, companyIds: [id.y] }, (tx) =>
    createField(
      tx,
      actor,
      { companyId: id.y, key: 'alheio', label: 'Alheio', type: 'text' },
      'deal',
    ),
  );
  today = await inX((tx) => companyToday(tx, id.x));
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const deal = (over: Record<string, unknown> = {}) => ({
  type: 'deal',
  title: { from: 'text', text: 'Pedido de {{nome}}' },
  ...over,
});
const ask = { type: 'question', text: 'Mais algo?', save: { to: 'var', name: 'x' } };
const flowOf = (steps: Record<string, unknown>, start = 'neg'): Flow =>
  ({ version: 2, start, steps }) as Flow;

let seq = 0;
let phone = '';

beforeEach(() => {
  seq += 1;
  phone = `55119${String(20_000_000 + seq)}`;
});

/** The number's bot with these steps; `simulate` = "Simular atendente" of one second. */
async function setFlow(flow: Flow, simulate = false, maxMessages = 20) {
  await inX((tx) =>
    updateAgent(tx, actor, mainId, {
      flow,
      active: true,
      maxMessages,
      handoffKeywords: ['atendente'],
      simulate: { on: simulate, minSeconds: 1, maxSeconds: 1 },
    }),
  );
  await inX((tx) => setNumberBot(tx, actor, id.number, mainId));
  await withSystem(owner.db, (tx) =>
    tx
      .update(waNumbers)
      .set({ botLinkedAt: new Date(Date.now() - 3600_000) })
      .where(eq(waNumbers.id, id.number)),
  );
}

function inbound(text: string, over: Partial<InboundMessage> = {}): InboundMessage {
  return {
    agencyId: id.agency,
    companyId: id.x,
    numberId: id.number,
    waMessageId: `WA-${randomUUID()}`,
    chatJid: `${phone}@s.whatsapp.net`,
    fromMe: false,
    pushName: 'Bia',
    timestamp: Math.floor(Date.now() / 1000),
    kind: 'text',
    text,
    ...over,
  };
}

async function customer(text: string, over: Partial<InboundMessage> & { offline?: boolean } = {}) {
  const e = inbound(text, over);
  await ingestInbound(app.db, e);
  const out = await botOnInbound(app.db, { ...e, offline: over.offline });
  return { e, out };
}

async function conv() {
  const rows = await withSystem(owner.db, (tx) =>
    tx
      .select({ c: conversations })
      .from(conversations)
      .innerJoin(contacts, eq(contacts.id, conversations.contactId))
      .where(eq(contacts.phone, phone)),
  );
  const c = rows[0]?.c;
  if (!c) throw new Error('no conversation');
  return c;
}

const timeline = (conversationId: string) =>
  withSystem(owner.db, (tx) =>
    tx
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(asc(messages.createdAt), asc(messages.id)),
  );

const runOf = async (conversationId: string) =>
  (
    await withSystem(owner.db, (tx) =>
      tx.select().from(botRuns).where(eq(botRuns.conversationId, conversationId)),
    )
  ).at(-1);

const text = (t: string) => ({ from: 'text', text: t });
const later = (days: number) => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const refOf = (r: { conversationId: string; runId: string; turn: number }): AiTurnRef => ({
  agencyId: id.agency,
  companyId: id.x,
  conversationId: r.conversationId,
  runId: r.runId,
  turn: r.turn,
});
const dealsOf = (cid: string) =>
  asOwner((tx) =>
    tx.select().from(deals).where(eq(deals.conversationId, cid)).orderBy(asc(deals.createdAt)),
  );
const linesOf = async (cid: string) =>
  (await timeline(cid))
    .map((m) => m.payload as Record<string, unknown> | null)
    .filter((p) => p?.event === 'bot_deal');
const notesOf = async (cid: string) =>
  (await timeline(cid)).filter((m) => m.kind === 'note').map((m) => m.text);
const auditOf = (dealId: string, action: string) =>
  asOwner((tx) =>
    tx
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.targetId, dealId), eq(auditLog.action, action)))
      .orderBy(asc(auditLog.createdAt), asc(auditLog.id)),
  );
const fieldId = async (key: string) =>
  (await inX((tx) => tx.query.dealFields.findMany())).find((f) => f.key === key)?.id as string;

/** One deal of the step, and what the history says of it. */
async function born(over: Record<string, unknown>) {
  await setFlow(flowOf({ neg: deal({ ...over, next: 'q' }), q: ask }));
  const { out } = await customer('oi');
  const c = await conv();
  const [row] = await dealsOf(c.id);
  if (!row) throw new Error('no deal');
  return { c, row, out, line: (await linesOf(c.id))[0] ?? {} };
}

describe('the step (4, 5, 7)', () => {
  it('stores each datum, says so in the history and touches nothing of the conversation', async () => {
    const { c, row, line, out } = await born({
      owner: { from: 'user', id: id.rui },
      closeOn: { from: 'days', days: 7 },
      fields: [
        { key: 'cep', fill: text('01310') },
        { key: 'origem', fill: text('Site') },
        { key: 'entrega', fill: text('31/01/2027') },
        { key: 'gostos', fill: text('') },
      ],
    });
    expect(row).toMatchObject({
      ownerUserId: id.rui,
      expectedCloseOn: later(7),
      customFields: { cep: '01310', origem: 'Site', entrega: '2027-01-31' },
    });
    expect(line).toMatchObject({
      owner: 'Rui Sá',
      closeOn: later(7),
      fields: ['CEP', 'Origem', 'Entrega'],
    });
    expect(line).not.toHaveProperty('notes');
    // fields by name only, in the history and in the run's actions
    expect(JSON.stringify(line)).not.toContain('01310');
    const run = await runOf(c.id);
    // every later agent of the run reads its actions: no value, no name of a person (review 1)
    expect(JSON.stringify(run?.state)).toContain('Dados: responsável, previsão, CEP');
    expect(JSON.stringify(run?.state)).not.toMatch(/01310|Rui/);
    expect(JSON.stringify(run?.state)).not.toContain(later(7));
    // the deal's owner is not the conversation's: the bot goes on
    expect(c.ownerUserId).toBeNull();
    expect(run?.endedAt).toBeNull();
    expect(out.sends.map((s) => s.text)).toEqual(['Mais algo?']);
  });

  it.each([
    ['a name without case or accents', 'rui sa', 'rui'],
    ['an e-mail', 'RUI@x.test', 'rui'],
    ['two people with the name', 'Lia', null],
    ['one of them by e-mail', 'lia1@x.test', 'twin'],
    ['a person of another company', 'Zeca', null],
    ["another company's e-mail", 'zeca@x.test', null],
    ['nobody', 'Beto', null],
  ] as const)('owner by text: %s', async (_n, given, who) => {
    const { row, line } = await born({ owner: text(given) });
    expect(row.ownerUserId).toBe(who ? id[who] : null);
    expect(line.notes).toEqual(who ? undefined : ['owner']);
    expect(JSON.stringify(line)).not.toContain('@');
  });

  it('dates: today stays, yesterday and one that does not exist are left out', async () => {
    for (const [given, stored] of [
      [today, today],
      [later(1).split('-').reverse().join('/'), later(1)],
      [later(-1), null],
      ['2027-02-30', null],
      ['amanhã', null],
    ] as const) {
      phone = `55118${String(20_000_000 + ++seq)}`;
      const { row, line } = await born({ closeOn: text(given) });
      expect(row.expectedCloseOn).toBe(stored);
      expect(line.notes).toEqual(stored ? undefined : ['closeOn']);
    }
    const zone = (timezone: string) =>
      asOwner((tx) => tx.update(companies).set({ timezone }).where(eq(companies.id, id.x)));
    await zone('Pacific/Kiritimati');
    const east = await inX((tx) => companyToday(tx, id.x));
    await zone('Pacific/Pago_Pago');
    const west = await inX((tx) => companyToday(tx, id.x));
    await zone('America/Sao_Paulo');
    expect(east > west).toBe(true);
  });

  it('a value that does not fit, a person or a field gone since: noted, and the deal is made', async () => {
    const extra = await inX((tx) =>
      createField(tx, actor, { companyId: id.x, key: 'some', label: 'Some', type: 'text' }, 'deal'),
    );
    const step = deal({
      owner: { from: 'user', id: id.rui },
      fields: [
        { key: 'origem', fill: text('Feira') },
        { key: 'cep', fill: text('1') },
        { key: 'some', fill: text('x') },
      ],
    });
    await setFlow(flowOf({ neg: step }));
    const member = eq(companyMembers.userId, id.rui);
    await asOwner((tx) => tx.delete(companyMembers).where(member));
    await inX((tx) => deleteField(tx, extra.id, actor, 'deal'));
    try {
      await customer('oi');
      const c = await conv();
      const [row] = await dealsOf(c.id);
      expect(row).toMatchObject({ ownerUserId: null, customFields: { cep: '1' } });
      expect((await linesOf(c.id))[0]?.notes).toEqual(['owner', 'field:Origem', 'field:some']);
    } finally {
      await asOwner((tx) =>
        tx
          .insert(companyMembers)
          .values({ agencyId: id.agency, companyId: id.x, userId: id.rui, role: 'agent' }),
      );
    }
  });

  it('"Testar" says them with the values and creates nothing', async () => {
    const flow = flowOf({
      neg: deal({
        owner: { from: 'user', id: id.rui },
        closeOn: { from: 'days', days: 0 },
        fields: [
          { key: 'cep', fill: text('01310') },
          { key: 'origem', fill: text('Feira') },
        ],
      }),
    });
    const before = await asOwner((tx) => tx.select().from(deals));
    const r = await inX((tx) =>
      simulateFlow(tx, actor, { companyId: id.x, flow, maxMessages: 20 } as never),
    );
    expect(r.deals).toMatchObject([
      {
        owner: 'Rui Sá',
        closeOn: today,
        fields: [{ label: 'CEP', value: '01310' }],
        notes: ['field:Origem'],
      },
    ]);
    expect(await asOwner((tx) => tx.select().from(deals))).toHaveLength(before.length);
  });
});

describe('saving the flow (3)', () => {
  const save = (over: Record<string, unknown>) =>
    inX((tx) => updateAgent(tx, actor, mainId, { flow: flowOf({ neg: deal(over) }) }));
  it.each<[string, () => Record<string, unknown>, string]>([
    [
      "another company's person",
      () => ({ owner: { from: 'user', id: id.alien } }),
      'missing_owner',
    ],
    [
      "another company's field",
      () => ({ fields: [{ key: 'alheio', fill: text('x') }] }),
      'missing_field',
    ],
  ])('refuses %s', async (_n, over, code) => {
    await expect(save(over())).rejects.toMatchObject({
      status: 422,
      code: 'invalid_flow',
      detail: { problems: [{ stepId: 'neg', code }] },
    });
  });
});

describe('a deal the AI fills (6)', () => {
  it('asks for each datum with what it accepts, never an e-mail, and stores what fits', async () => {
    await setFlow(
      flowOf({
        neg: deal({
          agentId: id.ai,
          owner: { from: 'ai', about: 'quem atendeu' },
          closeOn: { from: 'ai' },
          fields: [
            { key: 'cep', fill: { from: 'ai' } },
            { key: 'origem', fill: { from: 'ai' } },
            { key: 'urgente', fill: { from: 'ai' } },
            { key: 'gostos', fill: { from: 'ai' } },
          ],
          next: 'q',
        }),
        q: ask,
      }),
    );
    const { out } = await customer('falei com o Rui, quero para já');
    if (!out.schedule.ai) throw new Error('no fill queued');
    const ref = refOf(out.schedule.ai);
    const p = await prepareAiTurn(app.db, cipher, ref);
    if (p.kind !== 'fill') throw new Error(p.kind);
    const props = p.call.tools[0]?.parameters.properties as Record<
      string,
      { enum?: string[]; description: string }
    >;
    expect(Object.keys(props)).toEqual([
      'responsavel',
      'previsao',
      'campo_cep',
      'campo_origem',
      'campo_gostos',
      'campo_urgente',
    ]);
    // two people of one name can't be told apart
    expect([...(props.responsavel?.enum ?? [])].sort()).toEqual(['Ana', 'Rui Sá']);
    expect(props.responsavel?.description).toContain('quem atendeu');
    expect(props.previsao?.description).toContain(today);
    expect(props.campo_origem?.description).toContain('Site');
    expect(JSON.stringify([p.call.tools, p.call.messages])).not.toMatch(/@x\.test|Zeca/);
    await applyDealFill(app.db, ref, p.call.stepId, {
      owner: 'Rui Sá',
      closeOn: later(3),
      fields: { cep: '12345', origem: 'Feira', urgente: 'true', gostos: 'Azul | Verde' },
    });
    const c = await conv();
    expect((await dealsOf(c.id))[0]).toMatchObject({
      ownerUserId: id.rui,
      expectedCloseOn: later(3),
      customFields: { cep: '12345', urgente: 'Sim', gostos: ['Azul', 'Verde'] },
    });
    expect((await linesOf(c.id))[0]?.notes).toEqual(['field:Origem']);
  });
});

describe("the AI's tools (8, 10-14)", () => {
  const ALL = ['$owner', '$closeOn', ...FIELDS.map((f) => f.key)];
  type Tool = 'ler_contato' | 'criar_negocio' | 'mover_negocio';

  const talk = async (picks: string[] = ALL) => {
    const ia = { type: 'ai', agentId: id.ai, goal: 'Vender', routes: [] };
    await setFlow(flowOf({ ia }, 'ia'));
    await customer('oi');
    const c = await conv();
    const run = await runOf(c.id);
    const ref = refOf({ conversationId: c.id, runId: run?.id as string, turn: run?.turn ?? 0 });
    /** A turn of the AI: what it read is of that turn only. */
    const turn = () => {
      const call = {
        contactId: c.contactId,
        crm: { fields: [], tags: [], dealFields: picks },
        offered: ['ler_contato', 'criar_negocio', 'mover_negocio'],
        aiAgentName: 'Vendas',
        flowName: 'Principal',
        dealsRead: {} as DealsRead,
      } as unknown as AiCall;
      const tool = (name: Tool, args: Record<string, string> = {}) =>
        runCrmTool(app.db, ref, call, name, args).then((r) => r.content);
      const defer = async (list: DeferredCrm[], d: DeferredCrm) => {
        const r = await dryRunCrmTool(app.db, ref, call, d.tool, d.args, list);
        if (r.ok) {
          list.push({
            ...d,
            ...(r.pipelineId ? { pipelineId: r.pipelineId } : {}),
            ...(r.deal ? { deal: r.deal } : {}),
          });
        }
        return r;
      };
      const commit = (d: DeferredCrm | undefined): Promise<CrmOutcome> =>
        inX((tx) => commitCrmCall(tx, ref, call, d as DeferredCrm));
      return { call, tool, defer, commit };
    };
    const add = (over: Partial<Parameters<typeof createDeal>[2]> = {}) =>
      inX((tx) =>
        createDeal(tx, actor, {
          contactId: c.contactId as string,
          conversationId: c.id,
          title: 'Velas',
          ownerUserId: null,
          ...over,
        }),
      );
    const only = async () => {
      const [d, ...more] = await dealsOf(c.id);
      if (!d || more.length > 0) throw new Error('one deal expected');
      return d;
    };
    return { c, ref, turn, add, only, ...turn() };
  };

  it('creates with the data; a call with one that does not fit writes nothing and says why', async () => {
    const { c, tool, only } = await talk();
    const bad = await tool('criar_negocio', {
      titulo: 'Velas',
      previsao: '2020-01-01',
      campo_cep: '01310',
    });
    expect(bad).toMatch(/^erro: previsão inválida\. Use uma data AAAA-MM-DD, de \d{4}-/);
    expect(bad).toContain('repita sem esse dado');
    expect(await dealsOf(c.id)).toEqual([]);
    // one that is wrong does not let the others in, and each is named
    const both = await tool('criar_negocio', {
      titulo: 'Velas',
      responsavel: 'Zeca',
      campo_origem: 'Feira',
      campo_cep: '01310',
    });
    expect(both).toContain('responsável não encontrado. Pessoas: ');
    expect(both).toContain('Rui Sá');
    expect(both).toContain('valor inválido para Origem');
    expect(both).not.toMatch(/Zeca|@/);
    expect(await dealsOf(c.id)).toEqual([]);
    // the same call without it goes through
    expect(await tool('criar_negocio', { titulo: 'Velas', campo_cep: '01310' })).toBe(
      'feito: Negócio criado: Velas (etapa Novo). Dados: CEP',
    );
    expect(await only()).toMatchObject({ customFields: { cep: '01310' }, ownerUserId: null });
  });

  it('refuses a datum the agent did not pick; with nothing picked it is ignored as ever', async () => {
    const some = await talk(['cep']);
    expect(await some.tool('criar_negocio', { titulo: 'A', responsavel: 'Rui Sá' })).toMatch(
      /^erro: dado não disponível: responsável/,
    );
    expect(await dealsOf(some.c.id)).toEqual([]);
    phone = `55118${String(20_000_000 + ++seq)}`;
    const none = await talk([]);
    expect(
      await none.tool('criar_negocio', { titulo: 'A', responsavel: 'Rui Sá', campo_cep: '1' }),
    ).toBe('feito: Negócio criado: A (etapa Novo)');
    expect(await none.only()).toMatchObject({ ownerUserId: null, customFields: {} });
    expect(await none.tool('mover_negocio', { campo_cep: '1' })).toMatch(/^erro: /);
    expect(await none.tool('ler_contato')).not.toContain('Responsável');
    expect(await inX((tx) => dealDataSpec(tx, id.x, picksOf([])))).toBeUndefined();
  });

  it('fills an open deal where it is or on its way, with its history', async () => {
    const { c, tool, add, only } = await talk();
    await add();
    expect(await tool('mover_negocio', { responsavel: 'Rui Sá', previsao: later(5) })).toBe(
      `feito: Negócio Velas atualizado. Dados: responsável, previsão`,
    );
    expect(await tool('mover_negocio', { etapa: 'Proposta', campo_gostos: 'Azul' })).toBe(
      'feito: Negócio Velas movido para Proposta. Dados: Gostos',
    );
    const d = await only();
    expect(d).toMatchObject({
      ownerUserId: id.rui,
      expectedCloseOn: later(5),
      customFields: { gostos: ['Azul'] },
    });
    const rows = await auditOf(d.id, 'deal.update');
    expect(rows.map((r) => r.actorName)).toEqual(['Bot Vendas', 'Bot Vendas']);
    expect(rows.map((r) => r.detail)).toMatchObject([
      { changes: { owner: { from: null, to: 'Rui Sá' }, expectedCloseOn: { to: later(5) } } },
      { field: 'Gostos', type: 'multiselect' },
    ]);
    expect(await auditOf(d.id, 'deal.move')).toHaveLength(1);
    // the conversation and the bot are as they were
    expect((await conv()).ownerUserId).toBeNull();
    expect((await runOf(c.id))?.endedAt).toBeNull();
    // a bad datum stops the move too
    expect(await tool('mover_negocio', { etapa: 'Novo', campo_origem: 'Feira' })).toMatch(/^erro/);
    expect(await auditOf(d.id, 'deal.move')).toHaveLength(1);
  });

  it('never takes a deal from a colleague', async () => {
    const { tool, add, only } = await talk();
    await add({ ownerUserId: id.user });
    expect(await tool('mover_negocio', { responsavel: 'Rui Sá', campo_cep: '1' })).toMatch(
      /^erro: o negócio já tem responsável, Ana\. Nada foi salvo; repita sem o responsável/,
    );
    expect(await only()).toMatchObject({ ownerUserId: id.user, customFields: {} });
    // the same person is no change
    expect(await tool('mover_negocio', { responsavel: 'Ana', campo_cep: '1' })).toMatch(/^feito/);
  });

  it('changes what is filled only after reading it in this turn', async () => {
    const { turn, add, only } = await talk();
    const d = await add({ expectedCloseOn: later(9) });
    await inX((tx) => updateDeal(tx, actor, d.dealId, { fields: { cep: 'antigo' } } as never));
    const first = turn();
    // two filled data, one of them read: the call is refused whole and gives the other
    first.call.dealsRead = { [d.dealId]: { $closeOn: later(9) } };
    const ask2 = { previsao: later(2), campo_cep: 'novo' };
    const refused = await first.tool('mover_negocio', ask2);
    expect(refused).toMatch(/^erro: já preenchido: CEP: antigo\. Nada foi salvo/);
    expect(await only()).toMatchObject({
      expectedCloseOn: later(9),
      customFields: { cep: 'antigo' },
    });
    // the answer counts as having read it
    expect(await first.tool('mover_negocio', ask2)).toMatch(/^feito/);
    expect(await only()).toMatchObject({
      expectedCloseOn: later(2),
      customFields: { cep: 'novo' },
    });
    // what one turn read does not serve the next one, unless it reads the contact
    const next = turn();
    expect(await next.tool('mover_negocio', { campo_cep: 'outro' })).toMatch(/^erro: já/);
    const read = turn();
    expect(await read.tool('ler_contato')).toContain('CEP: novo');
    expect(await read.tool('mover_negocio', { campo_cep: 'outro' })).toMatch(/^feito/);
    // a person changed it after the reading
    await inX((tx) => updateDeal(tx, actor, d.dealId, { fields: { cep: 'da Ana' } } as never));
    expect(await read.tool('mover_negocio', { campo_cep: 'da IA' })).toContain('CEP: da Ana');
    expect(await only()).toMatchObject({ customFields: { cep: 'da Ana' } });
  });

  it('ler_contato shows only the picked data, with a purchase link hidden, and a search refuses them', async () => {
    const { c, tool, add } = await talk(['$owner', 'cep', 'gostos']);
    const link = `https://loja.test/pay/${'a1B2'.repeat(12)}`;
    const d = await add({ ownerUserId: id.rui, expectedCloseOn: later(9) });
    await inX((tx) =>
      updateDeal(tx, actor, d.dealId, {
        fields: { cep: `veja ${link}`, gostos: ['Azul'], origem: 'Site' },
      } as never),
    );
    await asOwner(async (tx) => {
      const base = { agencyId: id.agency, companyId: id.x };
      const [s] = await tx
        .insert(stores)
        .values({ ...base, baseUrl: 'https://loja.test', readKey: Buffer.from('k') } as never)
        .returning();
      await tx.insert(dealSales).values({
        ...base,
        dealId: d.dealId,
        storeId: s?.id as string,
        shape: 'x',
        won: true,
        linkHash: hashOfLink(link),
      });
    });
    const read = await tool('ler_contato');
    expect(read).toContain('  Responsável: Rui Sá');
    expect(read).toContain('  Gostos: Azul');
    expect(read).toContain('  CEP: veja ');
    expect(read).not.toContain('a1B2');
    expect(read).not.toMatch(/Previsão|Origem|Entrega/);
    const secret = await inX((tx) => dealPrivacy(tx, c.contactId as string, ['cep', 'gostos']));
    expect(secret).toEqual(expect.arrayContaining(['Azul', `veja ${link}`]));
    expect(await tool('mover_negocio', { campo_cep: '9' })).not.toContain('a1B2');
    // the owner and the date too, where they are picked (review 3)
    const all = await inX((tx) => dealPrivacy(tx, c.contactId as string, ['$owner', '$closeOn']));
    expect(all).toEqual(['Rui Sá', later(9), later(9).split('-').reverse().join('/')]);
  });

  describe('when the write waits for the messages (13)', () => {
    it('keeps the person by id and writes; a colleague who came first wins', async () => {
      const { defer, commit, add, only } = await talk();
      await add();
      const list: DeferredCrm[] = [];
      const args = { responsavel: 'Rui Sá', campo_cep: 'novo' };
      expect(await defer(list, { tool: 'mover_negocio', args })).toMatchObject({ ok: true });
      expect(await only()).toMatchObject({ ownerUserId: null, customFields: {} });
      expect(list[0]?.deal?.ownerId).toBe(id.rui);
      const rename = (name: string) =>
        asOwner((tx) => tx.update(users).set({ name }).where(eq(users.id, id.rui)));
      await rename('Rui Lima');
      try {
        expect(await commit(list[0])).toMatchObject({ ok: true });
      } finally {
        await rename('Rui Sá');
      }
      const d = await only();
      expect(d).toMatchObject({ ownerUserId: id.rui, customFields: { cep: 'novo' } });
      // a person changed the field between the answer and the commit
      const again: DeferredCrm[] = [];
      const patch = { previsao: later(4), campo_cep: 'da IA' };
      await defer(again, { tool: 'mover_negocio', args: patch }); // gives what is there
      expect(await defer(again, { tool: 'mover_negocio', args: patch })).toMatchObject({
        ok: true,
      });
      await inX((tx) => updateDeal(tx, actor, d.id, { fields: { cep: 'da Ana' } } as never));
      expect(await commit(again[0])).toMatchObject({ ok: false });
      expect(await only()).toMatchObject({
        expectedCloseOn: null,
        customFields: { cep: 'da Ana' },
      });
    });

    it('data alone follow a deal a person took to another funnel (review 2)', async () => {
      const { defer, commit, add, only } = await talk();
      await add();
      const other = await inX((tx) =>
        createPipeline(tx, actor, { companyId: id.x, name: 'Pós-venda' }),
      );
      try {
        const list: DeferredCrm[] = [];
        await defer(list, { tool: 'mover_negocio', args: { campo_cep: 'novo' } });
        const there = (await inX((tx) => companyFunnels(tx, id.x))).find(
          (f) => f.name === 'Pós-venda',
        );
        const stageId = there?.stages[0]?.id as string;
        await inX(async (tx) => updateDeal(tx, actor, (await only()).id, { stageId }));
        expect(await commit(list[0])).toMatchObject({ ok: true });
        expect(await only()).toMatchObject({ stageId, customFields: { cep: 'novo' } });
      } finally {
        await asOwner((tx) => tx.delete(deals).where(eq(deals.pipelineId, other.pipelineId)));
        await inX((tx) => deletePipeline(tx, actor, other.pipelineId));
      }
    });

    it('two writes of one turn on one datum both land, in order', async () => {
      const { defer, commit, add, only } = await talk();
      await add();
      const list: DeferredCrm[] = [];
      for (const cep of ['um', 'dois']) {
        const r = await defer(list, { tool: 'mover_negocio', args: { campo_cep: cep } });
        expect(r).toMatchObject({ ok: true });
      }
      for (const d of list) expect(await commit(d)).toMatchObject({ ok: true });
      expect(await only()).toMatchObject({ customFields: { cep: 'dois' } });
    });

    it('a person and a field gone by then: the rest is written, and a note says what was not', async () => {
      const { c, ref, call, defer, only } = await talk([...ALL, 'fugaz']);
      const f = await inX((tx) =>
        createField(
          tx,
          actor,
          { companyId: id.x, key: 'fugaz', label: 'Fugaz', type: 'text' },
          'deal',
        ),
      );
      const list: DeferredCrm[] = [];
      const args = { titulo: 'Velas', responsavel: 'Rui Sá', campo_cep: '1', campo_fugaz: '2' };
      expect(await defer(list, { tool: 'criar_negocio', args })).toMatchObject({ ok: true });
      await inX((tx) => deleteField(tx, f.id, actor, 'deal'));
      const member = eq(companyMembers.userId, id.rui);
      await asOwner((tx) => tx.delete(companyMembers).where(member));
      try {
        const out = await applyAiTurn(
          app.db,
          ref,
          { aiAgentName: 'Vendas', stepId: 'ia' },
          { error: 'empty_answer' },
          { crm: list, mcp: [], call },
        );
        const d = await only();
        expect(d).toMatchObject({ ownerUserId: null, customFields: { cep: '1' } });
        expect(out?.deals).toEqual([{ dealId: d.id, contactId: c.contactId }]);
      } finally {
        await asOwner((tx) =>
          tx
            .insert(companyMembers)
            .values({ agencyId: id.agency, companyId: id.x, userId: id.rui, role: 'agent' }),
        );
      }
      expect(await notesOf(c.id)).toContain(
        'Ação do bot não aplicada: criar_negocio (responsável, fugaz)',
      );
    });
  });

  it('a field deleted at the same moment leaves no value behind (14)', async () => {
    const { c, tool, add } = await talk([...ALL, 'corrida']);
    await add();
    const field = await inX((tx) =>
      createField(
        tx,
        actor,
        { companyId: id.x, key: 'corrida', label: 'Corrida', type: 'text' },
        'deal',
      ),
    );
    const results = await Promise.all([
      tool('mover_negocio', { campo_corrida: 'a' }),
      inX((tx) => deleteField(tx, field.id, actor, 'deal')),
      tool('criar_negocio', { titulo: 'Outro', campo_corrida: 'b' }),
    ]);
    expect(results).toHaveLength(3);
    for (const d of await dealsOf(c.id)) expect(d.customFields).not.toHaveProperty('corrida');
  });
});

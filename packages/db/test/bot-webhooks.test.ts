import { createHmac, randomUUID } from 'node:crypto';
import type { Flow } from '@superbaileys/bot-engine';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AiActor } from '../src/ai.js';
import { botOnIdle, botOnInbound } from '../src/bot.js';
import { createAgent, deleteAgent, setNumberBot, updateAgent } from '../src/bot-agents.js';
import { applyHttpTurn } from '../src/bot-http.js';
import { botSayStep, plannedMessages } from '../src/bot-say.js';
import {
  createWebhook,
  deleteWebhook,
  failWebhookCall,
  findWebhook,
  type HookRef,
  listWebhooks,
  receiveWebhook,
  rotateWebhook,
  signatureOk,
  startWebhookCall,
  updateWebhook,
  WEBHOOK_BODY_MAX,
  WEBHOOK_CIPHER_INFO,
  WEBHOOK_NEW_PER_DAY,
  WEBHOOK_STARTS_PER_DAY,
  WEBHOOKS_PER_FLOW,
  type WebhookPatch,
  webhookSecret,
} from '../src/bot-webhooks.js';
import { createDb, type DbHandle } from '../src/client.js';
import {
  type Actor,
  conversationBot,
  type InboundMessage,
  ingestInbound,
  takeConversation,
} from '../src/inbox.js';
import {
  agencies,
  auditLog,
  botAgents,
  botRuns,
  botWebhookCalls,
  botWebhooks,
  companies,
  contacts,
  conversations,
  messages,
  users,
  waNumbers,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 51-http-integrations S3 against Postgres with RLS: the admin's side (21, 22, 31), the receiver's
// checks and repeats (24, 25), and the start with each reason for not starting (26-32, 37).

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cipher = createSecretCipher('x'.repeat(40), WEBHOOK_CIPHER_INFO);
const id = { agency: '', x: '', y: '', number: '', other: '', yNumber: '', user: '', flow: '' };
let actor: Actor & AiActor;

const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);
const inY = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.y] }, fn);
const system = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);

const asks: Flow = {
  version: 2,
  start: 'oi',
  steps: {
    oi: { type: 'message', text: 'Pedido {{pedido}} pago', next: 'nota' },
    nota: {
      type: 'question',
      text: 'Que nota você dá?',
      save: { to: 'var', name: 'nota' },
      next: 'fim',
    },
    fim: { type: 'end', text: 'Obrigado!' },
  },
};
const tells: Flow = {
  version: 2,
  start: 'fim',
  steps: { fim: { type: 'end', text: 'Seu pedido {{pedido}} saiu para entrega' } },
};

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 6 });
  await system(async (tx) => {
    const [a] = await tx.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    const agencyId = a?.id as string;
    const [x, y] = await tx
      .insert(companies)
      .values([
        { agencyId, name: 'X' },
        { agencyId, name: 'Y' },
      ])
      .returning();
    const [u] = await tx
      .insert(users)
      .values({ name: 'Ana', email: 'ana@x.test', passwordHash: 'x' })
      .returning();
    const [n, o, yn] = await tx
      .insert(waNumbers)
      .values([
        { agencyId, companyId: x?.id as string, label: 'Loja', phone: '5511900000001' },
        { agencyId, companyId: x?.id as string, label: 'Outro', phone: '5511900000002' },
        { agencyId, companyId: y?.id as string, label: 'De Y', phone: '5511900000003' },
      ])
      .returning();
    Object.assign(id, {
      agency: agencyId,
      x: x?.id,
      y: y?.id,
      user: u?.id,
      number: n?.id,
      other: o?.id,
      yNumber: yn?.id,
    });
  });
  actor = {
    id: id.user,
    name: 'Ana',
    agencyId: id.agency,
    isMaster: false,
    roleIn: (c: string) => (c === id.x ? 'admin' : null),
  };
});
afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

let seq = 0;
let phone = '';
beforeEach(async () => {
  phone = `55119${String(80_000_000 + ++seq)}`;
  await system(async (tx) => {
    await tx.delete(botWebhookCalls);
    await tx.delete(botWebhooks);
    await tx.delete(botAgents);
    await tx
      .update(waNumbers)
      .set({ desiredState: 'running', botAgentId: null, botLinkedAt: null });
  });
  id.flow = await newFlow(asks);
});

async function newFlow(flow: Flow, active = true) {
  const f = await inX((tx) =>
    createAgent(tx, actor, { companyId: id.x, name: `Fluxo ${randomUUID().slice(0, 8)}` }),
  );
  // the webhook that gives `pedido` is made after the flow
  await inX((tx) =>
    updateAgent(
      tx,
      actor,
      f.id,
      { flow, active, handoffKeywords: ['atendente'] },
      { checkVariables: false },
    ),
  );
  return f.id;
}
const hook = (over: Partial<WebhookPatch> = {}, agentId = id.flow) =>
  inX((tx) =>
    createWebhook(tx, actor, cipher, agentId, {
      name: 'Pedido pago',
      numberId: id.number,
      // the default of the version before: what is stored keeps working (105)
      phonePath: 'telefone',
      vars: [{ path: 'pedido.numero', name: 'pedido' }],
      allowNew: true,
      ...over,
    }),
  );
/** What a call carries in its address. */
const secrets = new Map<string, string>();
const tenant = () => ({ agencyId: id.agency, companyId: id.x });
const send = (
  webhookId: string,
  body: unknown = { telefone: phone, pedido: { numero: 77 } },
  headers: Record<string, string> = {},
  now?: Date,
) =>
  receiveWebhook(
    app.db,
    cipher,
    tenant(),
    webhookId,
    {
      secret: secrets.get(webhookId) ?? '',
      body: Buffer.isBuffer(body)
        ? body
        : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
      header: (n) => headers[n.toLowerCase()],
    },
    now,
  );
const accepted = async (...args: Parameters<typeof send>) => {
  const r = await send(...args);
  if (!r.ok) throw new Error(r.code);
  return { ...tenant(), callId: r.id } as HookRef;
};
const callOf = async (ref: HookRef) =>
  (
    await system((tx) =>
      tx.select().from(botWebhookCalls).where(eq(botWebhookCalls.id, ref.callId)),
    )
  )[0];
const start = (ref: HookRef, options?: Parameters<typeof startWebhookCall>[2]) =>
  startWebhookCall(app.db, ref, options);
const jid = () => `${phone}@s.whatsapp.net`;
/** A person the CRM knows, who wrote before unless `wrote` is false. */
async function person(over: Partial<typeof contacts.$inferInsert> = {}, wrote = true) {
  const contact = await system(async (tx) => {
    const [c] = await tx
      .insert(contacts)
      .values({ ...tenant(), name: 'Bia', phone, jid: jid(), ...over })
      .returning();
    return c as typeof contacts.$inferSelect;
  });
  if (!wrote) return contact;
  await customer('oi');
  await system((tx) =>
    tx
      .update(conversations)
      .set({ status: 'resolved', ownerType: 'none' })
      .where(eq(conversations.contactId, contact.id)),
  );
  return contact;
}
async function customer(text: string, over: Partial<InboundMessage> = {}) {
  const e: InboundMessage = {
    ...tenant(),
    numberId: id.number,
    waMessageId: `WA-${randomUUID()}`,
    chatJid: jid(),
    fromMe: false,
    pushName: 'Bia',
    timestamp: Math.floor(Date.now() / 1000),
    kind: 'text',
    text,
    ...over,
  };
  await ingestInbound(app.db, e);
  return botOnInbound(app.db, e);
}
const conv = async () => {
  const rows = await system((tx) =>
    tx
      .select({ c: conversations })
      .from(conversations)
      .innerJoin(contacts, eq(contacts.id, conversations.contactId))
      .where(eq(contacts.phone, phone)),
  );
  return rows[0]?.c as typeof conversations.$inferSelect;
};
const runs = async () => {
  const c = await conv();
  return system((tx) =>
    tx
      .select()
      .from(botRuns)
      .where(eq(botRuns.conversationId, c.id))
      .orderBy(asc(botRuns.startedAt)),
  );
};
const events = async () => {
  const c = await conv();
  const rows = await system((tx) =>
    tx
      .select()
      .from(messages)
      .where(and(eq(messages.conversationId, c.id), eq(messages.kind, 'event')))
      .orderBy(asc(messages.createdAt)),
  );
  return rows.map((m) => m.payload as Record<string, unknown>);
};
const skipped = async (ref: HookRef, reason: string, options?: Parameters<typeof start>[1]) => {
  expect(await start(ref, options)).toEqual({ kind: 'skipped', reason });
  expect(await callOf(ref)).toMatchObject({ status: 'skipped', reason, input: null });
};
const started = async (ref: HookRef) => {
  const r = await start(ref);
  if (r.kind !== 'started') throw new Error(JSON.stringify(r));
  return r.outcome;
};

describe("the admin's side (21, 22, 31)", () => {
  it('creates, lists, changes, rotates and deletes; the secrets are never listed', async () => {
    const w = await hook({ signing: { header: 'X-Assinatura', secret: 'chave-do-remetente' } });
    expect(w).toMatchObject({
      name: 'Pedido pago',
      active: true,
      number: { id: id.number, label: 'Loja' },
      phonePath: 'telefone',
      namePath: null,
      allowNew: true,
      signHeader: 'X-Assinatura',
      calls: [],
    });
    expect(w.secret).toMatch(/^[\w-]{43}$/);
    const listed = JSON.stringify(await inX((tx) => listWebhooks(tx, actor, id.flow)));
    expect(listed).not.toContain(w.secret);
    expect(listed).not.toMatch(/chave-do-remetente|secret/i);
    // the secrets are stored sealed
    const [row] = await system((tx) =>
      tx.select().from(botWebhooks).where(eq(botWebhooks.id, w.id)),
    );
    expect(Buffer.from(row?.secretHash as Buffer).toString('utf8')).not.toContain(w.secret);
    expect(Buffer.from(row?.secret as Buffer).toString('latin1')).not.toContain(w.secret);
    expect(Buffer.from(row?.signSecret as Buffer).toString('utf8')).not.toContain('chave');

    // a new header alone keeps the stored signature secret
    const e = await inX((tx) =>
      updateWebhook(tx, actor, cipher, w.id, {
        name: 'Pedido enviado',
        numberId: id.other,
        namePath: 'cliente.nome',
        signing: { header: 'X-Hub-Signature-256' },
      }),
    );
    expect(e).toMatchObject({ name: 'Pedido enviado', number: { id: id.other } });
    expect(e).not.toHaveProperty('secret');
    const body = Buffer.from(JSON.stringify({ telefone: phone }));
    const mac = createHmac('sha256', 'chave-do-remetente').update(body).digest('hex');
    expect(await send(w.id, body, { 'x-hub-signature-256': `sha256=${mac}` })).toMatchObject({
      ok: true,
    });
    // removing the signature opens it to unsigned requests
    await inX((tx) => updateWebhook(tx, actor, cipher, w.id, { signing: null }));
    expect(await send(w.id, { telefone: phone, n: 2 })).toMatchObject({ ok: true });

    expect(await findWebhook(app.db, w.id, w.secret)).toEqual(tenant());
    const r = await inX((tx) => rotateWebhook(tx, actor, cipher, w.id));
    expect(await findWebhook(app.db, w.id, w.secret)).toBeNull();
    expect(await findWebhook(app.db, w.id, r.secret)).toEqual(tenant());
    // reading the address leaves no row in the audit below
    await inX((tx) => webhookSecret(tx, actor, cipher, w.id));

    await inX((tx) => deleteWebhook(tx, actor, w.id));
    expect(await findWebhook(app.db, w.id, r.secret)).toBeNull();
    const log = await system((tx) =>
      tx
        .select()
        .from(auditLog)
        .where(eq(auditLog.targetId, w.id))
        .orderBy(asc(auditLog.createdAt)),
    );
    expect(log.map((l) => l.action)).toEqual([
      'bot_webhook.create',
      'bot_webhook.update',
      'bot_webhook.update',
      'bot_webhook.rotate',
      'bot_webhook.delete',
    ]);
    expect(JSON.stringify(log)).not.toMatch(new RegExp(`${w.secret}|${r.secret}|chave-do`));
  });

  it('tells the address again, and keeps the one of an old webhook when a call brings it (105)', async () => {
    const w = await hook();
    const told = (c = cipher) => inX((tx) => webhookSecret(tx, actor, c, w.id));
    const set = (v: { secret: Buffer | null }) =>
      system((tx) => tx.update(botWebhooks).set(v).where(eq(botWebhooks.id, w.id)));
    expect(await told()).toEqual({ secret: w.secret });
    // under another APP_SECRET it can't be read
    expect(await told(createSecretCipher('y'.repeat(32), WEBHOOK_CIPHER_INFO))).toEqual({
      secret: null,
    });

    // made before: nothing to tell until a call, even a refused one, brings it
    await set({ secret: null });
    expect(await told()).toEqual({ secret: null });
    // an address changed meanwhile is not brought back
    secrets.set(w.id, 'x'.repeat(43));
    expect(await send(w.id, { telefone: phone })).toMatchObject({ ok: true });
    expect(await told()).toEqual({ secret: null });
    secrets.set(w.id, w.secret);
    expect(await send(w.id, 'no json')).toMatchObject({ ok: false });
    expect(await told()).toEqual({ secret: w.secret });

    // the version before changed only the hash: the kept copy no longer works
    const [old] = await system((tx) =>
      tx.select().from(botWebhooks).where(eq(botWebhooks.id, w.id)),
    );
    const r = await inX((tx) => rotateWebhook(tx, actor, cipher, w.id));
    expect(await told()).toEqual({ secret: r.secret });
    await set({ secret: old?.secret as Buffer });
    expect(await told()).toEqual({ secret: null });
    secrets.set(w.id, r.secret);
    expect(await send(w.id, { telefone: phone, n: 2 })).toMatchObject({ ok: true });
    expect(await told()).toEqual({ secret: r.secret });
  });

  it('refuses wrong fields, a repeated name, an eleventh webhook and another company', async () => {
    const field = (over: Partial<WebhookPatch>, f: string) =>
      expect(hook({ name: randomUUID(), ...over })).rejects.toMatchObject({
        status: 400,
        code: 'invalid_webhook',
        detail: { field: f },
      });
    await field({ name: ' ' }, 'name');
    await field({ name: 'a'.repeat(61) }, 'name');
    await field({ phonePath: 'a..b' }, 'phonePath');
    await field({ namePath: '.' }, 'namePath');
    await field({ vars: [{ path: 'a', name: 'Não Pode' }] }, 'vars');
    await field({ numberId: id.yNumber }, 'numberId');
    for (const header of ['cookie', 'Host', 'X-Sb-Csrf', 'X-Forwarded-For', 'connection', 'a b']) {
      await field({ signing: { header, secret: 'segredo' } }, 'signHeader');
    }
    await field({ signing: { header: 'X-S' } }, 'signSecret');
    await field({ signing: { header: 'X-S', secret: 'abc' } }, 'signSecret');

    const w = await hook();
    await expect(hook({ name: 'PEDIDO PAGO' })).rejects.toMatchObject({ code: 'name_taken' });
    // the same name in another flow is fine
    await hook({}, await newFlow(asks));
    for (let i = 1; i < WEBHOOKS_PER_FLOW; i++) await hook({ name: `W ${i}` });
    await expect(hook({ name: 'mais um' })).rejects.toMatchObject({ code: 'too_many_webhooks' });

    const yActor = { ...actor, roleIn: (c: string) => (c === id.y ? ('admin' as const) : null) };
    await expect(inY((tx) => listWebhooks(tx, yActor, id.flow))).rejects.toMatchObject({
      status: 404,
    });
    await expect(inY((tx) => rotateWebhook(tx, yActor, cipher, w.id))).rejects.toMatchObject({
      status: 404,
    });
    const agentActor = { ...actor, roleIn: () => 'agent' as const };
    await expect(inX((tx) => rotateWebhook(tx, agentActor, cipher, w.id))).rejects.toMatchObject({
      status: 403,
    });
  });

  it('a flow deleted by hand takes its webhooks, by name in the audit (37)', async () => {
    const w = await hook();
    await inX((tx) => deleteAgent(tx, actor, id.flow));
    expect(await system((tx) => tx.select().from(botWebhooks))).toHaveLength(0);
    expect(await findWebhook(app.db, w.id, w.secret)).toBeNull();
    const [log] = await system((tx) =>
      tx
        .select()
        .from(auditLog)
        .where(eq(auditLog.targetId, id.flow))
        .orderBy(asc(auditLog.createdAt))
        .then((r) => r.slice(-1)),
    );
    expect(JSON.stringify(log?.detail)).toContain('Pedido pago');
  });
});

describe('the receiver (24, 25)', () => {
  it('finds nobody for a wrong id or secret, or a company or agency that is off', async () => {
    const w = await hook();
    expect(await findWebhook(app.db, w.id, 'errado')).toBeNull();
    expect(await findWebhook(app.db, randomUUID(), w.secret)).toBeNull();
    expect(await findWebhook(app.db, "x' or 1=1", w.secret)).toBeNull();
    for (const table of [companies, agencies]) {
      const target = table === companies ? id.x : id.agency;
      const off = sql`${table === companies ? 'archived' : 'blocked'}`;
      await system((tx) => tx.update(table).set({ status: off }).where(eq(table.id, target)));
      expect(await findWebhook(app.db, w.id, w.secret)).toBeNull();
      await system((tx) => tx.update(table).set({ status: 'active' }).where(eq(table.id, target)));
    }
    expect(await findWebhook(app.db, w.id, w.secret)).toEqual(tenant());
  });

  it('reads a signature in hex or base64, with or without the prefix', () => {
    // vector of RFC 4231, test case 2
    const body = Buffer.from('what do ya want for nothing?');
    const hex = '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843';
    const b64 = Buffer.from(hex, 'hex').toString('base64');
    for (const h of [hex, hex.toUpperCase(), `sha256=${hex}`, b64, `sha256=${b64}`, ` ${hex} `]) {
      expect(signatureOk('Jefe', body, h)).toBe(true);
    }
    for (const h of [undefined, '', 'sha256=', hex.slice(2), `${hex}00`, `0${hex.slice(1)}`]) {
      expect(signatureOk('Jefe', body, h)).toBe(false);
    }
    expect(signatureOk('Jefe', Buffer.from('outro'), hex)).toBe(false);
  });

  it('refuses in order, lists each refusal and keeps the newest 20', async () => {
    const w = await hook({ signing: { header: 'X-S', secret: 'chave' } });
    const code = async (...a: Parameters<typeof send>) => {
      const r = await send(...a);
      return r.ok ? 'ok' : r.code;
    };
    expect(await code(w.id, Buffer.alloc(WEBHOOK_BODY_MAX + 1))).toBe('too_large');
    expect(await code(w.id)).toBe('invalid_signature');
    await inX((tx) => updateWebhook(tx, actor, cipher, w.id, { signing: null }));
    expect(await code(w.id, 'telefone=1')).toBe('invalid_json');
    expect(await code(w.id, '')).toBe('invalid_json');
    expect(await code(w.id, { fone: phone })).toBe('invalid_phone');
    expect(await code(w.id, { telefone: 'sem-numero' })).toBe('invalid_phone');
    const list = async () => (await inX((tx) => listWebhooks(tx, actor, id.flow)))[0]?.calls ?? [];
    expect((await list()).map((c) => [c.status, c.reason])).toEqual([
      ['refused', 'invalid_phone'],
      ['refused', 'invalid_phone'],
      ['refused', 'invalid_json'],
      ['refused', 'invalid_json'],
      ['refused', 'invalid_signature'],
      ['refused', 'too_large'],
    ]);
    for (let i = 0; i < 20; i++) await send(w.id, 'x');
    const rows = await system((tx) => tx.select().from(botWebhookCalls));
    expect(rows).toHaveLength(20);
    expect(JSON.stringify(rows)).not.toContain('sem-numero');
  });

  it('a repeat gives the first id and starts nothing; two at once store one', async () => {
    const w = await hook();
    const both = await Promise.all([send(w.id), send(w.id), send(w.id)]);
    const ids = new Set(both.map((r) => (r.ok ? r.id : '')));
    expect(ids.size).toBe(1);
    const pending = await system((tx) =>
      tx.select().from(botWebhookCalls).where(eq(botWebhookCalls.status, 'pending')),
    );
    expect(pending).toHaveLength(1);
    // still pending: queued again, in case the first request died before it
    expect(await send(w.id)).toMatchObject({ ok: true, queue: true });
    await person();
    const ref = { ...tenant(), callId: [...ids][0] as string };
    await started(ref);
    expect(await send(w.id)).toEqual({ ok: true, id: ref.callId, queue: false });

    // without a key the same body counts for 10 minutes, with one for a day
    const later = (min: number) => new Date(Date.now() + min * 60_000);
    const fresh = await send(w.id, undefined, {}, later(11));
    expect(fresh.ok && fresh.id).not.toBe(ref.callId);
    const key = { 'idempotency-key': 'evt_1' };
    const first = await send(w.id, { telefone: phone, a: 1 }, key);
    const again = await send(w.id, { telefone: phone, a: 2 }, key, later(23 * 60));
    expect(again.ok && again.id).toBe(first.ok && first.id);
    const nextDay = await send(w.id, { telefone: phone, a: 2 }, key, later(25 * 60));
    expect(nextDay.ok && nextDay.id).not.toBe(first.ok && first.id);
    // the key belongs to one webhook
    const w2 = await hook({ name: 'Outro' });
    const other = await send(w2.id, { telefone: phone, a: 1 }, key);
    expect(other.ok && other.id).not.toBe(first.ok && first.id);
  });

  it('another company sees nothing of a call', async () => {
    const w = await hook();
    const ref = await accepted(w.id);
    expect(await startWebhookCall(app.db, { ...ref, companyId: id.y })).toEqual({ kind: 'none' });
    expect(await inY((tx) => tx.select().from(botWebhookCalls))).toHaveLength(0);
    expect(await inY((tx) => tx.select().from(botWebhooks))).toHaveLength(0);
    expect(await callOf(ref)).toMatchObject({ status: 'pending' });
  });
});

describe('the start (26, 29, 30, 32)', () => {
  it('starts the flow with the variables, and the request is erased', async () => {
    await person();
    const w = await hook();
    const ref = await accepted(w.id);
    expect((await callOf(ref))?.input).toMatchObject({ phone, vars: { pedido: '77' } });
    const out = await started(ref);
    expect(out.sends.map((s) => s.text)).toEqual(['Pedido 77 pago\n\nQue nota você dá?']);
    expect(await conv()).toMatchObject({ status: 'open', ownerType: 'bot', waNumberId: id.number });
    expect((await events()).at(-1)).toMatchObject({
      event: 'bot_webhook',
      webhook: 'Pedido pago',
    });
    expect(await callOf(ref)).toMatchObject({ status: 'started', input: null, reason: null });
    // the same job again changes nothing
    expect(await start(ref)).toEqual({ kind: 'none' });
    expect(await runs()).toHaveLength(1);
    const listed = await inX((tx) => listWebhooks(tx, actor, id.flow));
    expect(listed[0]?.calls[0]).toMatchObject({ status: 'started' });
    expect(JSON.stringify(listed)).not.toContain(phone);
  });

  it('finds the contact by the form without the ninth digit', async () => {
    const old = phone.replace(/^(55\d\d)9/, '$1');
    await system((tx) =>
      tx.insert(contacts).values({
        ...tenant(),
        name: 'Rui',
        phone,
        jid: `${old}@s.whatsapp.net`,
      }),
    );
    const w = await hook();
    const out = await started(await accepted(w.id));
    expect(out.sends[0]?.to).toBe(`${old}@s.whatsapp.net`);
  });

  it('the webhook flow serves the run, whatever the number has; an answer goes on', async () => {
    await person();
    const w = await hook();
    const own = await newFlow(tells);
    await inX((tx) => setNumberBot(tx, actor, id.number, own));
    await started(await accepted(w.id));
    // unlinking the number's own flow leaves it alone
    await inX((tx) => setNumberBot(tx, actor, id.number, null));
    expect((await runs()).at(-1)).toMatchObject({ endedAt: null, trigger: 'webhook' });
    await customer('9');
    const [run] = (await runs()).slice(-1);
    expect(run).toMatchObject({ endReason: 'end', agentId: id.flow });
    expect(run?.state).toMatchObject({ vars: { nota: '9' } });
    expect(await conv()).toMatchObject({ status: 'resolved' });
  });

  it('an answer nobody replied to waits for a person (32)', async () => {
    await person();
    const w = await hook(
      {},
      await newFlow({
        version: 2,
        start: 'nota',
        steps: { nota: { type: 'question', text: 'Que nota?', save: { to: 'var', name: 'nota' } } },
      }),
    );
    await started(await accepted(w.id));
    await customer('9, mas chegou quebrado');
    expect((await runs()).at(-1)).toMatchObject({ endReason: 'end' });
    expect(await conv()).toMatchObject({ status: 'waiting' });
  });

  it('an automatic reply neither blocks the start nor answers the customer (67, criterion 4)', async () => {
    await person();
    const w = await hook(
      {},
      await newFlow({
        version: 2,
        start: 'nota',
        steps: { nota: { type: 'question', text: 'Que nota?', save: { to: 'var', name: 'nota' } } },
      }),
    );
    const auto = { fromMe: true, automatic: true };
    await customer('Obrigado pelo contato!', auto);
    await started(await accepted(w.id));
    const said: InboundMessage = {
      ...tenant(),
      numberId: id.number,
      waMessageId: `WA-${randomUUID()}`,
      chatJid: jid(),
      fromMe: false,
      timestamp: Math.floor(Date.now() / 1000),
      kind: 'text',
      text: '9, mas chegou quebrado',
    };
    await ingestInbound(app.db, said);
    await customer('Obrigado pelo contato!', {
      ...auto,
      timestamp: Math.floor(Date.now() / 1000) + 5,
    });
    await botOnInbound(app.db, said);
    expect((await runs()).at(-1)).toMatchObject({ endReason: 'end' });
    expect(await conv()).toMatchObject({ status: 'waiting' });
  });

  it('a message sent while the flow waits for another system is not lost (32)', async () => {
    await person();
    const w = await hook(
      {},
      await newFlow({
        version: 2,
        start: 'busca',
        steps: {
          busca: { type: 'http', method: 'GET', url: 'https://api.loja.com/p', next: 'fim' },
          fim: { type: 'end', text: 'Saiu para entrega' },
        },
      }),
    );
    const out = await started(await accepted(w.id));
    const call = out.schedule.http;
    if (!call) throw new Error('no call');
    await customer('mudei de endereço');
    const done = await applyHttpTurn(app.db, { ...tenant(), ...call }, 'busca', {
      ok: true,
      status: 200,
      text: '{}',
    });
    expect(done.sends.map((x) => x.text)).toEqual(['Saiu para entrega']);
    expect(await conv()).toMatchObject({ status: 'waiting' });
  });

  it('an answered message after a missed one settles it (32)', async () => {
    await person();
    const w = await hook(
      {},
      await newFlow({
        version: 2,
        start: 'busca',
        steps: {
          busca: { type: 'http', method: 'GET', url: 'https://api.loja.com/p', next: 'ok' },
          ok: { type: 'question', text: 'Confirma?', save: { to: 'var', name: 'ok' }, next: 'fim' },
          fim: { type: 'end', text: 'Obrigado' },
        },
      }),
    );
    const call = (await started(await accepted(w.id))).schedule.http;
    if (!call) throw new Error('no call');
    await customer('oi?');
    const answer = { ok: true, status: 200, text: '{}' };
    await applyHttpTurn(app.db, { ...tenant(), ...call }, 'busca', answer);
    await customer('sim');
    expect((await runs()).at(-1)).toMatchObject({ endReason: 'end' });
    expect(await conv()).toMatchObject({ status: 'resolved' });
  });

  it('planned replies leave on a number with another flow, and the chat shows the bot (30)', async () => {
    await person();
    const w = await hook();
    await inX((tx) =>
      updateAgent(tx, actor, id.flow, { simulate: { on: true, minSeconds: 1, maxSeconds: 1 } }),
    );
    await started(await accepted(w.id));
    const c = await conv();
    expect(await inX((tx) => conversationBot(tx, c.id))).toMatchObject({ available: true });
    await inX(async (tx) => setNumberBot(tx, actor, id.number, await newFlow(tells)));
    const planned = await system((tx) => plannedMessages(tx, c.id));
    expect(planned.length).toBeGreaterThan(0);
    const step = await botSayStep(
      app.db,
      {
        ...tenant(),
        conversationId: c.id,
        messageId: planned[0]?.message.id as string,
        step: 'send',
      },
      new Date(Date.now() + 30_000),
    );
    expect(step).toMatchObject({ kind: 'send', send: { numberId: id.number, to: jid() } });
  });

  it('switching the webhook flow off ends its run', async () => {
    await person();
    const w = await hook();
    await started(await accepted(w.id));
    await inX((tx) => updateAgent(tx, actor, id.flow, { active: false }));
    expect((await runs()).at(-1)?.endedAt).not.toBeNull();
    expect(await conv()).toMatchObject({ status: 'waiting' });
  });

  it('a notification leaves the conversation resolved, and "obrigado" gets no menu', async () => {
    await person();
    const own = await newFlow(asks);
    await inX((tx) => setNumberBot(tx, actor, id.number, own));
    await system((tx) =>
      tx.update(waNumbers).set({ botLinkedAt: new Date(Date.now() - 3600_000) }),
    );
    const w = await hook({}, await newFlow(tells));
    const out = await started(await accepted(w.id));
    expect(out.sends.map((s) => s.text)).toEqual(['Seu pedido 77 saiu para entrega']);
    expect(await conv()).toMatchObject({ status: 'resolved' });
    const before = (await runs()).length;
    const reply = await customer('obrigado');
    expect(reply.sends).toEqual([]);
    expect(await runs()).toHaveLength(before);
  });

  it('inactivity resolves it too; a handoff waits for a person and shows the request', async () => {
    await person();
    const w = await hook();
    await started(await accepted(w.id));
    const [run] = (await runs()).slice(-1);
    const c = await conv();
    await botOnIdle(app.db, {
      ...tenant(),
      conversationId: c.id,
      runId: run?.id as string,
      turn: run?.turn as number,
    });
    expect((await runs()).at(-1)).toMatchObject({ endReason: 'idle' });
    expect(await conv()).toMatchObject({ status: 'resolved' });

    await started(await accepted(w.id, { telefone: phone, pedido: { numero: 88 } }));
    await customer('quero um atendente');
    expect(await conv()).toMatchObject({ status: 'waiting' });
    const notes = await system((tx) =>
      tx
        .select()
        .from(messages)
        .where(and(eq(messages.conversationId, c.id), eq(messages.kind, 'note'))),
    );
    expect(notes.at(-1)?.text).toContain('88');
  });

  it('starts at most 10 times a day in one conversation', async () => {
    await person();
    const w = await hook({}, await newFlow(tells));
    for (let i = 0; i < WEBHOOK_STARTS_PER_DAY; i++) {
      await started(await accepted(w.id, { telefone: phone, i }));
    }
    await skipped(await accepted(w.id, { telefone: phone, i: 'x' }), 'too_many');
  });
});

describe('new people (28)', () => {
  it('needs the switch, also for a contact who never wrote', async () => {
    const w = await hook({ allowNew: false });
    await skipped(await accepted(w.id), 'new_not_allowed');
    await person({}, false);
    await skipped(await accepted(w.id, { telefone: phone, b: 1 }), 'new_not_allowed');
  });

  it('asks the gateway who the phone is, then creates the person', async () => {
    const w = await hook({ namePath: 'nome' });
    const ref = await accepted(w.id, { telefone: phone, nome: 'Rita Lima', pedido: { numero: 5 } });
    expect(await start(ref)).toEqual({ kind: 'lookup', numberId: id.number, phone });
    expect(await callOf(ref)).toMatchObject({ status: 'pending' });
    const lid = `${randomUUID().replace(/\D/g, '').padEnd(14, '7').slice(0, 14)}@lid`;
    const out = await started({ ...ref, found: { jid: jid(), lid } });
    expect(out.sends[0]).toMatchObject({ text: 'Pedido 5 pago\n\nQue nota você dá?' });
    const [c] = await system((tx) => tx.select().from(contacts).where(eq(contacts.jid, jid())));
    expect(c).toMatchObject({ lid, phone });
    expect(c?.name).toBe('Rita Lima');
  });

  it('an id that belongs to a known contact is that person, name kept (32)', async () => {
    const lid = `9${String(seq).padStart(13, '0')}@lid`;
    await system((tx) =>
      tx.insert(contacts).values({ ...tenant(), name: 'Nome do CRM', jid: null, lid, phone: null }),
    );
    const w = await hook({ namePath: 'nome' });
    const ref = await accepted(w.id, { telefone: phone, nome: 'Outro Nome' });
    await started({ ...ref, found: { jid: jid(), lid } });
    const rows = await system((tx) => tx.select().from(contacts).where(eq(contacts.lid, lid)));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Nome do CRM' });
  });

  it('a contact with only a phone gets the message on what the lookup told (28)', async () => {
    await person({ jid: null, name: null }, false);
    const w = await hook(
      { namePath: 'nome' },
      await newFlow({
        version: 2,
        start: 'fim',
        steps: { fim: { type: 'end', text: 'Oi {{nome}}' } },
      }),
    );
    const ref = await accepted(w.id, { telefone: phone, nome: 'Rita' });
    expect((await start(ref)).kind).toBe('lookup');
    const old = jid().replace(/^(55\d\d)9/, '$1');
    const out = await started({ ...ref, found: { jid: old, lid: null } });
    expect(out.sends[0]).toMatchObject({ to: old, text: 'Oi Rita' });
    const rows = await system((tx) => tx.select().from(contacts).where(eq(contacts.phone, phone)));
    expect(rows).toMatchObject([{ jid: old, name: 'Rita' }]);
  });

  it('cuts a long name without breaking an emoji', async () => {
    const w = await hook({ namePath: 'nome' });
    const ref = await accepted(w.id, { telefone: phone, nome: `${'a'.repeat(119)}😀😀` });
    expect((await callOf(ref))?.input?.name).toBe(`${'a'.repeat(119)}\uFFFD`);
  });

  it('tells no account from no answer, and closes a late lookup', async () => {
    const w = await hook();
    const next = (n: number) => accepted(w.id, { telefone: phone, n });
    await skipped({ ...(await next(1)), found: { jid: null, lid: null } }, 'not_on_whatsapp');
    await skipped({ ...(await next(2)), found: { failed: true } }, 'lookup_failed');
    const late = await next(3);
    await skipped({ ...late, late: true }, 'expired');
    // and a late close after a start says nothing
    await person();
    const ok = await next(4);
    await started(ok);
    expect(await start({ ...ok, late: true })).toEqual({ kind: 'none' });
    expect(await callOf(ok)).toMatchObject({ status: 'started' });
  });

  it('at most 20 a day per number, counted before the lookup, once per call', async () => {
    const w = await hook();
    const refs: HookRef[] = [];
    for (let i = 0; i <= WEBHOOK_NEW_PER_DAY; i++) {
      refs.push(await accepted(w.id, { telefone: `55119${41_000_000 + i}` }));
    }
    const all = await Promise.all(refs.map((r) => start(r)));
    expect(all.filter((r) => r.kind === 'lookup')).toHaveLength(WEBHOOK_NEW_PER_DAY);
    expect(all.filter((r) => r.kind === 'skipped')).toEqual([
      { kind: 'skipped', reason: 'new_limit' },
    ]);
    // the answer of a counted call needs no second place
    const counted = refs[all.findIndex((r) => r.kind === 'lookup')] as HookRef;
    const n = refs.indexOf(counted);
    const r = await start({
      ...counted,
      found: { jid: `55119${41_000_000 + n}@s.whatsapp.net`, lid: null },
    });
    expect(r.kind).toBe('started');
    // someone who wrote before is not counted
    await person();
    await started(await accepted(w.id));
  });
});

describe('what starts nothing (27)', () => {
  it('webhook, flow or number that is off, gone or invalid', async () => {
    await person();
    let n = 0;
    const w = await hook();
    const next = () => accepted(w.id, { telefone: phone, n: ++n });
    await inX((tx) => updateWebhook(tx, actor, cipher, w.id, { active: false }));
    await skipped(await next(), 'webhook_off');
    await inX((tx) => updateWebhook(tx, actor, cipher, w.id, { active: true }));
    await inX((tx) => updateAgent(tx, actor, id.flow, { active: false }));
    await skipped(await next(), 'flow_off');
    await inX((tx) => updateAgent(tx, actor, id.flow, { active: true }));
    await system((tx) =>
      tx
        .update(botAgents)
        .set({ flow: { version: 2 } })
        .where(eq(botAgents.id, id.flow)),
    );
    await skipped(await next(), 'flow_invalid');
    await system((tx) => tx.update(botAgents).set({ flow: asks }).where(eq(botAgents.id, id.flow)));
    await system((tx) =>
      tx.update(waNumbers).set({ desiredState: 'stopped' }).where(eq(waNumbers.id, id.number)),
    );
    await skipped(await next(), 'number_off');
    await system((tx) =>
      tx.update(waNumbers).set({ desiredState: 'running' }).where(eq(waNumbers.id, id.number)),
    );
    // moved to another number after the call came
    const moved = await next();
    await inX((tx) => updateWebhook(tx, actor, cipher, w.id, { numberId: id.other }));
    await skipped(moved, 'number_off');
    await inX((tx) => updateWebhook(tx, actor, cipher, w.id, { numberId: id.number }));
    await skipped(await accepted(w.id, { telefone: '5511900000001' }), 'own_number');
    const old = await next();
    await skipped(old, 'expired', { now: new Date(Date.now() + 11 * 60_000) });
    const gone = await next();
    await inX((tx) => deleteWebhook(tx, actor, w.id));
    expect(await start(gone)).toMatchObject({ kind: expect.stringMatching(/none|skipped/) });
    expect(await runs()).toHaveLength(0);
  });

  it('a contact or conversation the bot must leave alone', async () => {
    const contact = await person();
    const w = await hook();
    let n = 0;
    const next = () => accepted(w.id, { telefone: phone, n: ++n });
    const c = await conv();
    const setConv = (set: Partial<typeof conversations.$inferInsert>) =>
      system((tx) => tx.update(conversations).set(set).where(eq(conversations.id, c.id)));
    const setContact = (botDisabled: boolean) =>
      system((tx) => tx.update(contacts).set({ botDisabled }).where(eq(contacts.id, contact.id)));
    await setContact(true);
    await skipped(await next(), 'contact_off');
    await setContact(false);
    await setConv({ botOff: true });
    await skipped(await next(), 'bot_off');
    await setConv({ botOff: false, status: 'waiting' });
    await skipped(await next(), 'busy');
    await setConv({ status: 'resolved' });
    for (const authorType of ['phone', 'user'] as const) {
      const [m] = await system((tx) =>
        tx
          .insert(messages)
          .values({
            ...tenant(),
            conversationId: c.id,
            direction: 'out',
            waNumberId: id.number,
            kind: 'text',
            text: 'oi',
            authorType,
          })
          .returning(),
      );
      await skipped(await next(), 'human_recent');
      await system((tx) =>
        tx
          .update(messages)
          .set({ createdAt: new Date(Date.now() - 3 * 3600_000) })
          .where(eq(messages.id, m?.id as string)),
      );
    }
    await started(await next());
    // two calls for one person: the second finds it busy
    await skipped(await next(), 'busy');
  });

  it('a failed job closes its call; a lost one is shown as late', async () => {
    const w = await hook();
    const ref = await accepted(w.id);
    await failWebhookCall(app.db, ref);
    expect(await callOf(ref)).toMatchObject({ status: 'skipped', reason: 'failed', input: null });
    const lost = await accepted(w.id, { telefone: phone, z: 1 });
    await system((tx) =>
      tx
        .update(botWebhookCalls)
        .set({ createdAt: new Date(Date.now() - 25 * 60_000) })
        .where(eq(botWebhookCalls.id, lost.callId)),
    );
    const calls = (await inX((tx) => listWebhooks(tx, actor, id.flow)))[0]?.calls;
    expect(calls?.find((x) => x.id === lost.callId)).toMatchObject({
      status: 'skipped',
      reason: 'expired',
    });
    // the next request erases what it held
    await accepted(w.id, { telefone: phone, z: 2 });
    expect(await callOf(lost)).toMatchObject({ status: 'skipped', input: null });
  });
});

describe('a retried job (16)', () => {
  it('queues again the texts its first attempt owed, unless a person has the chat', async () => {
    await person();
    const w = await hook();
    const ref = await accepted(w.id);
    const first = await started(ref);
    const again = await start(ref, { retried: true });
    if (again.kind !== 'started') throw new Error(again.kind);
    expect(again.outcome.sends.map((s) => s.clientMessageId)).toEqual(
      first.sends.map((s) => s.clientMessageId),
    );
    const c = await conv();
    await inX((tx) => takeConversation(tx, c.id, actor));
    expect(await start(ref, { retried: true })).toMatchObject({ outcome: { sends: [] } });
  });
});

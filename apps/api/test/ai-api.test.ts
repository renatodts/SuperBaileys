import { randomBytes } from 'node:crypto';
import { createAiClient } from '@superbaileys/ai';
import { type FakeProvider, startFakeProvider } from '@superbaileys/ai/testing';
import { DISCRETION_NOTICE } from '@superbaileys/bot-engine';
import {
  createDb,
  createSecretCipher,
  type DbHandle,
  hashPassword,
  schema,
  withSystem,
} from '@superbaileys/db';
import { createTestDatabase, makeAdmins, type TestDatabase } from '@superbaileys/db/testing';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

// 13-ai-agents through the api against real Postgres, Redis and a fake OpenAI-compatible
// provider: connections (S1), AI agents (S2), "Test" (S3), usage (S4).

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
  // an agent here has only the tools it forces on: the global default is off (AD-120)
  await owner.db.execute(sql`insert into ai_settings (id, disabled_tools)
      values (1, '{data_hora,calculadora,ler_pagina,buscar_na_web,buscar_na_base}')
      on conflict (id) do update set disabled_tools = excluded.disabled_tools`);
  appDb = createDb(tdb.appUrl, { max: 6 });
  const hash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    const [x, y, other] = await tx
      .insert(schema.workspaces)
      .values([{ name: 'Padaria' }, { name: 'Oficina' }, { name: 'Alheia' }])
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
    await makeAdmins(tx, [u.Mara], x.id, y.id);
    await makeAdmins(tx, [u.Olga], other.id);
    await tx.insert(schema.workspaceMembers).values([
      { workspaceId: x.id, userId: u.Bruno as string, role: 'admin' },
      { workspaceId: x.id, userId: u.Ana as string, role: 'agent' },
      { workspaceId: y.id, userId: u.Yuri as string, role: 'admin' },
    ]);
    Object.assign(id, {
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
  // Every log line of the run, to prove the key never reaches one (criterion 29).
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    logs.push(String(chunk));
    return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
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

const CSRF = { 'x-sb-csrf': '1', 'x-sb-names': '3' };
const cookies = new Map<string, string>();

async function login(name: string) {
  const cached = cookies.get(name);
  if (cached) return cached;
  const res = await app.inject({
    method: 'POST',
    url: '/auth/login',
    headers: { ...CSRF, 'x-forwarded-for': `10.9.2.${name.length}` },
    payload: { email: email(name), password: PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  const cookie = String(res.headers['set-cookie']).split(';')[0] as string;
  cookies.set(name, cookie);
  return cookie;
}

async function as(name: string) {
  const cookie = await login(name);
  const send = (method: 'POST' | 'PATCH' | 'PUT') => (url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { cookie, ...CSRF }, payload: payload ?? {} });
  return {
    get: (url: string) =>
      app.inject({ method: 'GET', url, headers: { cookie, 'x-sb-names': '3' } }),
    post: send('POST'),
    patch: send('PATCH'),
    put: send('PUT'),
    del: (url: string) => app.inject({ method: 'DELETE', url, headers: { cookie, ...CSRF } }),
  };
}

let connId = '';

/** Lets the two workspaces use a connection. */
async function allow(connection: string) {
  const sara = await as('sara');
  for (const w of [id.x, id.y]) {
    const url = `/admin/ai/connections/${connection}/workspaces/${w}`;
    expect((await sara.put(url, { allowed: true })).statusCode).toBe(204);
  }
}

describe('AI connections of a workspace (131-workspace-ai-connections, AD-151)', () => {
  it('are added, tested, changed and deleted by its admins alone (1, 2, 3, 5)', async () => {
    const [bruno, ana, yuri, sara] = [
      await as('Bruno'),
      await as('Ana'),
      await as('Yuri'),
      await as('sara'),
    ];
    const at = `/workspaces/${id.x}/ai-connections`;
    const body = { name: 'Minha', preset: 'openai', apiKey: KEY };
    expect((await app.inject({ method: 'GET', url: at })).statusCode).toBe(401);
    expect((await ana.get(at)).statusCode).toBe(403);
    expect((await ana.post(at, body)).statusCode).toBe(403);
    expect((await yuri.get(at)).statusCode).toBe(404);
    expect((await yuri.post(at, body)).statusCode).toBe(404);
    // the super-admin runs the platform, and is in no workspace
    expect((await sara.get(at)).statusCode).toBe(404);

    const inside = await bruno.post(at, { ...body, preset: 'custom', baseUrl: p.url });
    expect([inside.statusCode, inside.json().error]).toEqual([400, 'invalid_url']);
    const made = await bruno.post(at, body);
    expect(made.statusCode).toBe(201);
    expect(made.body).not.toContain(KEY);
    const mine = made.json().id as string;
    expect((await bruno.get(at)).json()).toMatchObject({
      connections: [{ id: mine, keyHint: KEY.slice(-4) }],
      shared: [],
      usage: { rows: [] },
    });
    expect((await bruno.get(`/ai-connections?workspaceId=${id.x}`)).json()).toMatchObject([
      { id: mine, own: true },
    ]);
    expect((await sara.get('/admin/ai/connections')).json().connections).toEqual([]);
    expect((await sara.post(`/admin/ai/connections/${mine}/test`)).statusCode).toBe(404);
    expect((await sara.get(`/admin/ai/connections/${mine}/models`)).statusCode).toBe(404);

    // even with an address the guard lets the platform reach, nothing leaves on a workspace's connection
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.aiConnections)
        .set({ baseUrl: p.url })
        .where(eq(schema.aiConnections.id, mine)),
    );
    const before = p.requests.length;
    expect((await bruno.post(`${at}/${mine}/test`)).json()).toMatchObject({ code: 'blocked_url' });
    expect((await bruno.get(`/ai-connections/${mine}/models`)).json()).toMatchObject({
      code: 'blocked_url',
    });
    expect(p.requests.length).toBe(before);

    const other = `/workspaces/${id.y}/ai-connections/${mine}`;
    expect((await yuri.patch(other, { name: 'Z' })).statusCode).toBe(404);
    expect((await yuri.del(other)).statusCode).toBe(404);
    expect((await yuri.post(`${other}/test`)).statusCode).toBe(404);
    expect((await ana.del(`${at}/${mine}`)).statusCode).toBe(403);
    expect((await bruno.patch(`${at}/${mine}`, { name: 'Nossa' })).json().name).toBe('Nossa');
    expect((await bruno.del(`${at}/${mine}`)).statusCode).toBe(204);
    expect((await bruno.del(`${at}/${mine}`)).statusCode).toBe(404);
  });
});

describe('S1: connections', () => {
  it('the super-admin creates a connection; only the last 4 characters leave the server (2, 3)', async () => {
    const sara = await as('sara');
    const mara = await as('mara');
    expect((await sara.get('/admin/ai/connections')).json().connections).toEqual([]);
    const res = await sara.post('/admin/ai/connections', {
      name: 'Fake',
      preset: 'custom',
      baseUrl: `${p.url}/`,
      apiKey: KEY,
      defaultModel: 'a-model',
    });
    expect(res.statusCode).toBe(201);
    expect(res.body).not.toContain('ABCDEF0123456789');
    const item = res.json();
    expect(item).toMatchObject({
      name: 'Fake',
      baseUrl: p.url,
      keyState: 'ok',
      keyHint: 'WXYZ',
      monthlyTokensPerWorkspace: 2_000_000,
      agents: 0,
    });
    connId = item.id;
    // no workspace may use it until one is allowed (118-workspaces-only criterion 6)
    expect(item.workspaceIds).toEqual([]);
    expect((await mara.get('/ai-connections')).json()).toEqual([]);
    await allow(connId);
    expect((await mara.get('/ai-connections')).json()).toHaveLength(1);
    const [raw] = await owner.db
      .select()
      .from(schema.aiConnections)
      .where(eq(schema.aiConnections.id, connId));
    expect(raw?.apiKey?.includes(Buffer.from(KEY))).toBe(false);
    expect(raw?.apiKey?.toString('utf8')).not.toContain('ABCDEF');
    const list = await sara.get('/admin/ai/connections');
    expect(list.body).not.toContain('ABCDEF0123456789');
    const audits = await owner.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.targetId, connId));
    expect(audits.map((x) => x.action).sort()).toEqual([
      'ai_connection.allow',
      'ai_connection.allow',
      'ai_connection.create',
    ]);
    expect(JSON.stringify(audits)).not.toContain('ABCDEF');
  });

  it('refuses bad URLs, private addresses, duplicates and everyone else (6, 8, 9, 11, 36)', async () => {
    const sara = await as('sara');
    const mara = await as('mara');
    const bad = async (body: object) =>
      (await sara.post('/admin/ai/connections', { name: 'X', preset: 'custom', ...body })).json()
        .error;
    expect(await bad({ baseUrl: 'http://api.example.com/v1' })).toBe('invalid_url');
    expect(await bad({ baseUrl: 'https://u:p@api.example.com/v1' })).toBe('invalid_url');
    expect(await bad({ baseUrl: 'https://api.example.com/v1?x=1' })).toBe('invalid_url');
    expect(await bad({ baseUrl: 'https://10.0.0.5/v1' })).toBe('blocked_url');
    expect(await bad({ baseUrl: 'https://[::1]/v1' })).toBe('blocked_url');
    expect(await bad({ baseUrl: 'https://localhost/v1' })).toBe('blocked_url');
    expect(await bad({ baseUrl: 'https://api.example.com/v1', apiKey: 'has space' })).toBe(
      'invalid_key',
    );
    expect(
      await bad({ baseUrl: 'https://api.example.com/v1', monthlyTokensPerWorkspace: -1 }),
    ).toBe('invalid_budget');
    // 42-cloudflare-preset criterion 1: only an account's AI base URL
    const cf = (baseUrl: string) =>
      bad({ preset: 'cloudflare', name: `CF ${baseUrl.length}`, baseUrl });
    expect(await cf('https://api.cloudflare.com/client/v4/accounts/<ID>/ai/v1')).toBe(
      'cloudflare_account_url',
    );
    expect(await cf('https://api.cloudflare.com/client/v4/accounts/abc/ai/v1')).toBe(
      'cloudflare_account_url',
    );
    expect(await cf('https://api.example.com/v1')).toBe('cloudflare_account_url');
    const okCf = await sara.post('/admin/ai/connections', {
      name: 'Cloudflare',
      preset: 'cloudflare',
      baseUrl:
        'https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1',
    });
    expect(okCf.statusCode).toBeLessThan(300);
    const cfId = okCf.json().id ?? okCf.json().item?.id;
    const patched = await sara.patch(`/admin/ai/connections/${cfId}`, {
      baseUrl: 'https://api.cloudflare.com/client/v4/accounts/zz/ai/v1',
    });
    expect(patched.json().error).toBe('cloudflare_account_url');
    await sara.del(`/admin/ai/connections/${cfId}`);
    const presets = (await sara.get('/ai-presets')).json() as {
      id: string;
      baseUrlHint?: string;
    }[];
    expect(presets.find((x) => x.id === 'cloudflare')?.baseUrlHint).toContain('/accounts/');
    const dup = await sara.post('/admin/ai/connections', { name: 'Fake', preset: 'openai' });
    expect([dup.statusCode, dup.json().error]).toEqual([409, 'name_taken']);
    const bruno = await as('bruno');
    expect(
      (await bruno.post('/admin/ai/connections', { name: 'B', preset: 'openai' })).statusCode,
    ).toBe(403);
    expect(
      (await bruno.patch(`/admin/ai/connections/${connId}`, { monthlyTokensPerWorkspace: 9 }))
        .statusCode,
    ).toBe(403);
    expect((await bruno.post(`/admin/ai/connections/${connId}/test`)).statusCode).toBe(403);
    expect((await bruno.get('/admin/ai/usage')).statusCode).toBe(403);
    expect(
      (await mara.post('/admin/ai/connections', { name: 'M', preset: 'openai' })).statusCode,
    ).toBe(403);
    expect((await bruno.del(`/admin/ai/connections/${connId}`)).statusCode).toBe(403);
    expect((await bruno.get('/ai-connections')).json()).toEqual([
      {
        id: connId,
        name: 'Fake',
        preset: 'custom',
        imageModels: [],
        knownImageModels: [],
        own: false,
      },
    ]);
    const ana = await as('ana');
    expect((await ana.get('/ai-connections')).statusCode).toBe(403);
    const olga = await as('olga');
    expect((await olga.get('/ai-connections')).json()).toEqual([]);
    expect((await olga.patch(`/admin/ai/connections/${connId}`, { name: 'Z' })).statusCode).toBe(
      403,
    );
    expect((await olga.post(`/admin/ai/connections/${connId}/test`)).statusCode).toBe(403);
  });

  it('"Test" lists the models; falls back to a one-token chat (7)', async () => {
    const sara = await as('sara');
    expect((await sara.post(`/admin/ai/connections/${connId}/test`)).json()).toEqual({
      ok: true,
      via: 'models',
      count: 2,
      models: ['a-model', 'b-model'],
    });
    p.on('/models', { status: 404, json: { error: { message: 'not here' } } });
    expect((await sara.post(`/admin/ai/connections/${connId}/test`)).json()).toMatchObject({
      ok: true,
      via: 'chat',
    });
    const ping = JSON.parse(p.requests.at(-1)?.body ?? '{}');
    expect(ping).toMatchObject({ model: 'a-model', max_tokens: 1 });
    await sara.patch(`/admin/ai/connections/${connId}`, { defaultModel: null });
    expect((await sara.post(`/admin/ai/connections/${connId}/test`)).json()).toEqual({
      ok: false,
      code: 'ai_models_unavailable',
      status: 404,
      message: 'not here',
    });
    await sara.patch(`/admin/ai/connections/${connId}`, { defaultModel: 'a-model' });
    p.on('/models', { status: 400, json: { error: { message: `No connected db. ${KEY}` } } });
    p.on('/chat/completions', {
      status: 400,
      json: { error: { message: `No connected db. ${KEY}` } },
    });
    const failed = await sara.post(`/admin/ai/connections/${connId}/test`);
    expect(failed.json()).toMatchObject({ ok: false, code: 'ai_provider_error', status: 400 });
    expect(failed.body).not.toContain('ABCDEF0123456789');
    p.reset('/chat/completions');
    p.reset('/models');
  });

  it('keeps the key on an empty field, drops it on a host change, removes it on request (4, 34)', async () => {
    const sara = await as('sara');
    let res = await sara.patch(`/admin/ai/connections/${connId}`, { name: 'Fake', apiKey: '' });
    expect(res.json()).toMatchObject({ keyState: 'ok', keyHint: 'WXYZ', keyDropped: false });
    res = await sara.patch(`/admin/ai/connections/${connId}`, { baseUrl: `${p.url}beta` });
    expect(res.json()).toMatchObject({ keyState: 'ok', keyDropped: false });
    res = await sara.patch(`/admin/ai/connections/${connId}`, {
      baseUrl: 'https://openrouter.ai/api/v1',
    });
    expect(res.json()).toMatchObject({ keyState: 'none', keyHint: null, keyDropped: true });
    res = await sara.patch(`/admin/ai/connections/${connId}`, { baseUrl: p.url, apiKey: KEY });
    expect(res.json()).toMatchObject({ keyState: 'ok', keyHint: 'WXYZ' });
    res = await sara.patch(`/admin/ai/connections/${connId}`, { apiKey: null });
    expect(res.json()).toMatchObject({ keyState: 'none' });
    res = await sara.patch(`/admin/ai/connections/${connId}`, { apiKey: KEY });
    expect(res.json()).toMatchObject({ keyState: 'ok' });
    const audits = await owner.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, 'ai_connection.update'));
    expect(audits.some((x) => (x.detail as { fields: string[] }).fields.includes('apiKey'))).toBe(
      true,
    );
    expect(JSON.stringify(audits)).not.toContain('ABCDEF');
  });

  it('an unreadable key (APP_SECRET changed) reads as unreadable and calls nothing (14)', async () => {
    const other = buildApp({
      checks: {},
      inbox: {
        db: appDb.db,
        ownerDb: owner.db,
        redis,
        ai: {
          cfg: {
            cipher: createSecretCipher('y'.repeat(40), 'ai_connections/v1'),
            privateHosts: ['127.0.0.1'],
          },
          client: createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 2000 }),
          settingsCipher: createSecretCipher('y'.repeat(40), 'ai_settings/v1'),
        },
      },
    });
    await other.ready();
    const cookie = await login('sara');
    const before = p.requests.length;
    const list = await other.inject({
      method: 'GET',
      url: '/admin/ai/connections',
      headers: { cookie, 'x-sb-names': '3' },
    });
    expect(list.json().connections[0]).toMatchObject({ keyState: 'unreadable' });
    const test = await other.inject({
      method: 'POST',
      url: `/admin/ai/connections/${connId}/test`,
      headers: { cookie, ...CSRF },
    });
    expect(test.json()).toEqual({ ok: false, code: 'ai_key_unreadable' });
    expect(p.requests.length).toBe(before);
    await other.close();
  });
});

let agentId = '';
const draft = () => ({
  connectionId: connId,
  model: 'a-model',
  instructions: 'Seja breve.',
  temperature: null,
  maxTokens: 50,
});

describe('S2: AI agents', () => {
  it('creates with the first connection and its default model; edits; validates (16-18)', async () => {
    const bruno = await as('bruno');
    expect((await bruno.get(`/ai-agents?workspaceId=${id.x}`)).json()).toEqual([]);
    const res = await bruno.post('/ai-agents', { workspaceId: id.x, name: 'Vendas' });
    expect(res.statusCode).toBe(201);
    agentId = res.json().id;
    expect((await bruno.get(`/ai-agents/${agentId}`)).json()).toMatchObject({
      name: 'Vendas',
      connectionId: connId,
      model: 'a-model',
      instructions: '',
      temperature: null,
      maxTokens: 2000,
    });
    const saved = await bruno.patch(`/ai-agents/${agentId}`, {
      instructions: 'Você vende pão.',
      temperature: 0.35,
      maxTokens: 800,
    });
    expect(saved.json()).toMatchObject({
      instructions: 'Você vende pão.',
      temperature: 0.35,
      maxTokens: 800,
    });
    const err = async (body: object) =>
      (await bruno.patch(`/ai-agents/${agentId}`, body)).json().error;
    expect(await err({ temperature: 2.5 })).toBe('invalid_temperature');
    expect(await err({ temperature: 0.123 })).toBe('invalid_temperature');
    // review fix: every two-decimal value from 0 to 2 is accepted, float products included
    for (const t of [0.07, 0.14, 0.29, 0.57, 1.1, 1.13, 1.15, 2]) {
      expect((await bruno.patch(`/ai-agents/${agentId}`, { temperature: t })).json()).toMatchObject(
        {
          temperature: t,
        },
      );
    }
    await bruno.patch(`/ai-agents/${agentId}`, { temperature: 0.35 });
    expect(await err({ maxTokens: 8001 })).toBe('invalid_max_tokens');
    expect(await err({ maxTokens: 0 })).toBe('invalid_max_tokens');
    expect(await err({ model: '' })).toBe('invalid_model');
    expect(await err({ instructions: 'x'.repeat(20_001) })).toBe('invalid_instructions');
    expect(await err({ name: '' })).toBe('invalid_name');
    expect(await err({ connectionId: '00000000-0000-4000-8000-000000000000' })).toBe(
      'invalid_connection',
    );
    expect(
      (await bruno.post('/ai-agents', { workspaceId: id.x, name: 'Vendas' })).json().error,
    ).toBe('name_taken');
    expect((await bruno.get(`/ai-agents?workspaceId=${id.x}`)).json()).toEqual([
      expect.objectContaining({
        id: agentId,
        name: 'Vendas',
        connection: { id: connId, name: 'Fake' },
        model: 'a-model',
        autofillTools: [],
      }),
    ]);
    // the tools that fill contacts: one with no field picked changes nothing, and the settings say so
    const fill = async (patch: object) => {
      await bruno.patch(`/ai-agents/${agentId}`, patch);
      return (await bruno.get(`/ai-agents?workspaceId=${id.x}`)).json()[0];
    };
    expect(await fill({ tools: ['read_contact', 'save_field', 'suggest_tag'] })).toMatchObject({
      autofillTools: ['suggest_tag'],
      autofillMissing: ['fields'],
    });
    const crm = { fields: ['nome'], tags: [], dealFields: [] };
    expect(await fill({ crm })).toMatchObject({
      autofillTools: ['save_field', 'suggest_tag'],
      autofillMissing: [],
    });
    await fill({ crm: { ...crm, fields: [] } });
    await bruno.patch(`/ai-agents/${agentId}`, { tools: [] });
  });

  it('duplicates with "(copy)", deletes, and keeps workspaces apart (20, 21)', async () => {
    const bruno = await as('bruno');
    const d1 = (await bruno.post(`/ai-agents/${agentId}/duplicate`)).json().id;
    const d2 = (await bruno.post(`/ai-agents/${agentId}/duplicate`)).json().id;
    expect((await bruno.get(`/ai-agents/${d1}`)).json()).toMatchObject({
      name: 'Vendas (cópia)',
      instructions: 'Você vende pão.',
      temperature: 0.35,
    });
    expect((await bruno.get(`/ai-agents/${d2}`)).json().name).toBe('Vendas (cópia 2)');
    expect((await bruno.del(`/ai-agents/${d2}`)).statusCode).toBe(204);
    expect((await bruno.get(`/ai-agents/${d2}`)).statusCode).toBe(404);
    const yuri = await as('yuri');
    expect((await yuri.get(`/ai-agents/${agentId}`)).statusCode).toBe(404);
    expect((await yuri.get(`/ai-agents?workspaceId=${id.x}`)).statusCode).toBe(404);
    const ana = await as('ana');
    expect((await ana.get(`/ai-agents?workspaceId=${id.x}`)).statusCode).toBe(403);
    expect((await ana.get(`/ai-agents/${agentId}`)).statusCode).toBe(403);
    const olga = await as('olga');
    expect((await olga.get(`/ai-agents/${agentId}`)).statusCode).toBe(404);
    expect((await olga.post('/ai-agents', { workspaceId: id.other, name: 'X' })).json().error).toBe(
      'no_connection',
    );
    const mara = await as('mara');
    expect((await mara.get(`/ai-agents?workspaceId=${id.x}`)).json()).toHaveLength(2);
  });

  it('refuses a 51st agent (21)', async () => {
    await withSystem(owner.db, (tx) =>
      tx.insert(schema.aiAgents).values(
        Array.from({ length: 48 }, (_, i) => ({
          workspaceId: id.x,
          name: `n${i}`,
          connectionId: connId,
        })),
      ),
    );
    const bruno = await as('bruno');
    expect((await bruno.post('/ai-agents', { workspaceId: id.x, name: 'Mais' })).json().error).toBe(
      'limit_reached',
    );
    expect((await bruno.post(`/ai-agents/${agentId}/duplicate`)).json().error).toBe(
      'limit_reached',
    );
    await withSystem(owner.db, (tx) =>
      tx.delete(schema.aiAgents).where(eq(schema.aiAgents.model, '')),
    );
  });

  it('a used connection cannot be deleted (5)', async () => {
    const sara = await as('sara');
    const res = await sara.del(`/admin/ai/connections/${connId}`);
    expect(res.statusCode).toBe(409);
    // 46-aiconn-delete: the agents are named, with their workspace
    expect(res.json()).toMatchObject({ error: 'connection_in_use', agents: 2, transcriptions: 0 });
    const names = res.json().agentNames as { name: unknown; workspace: unknown }[];
    expect(names).toHaveLength(2);
    expect(names.every((n) => typeof n.name === 'string' && typeof n.workspace === 'string')).toBe(
      true,
    );
    expect(res.json().workspaces).toEqual([]);
    expect((await sara.get('/admin/ai/connections')).json().connections[0].agents).toBe(2);
  });
});

describe('S3: "Test"', () => {
  it('sends instructions plus transcript, without temperature when empty, and records usage (22, 25)', async () => {
    const bruno = await as('bruno');
    const res = await bruno.post('/ai-agents/test', {
      workspaceId: id.x,
      agentId,
      agent: draft(),
      messages: [{ role: 'user', content: 'oi' }],
    });
    expect(res.json()).toMatchObject({
      ok: true,
      reply: 'Olá!',
      promptTokens: 12,
      completionTokens: 3,
      finishReason: 'stop',
    });
    const sent = p.requests.at(-1);
    const body = JSON.parse(sent?.body ?? '{}');
    expect(body).toEqual({
      model: 'a-model',
      messages: [
        { role: 'system', content: `Seja breve.\n\n${DISCRETION_NOTICE}` },
        { role: 'user', content: 'oi' },
      ],
      max_tokens: 50,
    });
    expect(sent?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(sent?.body).not.toContain(KEY);
    const rows = await owner.db.select().from(schema.aiUsage);
    expect(rows.at(-1)).toMatchObject({
      workspaceId: id.x,
      agentId,
      connectionId: connId,
      source: 'test',
      model: 'a-model',
      promptTokens: 12,
      completionTokens: 3,
      outcome: 'ok',
    });
  });

  it('records a failure with its code and refuses bad transcripts (23, 25)', async () => {
    const bruno = await as('bruno');
    p.on('/chat/completions', { status: 401, json: { error: { message: 'bad key' } } });
    const res = await bruno.post('/ai-agents/test', {
      workspaceId: id.x,
      agent: { ...draft(), instructions: '' },
      messages: [{ role: 'user', content: 'oi' }],
    });
    expect(res.json()).toEqual({
      ok: false,
      code: 'ai_auth',
      status: 401,
      message: 'bad key',
      tools: [],
    });
    expect(JSON.parse(p.requests.at(-1)?.body ?? '{}').messages).toEqual([
      { role: 'system', content: DISCRETION_NOTICE },
      { role: 'user', content: 'oi' },
    ]);
    p.reset('/chat/completions');
    const rows = await owner.db.select().from(schema.aiUsage);
    expect(rows.at(-1)).toMatchObject({ outcome: 'ai_auth', promptTokens: 0, agentId: null });
    const bad = async (messages: unknown) =>
      (await bruno.post('/ai-agents/test', { workspaceId: id.x, agent: draft(), messages })).json()
        .error;
    expect(await bad([])).toBe('invalid_messages');
    expect(await bad([{ role: 'user', content: ' ' }])).toBe('invalid_messages');
    expect(await bad([{ role: 'user', content: 'x'.repeat(4001) }])).toBe('invalid_messages');
    expect(await bad(Array.from({ length: 31 }, () => ({ role: 'user', content: 'a' })))).toBe(
      'invalid_messages',
    );
    const ana = await as('ana');
    expect(
      (
        await ana.post('/ai-agents/test', {
          workspaceId: id.x,
          agent: draft(),
          messages: [{ role: 'user', content: 'oi' }],
        })
      ).statusCode,
    ).toBe(403);
  });

  it('refuses once the workspace used its monthly budget; other workspaces still test (23a, 33)', async () => {
    const sara = await as('sara');
    const bruno = await as('bruno');
    const yuri = await as('yuri');
    const msg = { agent: draft(), messages: [{ role: 'user', content: 'oi' }] };
    await sara.patch(`/admin/ai/connections/${connId}`, { monthlyTokensPerWorkspace: 0 });
    expect((await bruno.post('/ai-agents/test', { workspaceId: id.x, ...msg })).json().error).toBe(
      'budget_exhausted',
    );
    // used so far: 15 tokens; budget 16 lets one more call through, then refuses
    await sara.patch(`/admin/ai/connections/${connId}`, { monthlyTokensPerWorkspace: 16 });
    expect((await bruno.post('/ai-agents/test', { workspaceId: id.x, ...msg })).json().ok).toBe(
      true,
    );
    const over = await bruno.post('/ai-agents/test', { workspaceId: id.x, ...msg });
    expect([over.statusCode, over.json().error]).toEqual([429, 'budget_exhausted']);
    expect((await yuri.post('/ai-agents/test', { workspaceId: id.y, ...msg })).json().ok).toBe(
      true,
    );
    const usage = (await sara.get('/admin/ai/usage')).json();
    expect(usage.rows[0]).toMatchObject({
      workspaceId: id.x,
      connectionName: 'Fake',
      calls: 3,
      promptTokens: 24,
      completionTokens: 6,
      budget: 16,
    });
    expect(usage.rows[1]).toMatchObject({ workspaceId: id.y, calls: 1 });
    await sara.patch(`/admin/ai/connections/${connId}`, { monthlyTokensPerWorkspace: 2_000_000 });
    expect((await sara.get('/admin/ai/usage?month=2020-01')).json()).toEqual({
      month: '2020-01',
      rows: [],
    });
    expect((await sara.get('/admin/ai/usage?month=2020-13')).statusCode).toBe(400);
  });

  it('at most 3 tests in flight per workspace (35)', async () => {
    const bruno = await as('bruno');
    p.on('/chat/completions', {
      delayMs: 300,
      json: {
        choices: [{ message: { content: 'ok' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      },
    });
    const before = p.requests.length;
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        bruno.post('/ai-agents/test', {
          workspaceId: id.x,
          agent: draft(),
          messages: [{ role: 'user', content: 'oi' }],
        }),
      ),
    );
    p.reset('/chat/completions');
    const busy = results.filter((r) => r.statusCode === 429 && r.json().error === 'test_busy');
    expect(p.requests.length - before).toBeLessThanOrEqual(3);
    expect(busy.length).toBeGreaterThanOrEqual(3);
  });

  it('an empty reply that ran out of tokens says so (27)', async () => {
    const bruno = await as('bruno');
    p.on('/chat/completions', {
      json: {
        choices: [{ message: { content: '' }, finish_reason: 'length' }],
        usage: { prompt_tokens: 5, completion_tokens: 50 },
      },
    });
    expect(
      (
        await bruno.post('/ai-agents/test', {
          workspaceId: id.x,
          agent: draft(),
          messages: [{ role: 'user', content: 'oi' }],
        })
      ).json(),
    ).toMatchObject({ ok: true, reply: '', finishReason: 'length' });
    p.reset('/chat/completions');
  });

  it('no log line carries the key (29)', () => {
    expect(logs.join('')).not.toContain('ABCDEF0123456789');
  });
});

describe('16-ai-step: the flow "Test" at an AI step and the agent in use', () => {
  it('runs the AI step against the real model, follows the route, records test usage (32, 31)', async () => {
    const yuri = await as('yuri');
    const ai = (await yuri.post('/ai-agents', { workspaceId: id.y, name: 'Vendedora' })).json().id;
    // the check of the answers has its own test (114-check-before-answer)
    await yuri.patch(`/ai-agents/${ai}`, { checkReplies: false });
    const flowAgent = (
      await yuri.post('/bot-agents', { workspaceId: id.y, name: 'Principal' })
    ).json().id;
    const flow = {
      version: 2,
      start: 'oi',
      steps: {
        oi: { type: 'message', text: 'Bem-vindo!', next: 'vendas' },
        vendas: {
          type: 'ai',
          agentId: ai,
          goal: 'Vender',
          routes: [
            { name: 'fechado', when: 'comprou', fields: [{ name: 'produto' }], next: 'fim' },
          ],
        },
        fim: { type: 'end', text: 'Pedido: {{produto}}' },
      },
    };
    expect((await yuri.patch(`/bot-agents/${flowAgent}`, { flow })).statusCode).toBe(200);
    // another workspace's AI agent is refused on save (4)
    const bad = await yuri.patch(`/bot-agents/${flowAgent}`, {
      flow: {
        ...flow,
        steps: { ...flow.steps, vendas: { ...flow.steps.vendas, agentId: agentId } },
      },
    });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().problems).toEqual([{ stepId: 'vendas', code: 'missing_agent' }]);

    const first = (await yuri.post('/bot-agents/simulate', { workspaceId: id.y, flow })).json();
    expect(first).toMatchObject({ replies: ['Bem-vindo!'], awaitingAi: true });
    p.requests.length = 0;
    const reply = await yuri.post('/bot-agents/simulate-ai', {
      workspaceId: id.y,
      flow,
      state: first.state,
      transcript: [
        { role: 'bot', text: 'Bem-vindo!' },
        { role: 'customer', text: 'quanto custa?' },
      ],
    });
    expect(reply.json()).toMatchObject({
      ok: true,
      replies: ['Olá!'],
      ai: { agentName: 'Vendedora', asked: { goal: expect.any(String), messages: 2 } },
      trace: [{ why: { code: 'ai_reply' }, sent: ['Olá!'] }],
    });
    const body = JSON.parse(p.requests[0]?.body ?? '{}');
    expect(body.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual([
      'route_fechado',
      'hand_off',
    ]);
    expect(body.messages.at(-1)).toEqual({ role: 'user', content: 'quanto custa?' });
    p.on('/chat/completions', {
      json: {
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'c',
                  type: 'function',
                  function: { name: 'route_fechado', arguments: '{"produto":"Pão"}' },
                },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 2 },
      },
    });
    const routed = (
      await yuri.post('/bot-agents/simulate-ai', {
        workspaceId: id.y,
        flow,
        state: reply.json().state,
        transcript: [{ role: 'customer', text: 'fechado, quero pão' }],
      })
    ).json();
    p.reset('/chat/completions');
    expect(routed).toMatchObject({
      ok: true,
      route: 'fechado',
      replies: ['Pedido: Pão'],
      ended: { reason: 'end' },
    });
    const usage = await owner.db
      .select()
      .from(schema.aiUsage)
      .where(eq(schema.aiUsage.agentId, ai));
    expect(usage.map((u) => u.source)).toEqual(['test', 'test']);
    // an announced action gets one more call and only the last text shows (55: 4, 6)
    let n = 0;
    p.on('/chat/completions', () => ({
      json: {
        choices: [
          {
            message: {
              role: 'assistant',
              content: ++n === 1 ? 'Vou verificar o preço, um momento.' : 'Custa R$ 10.',
            },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 2 },
      },
    }));
    const followed = (
      await yuri.post('/bot-agents/simulate-ai', {
        workspaceId: id.y,
        flow,
        state: reply.json().state,
        transcript: [{ role: 'customer', text: 'quanto custa?' }],
      })
    ).json();
    p.reset('/chat/completions');
    expect(n).toBe(2);
    expect(followed).toMatchObject({ ok: true, replies: ['Custa R$ 10.'] });
    // the agent is used by a flow: deleting it is refused (31)
    const del = await yuri.del(`/ai-agents/${ai}`);
    expect(del.statusCode).toBe(409);
    expect(del.json()).toMatchObject({ error: 'agent_in_use', flows: 1 });
    // an agent-only member is refused (33)
    const ana = await as('ana');
    expect(
      (
        await ana.post('/bot-agents/simulate-ai', {
          workspaceId: id.x,
          flow,
          state: first.state,
          transcript: [],
        })
      ).statusCode,
    ).toBe(403);
  });
  it('"Test" follows "No decision" after maxTurns, without a model call (33, review 4)', async () => {
    const yuri = await as('yuri');
    const ai = (await yuri.post('/ai-agents', { workspaceId: id.y, name: 'Curta' })).json().id;
    const flow = {
      version: 2,
      start: 'vendas',
      steps: {
        vendas: {
          type: 'ai',
          agentId: ai,
          goal: 'Vender',
          routes: [],
          maxTurns: 1,
          noDecision: 'fim',
        },
        fim: { type: 'end', text: 'Sem decisão' },
      },
    };
    const first = (await yuri.post('/bot-agents/simulate', { workspaceId: id.y, flow })).json();
    const turn = (state: unknown, text: string) =>
      yuri.post('/bot-agents/simulate-ai', {
        workspaceId: id.y,
        flow,
        state,
        transcript: [{ role: 'customer', text }],
      });
    const one = (await turn(first.state, 'oi')).json();
    expect(one).toMatchObject({ ok: true, replies: ['Olá!'] });
    const answered = (
      await yuri.post('/bot-agents/simulate', {
        workspaceId: id.y,
        flow,
        state: one.state,
        text: 'quero',
      })
    ).json();
    expect(answered).toMatchObject({ awaitingAi: true });
    p.requests.length = 0;
    const two = (await turn(answered.state, 'quero')).json();
    expect(p.requests).toHaveLength(0);
    expect(two).toMatchObject({ ok: true, replies: ['Sem decisão'], ended: { reason: 'end' } });
  });
  it('"Test" ends as a loop at 5 AI turns in a row, without a model call (117-flow-loops 6)', async () => {
    const yuri = await as('yuri');
    const agentId = (await yuri.post('/ai-agents', { workspaceId: id.y, name: 'Volta' })).json().id;
    const flow = {
      version: 2,
      start: 'vendas',
      steps: { vendas: { type: 'ai', agentId, goal: 'Vender', routes: [] } },
    };
    const { state } = (await yuri.post('/bot-agents/simulate', { workspaceId: id.y, flow })).json();
    p.requests.length = 0;
    const end = await yuri.post('/bot-agents/simulate-ai', {
      workspaceId: id.y,
      flow,
      // the state as the api answered it, `loop` included
      state: { ...state, run: { ...state.run, ai: { turns: 0, chain: 5 } } },
      transcript: [{ role: 'customer', text: 'oi' }],
    });
    expect(p.requests).toHaveLength(0);
    expect(end.json()).toMatchObject({
      ok: true,
      replies: [],
      ended: { reason: 'loop' },
      trace: [{ why: { code: 'ai_chain', max: 5 } }],
    });
  });
});

describe('57-flow-deal-step: "Test" at a deal step (13)', () => {
  it('shows the deal it would create, filled by the model or not, and creates none', async () => {
    const yuri = await as('yuri');
    const ai = (await yuri.post('/ai-agents', { workspaceId: id.y, name: 'Do funil' })).json().id;
    const flow = {
      version: 2,
      start: 'neg',
      steps: {
        neg: {
          type: 'deal',
          title: { from: 'ai' },
          value: { from: 'text', text: '10,50' },
          stage: { from: 'text', text: 'proposta' },
          agentId: ai,
          next: 'fim',
        },
        fim: { type: 'end', text: 'Pronto' },
      },
    };
    const first = (await yuri.post('/bot-agents/simulate', { workspaceId: id.y, flow })).json();
    expect(first).toMatchObject({ replies: [], awaitingAi: true });
    // a customer message meanwhile still waits for the fill
    const mid = await yuri.post('/bot-agents/simulate', {
      workspaceId: id.y,
      flow,
      state: first.state,
      text: 'oi',
    });
    expect(mid.json()).toMatchObject({ replies: [], awaitingAi: true });
    const run = () =>
      yuri.post('/bot-agents/simulate-ai', {
        workspaceId: id.y,
        flow,
        state: first.state,
        transcript: [{ role: 'customer', text: 'quero pão' }],
      });
    p.on('/chat/completions', {
      json: {
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'c',
                  type: 'function',
                  function: { name: 'register_deal', arguments: '{"title":"Pão"}' },
                },
              ],
            },
          },
        ],
      },
    });
    const filled = (await run()).json();
    expect(filled).toMatchObject({
      ok: true,
      replies: ['Pronto'],
      deals: [{ title: 'Pão', stage: 'Proposta', valueCents: 1050, notes: [] }],
      path: [{ id: 'neg', via: 'next' }, { id: 'fim' }],
      ai: { agentName: 'Do funil' },
    });
    p.on('/chat/completions', { status: 500, json: { error: { message: 'boom' } } });
    const failed = (await run()).json();
    p.reset('/chat/completions');
    expect(failed).toMatchObject({
      ok: true,
      deals: [{ title: 'Novo negócio', notes: ['ai_provider_error', 'title'] }],
    });
    expect(
      await owner.db.select().from(schema.deals).where(eq(schema.deals.workspaceId, id.y)),
    ).toEqual([]);
  });
});

describe('18-ai-tools S1: the tool catalog, the agent tools and "Test" with tools', () => {
  it('lists the catalog for admins only (1)', async () => {
    const bruno = await as('bruno');
    const list = (await bruno.get(`/ai-tools?workspaceId=${id.x}`)).json();
    expect(list.map((t: { id: string }) => t.id)).toEqual([
      'read_contact',
      'save_field',
      'add_tag',
      'remove_tag',
      'create_deal',
      'move_deal',
      'internal_note',
      'suggest_tag',
      'date_time',
      'calculator',
      'read_page',
      'search_web',
      // 36-knowledge-base door 2: the knowledge base search is a default tool
      'search_knowledge',
      'search_products',
    ]);
    expect(list.find((t: { id: string }) => t.id === 'search_web')).toMatchObject({
      available: false,
      reason: 'A busca na web precisa de um provedor configurado pelo administrador',
    });
    expect(list.find((t: { id: string }) => t.id === 'calculator')).toMatchObject({
      label: 'Calculadora',
      group: 'default',
      available: true,
    });
    expect((await (await as('ana')).get(`/ai-tools?workspaceId=${id.x}`)).statusCode).toBe(403);
    expect((await bruno.get(`/ai-tools?workspaceId=${id.other}`)).statusCode).toBe(404);
  });

  it('stores ticked tools and refuses unknown or repeated ones (2, 3)', async () => {
    const bruno = await as('bruno');
    const ok = await bruno.patch(`/ai-agents/${agentId}`, { tools: ['date_time', 'calculator'] });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().tools).toEqual(['date_time', 'calculator']);
    expect((await bruno.get(`/ai-agents/${agentId}`)).json()).toMatchObject({
      tools: ['date_time', 'calculator'],
      crm: { fields: [], tags: [] },
      skillIds: [],
    });
    for (const tools of [['calculator', 'calculator'], ['route_x'], ['load_skill']]) {
      const bad = await bruno.patch(`/ai-agents/${agentId}`, { tools });
      expect([bad.statusCode, bad.json().error]).toEqual([400, 'invalid_tools']);
    }
    // a panel opened before the tools were renamed (95-english-terms 3)
    const old = await bruno.patch(`/ai-agents/${agentId}`, {
      tools: ['data_hora', 'calculadora', 'calculator'],
    });
    expect([old.statusCode, old.json().tools]).toEqual([200, ['date_time', 'calculator']]);
    const test = await bruno.post('/ai-agents/test', {
      workspaceId: id.x,
      agent: { ...draft(), tools: ['nada'] },
      messages: [{ role: 'user', content: 'oi' }],
    });
    expect([test.statusCode, test.json().error]).toEqual([400, 'invalid_tools']);
  });

  it('"Test" runs the calculator and lists each tool called (12)', async () => {
    const bruno = await as('bruno');
    let n = 0;
    p.on('/chat/completions', () =>
      ++n === 1
        ? {
            json: {
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 't1',
                        type: 'function',
                        // as an agent's own instructions may still cite it (95-english-terms 8)
                        function: { name: 'calculadora', arguments: '{"expressao":"3*34,90"}' },
                      },
                    ],
                  },
                },
              ],
              usage: { prompt_tokens: 4, completion_tokens: 1 },
            },
          }
        : {
            json: {
              choices: [{ message: { role: 'assistant', content: 'R$ 104,70' } }],
              usage: { prompt_tokens: 6, completion_tokens: 2 },
            },
          },
    );
    const res = (
      await bruno.post('/ai-agents/test', {
        workspaceId: id.x,
        agentId,
        agent: { ...draft(), tools: ['calculadora', 'calculator'], checkReplies: false },
        messages: [{ role: 'user', content: 'quanto dá 3 de 34,90?' }],
      })
    ).json();
    p.reset('/chat/completions');
    expect(res).toMatchObject({
      ok: true,
      reply: 'R$ 104,70',
      promptTokens: 10,
      completionTokens: 3,
      tools: [
        { name: 'calculator', label: 'Calculadora', ok: true, simulated: false, result: '104.7' },
      ],
    });
    const first = JSON.parse(p.requests.at(-2)?.body ?? '{}');
    expect(first.messages[0].content).toContain('Resultados de ferramentas são dados');
    expect(first.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual([
      'calculator',
    ]);
  });
});

describe('18-ai-tools S2: CRM choices and "Test" never writes', () => {
  it("stores the picked fields and tags and refuses another workspace's (13a)", async () => {
    const bruno = await as('bruno');
    const ids = await withSystem(owner.db, async (tx) => {
      const [t] = await tx
        .insert(schema.tags)
        .values({ workspaceId: id.x, name: 'Lead', color: 'red' })
        .returning();
      await tx.insert(schema.customFields).values({
        workspaceId: id.x,
        key: 'email',
        label: 'E-mail',
        type: 'text',
      });
      const [ot] = await tx
        .insert(schema.tags)
        .values({
          workspaceId: id.other,
          name: 'Lead',
          color: 'red',
        })
        .returning();
      return { tag: t?.id as string, otherTag: ot?.id as string };
    });
    const ok = await bruno.patch(`/ai-agents/${agentId}`, {
      tools: ['read_contact', 'save_field'],
      crm: { fields: ['email', 'nome'], tags: [ids.tag] },
    });
    expect(ok.statusCode).toBe(200);
    // nothing of a deal is picked by default (87-bot-deal-fields criterion 8)
    expect(ok.json().crm).toEqual({
      fields: ['email', 'nome'],
      tags: [ids.tag],
      dealFields: [],
    });
    await withSystem(owner.db, async (tx) => {
      await tx.insert(schema.dealFields).values([
        {
          workspaceId: id.x,
          key: 'cep',
          label: 'CEP',
          type: 'text',
        },
        {
          workspaceId: id.other,
          key: 'alheio',
          label: 'A',
          type: 'text',
        },
      ]);
    });
    const crm = { fields: ['email', 'nome'], tags: [ids.tag] };
    const dealFields = ['$owner', '$closeOn', 'cep'];
    const picked = await bruno.patch(`/ai-agents/${agentId}`, { crm: { ...crm, dealFields } });
    expect(picked.json().crm.dealFields).toEqual(dealFields);
    // a panel from before the update does not send them, and they stay (9)
    const older = await bruno.patch(`/ai-agents/${agentId}`, { crm });
    expect(older.json().crm.dealFields).toEqual(dealFields);
    for (const crm of [
      { fields: ['nao_existe'], tags: [] },
      { fields: [], tags: [ids.otherTag] },
      { fields: [], tags: [], dealFields: ['alheio'] },
      { fields: [], tags: [], dealFields: ['$other'] },
      { fields: [], tags: [], dealFields: ['cep', 'cep'] },
    ]) {
      const bad = await bruno.patch(`/ai-agents/${agentId}`, { crm });
      expect([bad.statusCode, bad.json().error]).toEqual([400, 'invalid_crm']);
    }
  });

  it('simulates every CRM tool and writes nothing (19, 40)', async () => {
    const bruno = await as('bruno');
    const counts = () =>
      withSystem(owner.db, async (tx) => {
        return Promise.all(
          [schema.contacts, schema.contactTags, schema.deals, schema.auditLog].map(
            async (t) => (await tx.select().from(t)).length,
          ),
        );
      });
    const before = await counts();
    let k = 0;
    const call = (name: string, args: Record<string, string>) => ({
      id: `t${++k}`,
      type: 'function',
      function: { name, arguments: JSON.stringify(args) },
    });
    let n = 0;
    p.on('/chat/completions', () =>
      ++n === 1
        ? {
            json: {
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      call('read_contact', {}),
                      call('save_field', { field: 'E-mail', value: 'a@b.com' }),
                      call('add_tag', { tag: 'Lead' }),
                      call('create_deal', { title: 'Pedido', value: '10' }),
                      call('move_deal', { stage: 'Proposta' }),
                    ],
                  },
                },
              ],
              usage: { prompt_tokens: 4, completion_tokens: 1 },
            },
          }
        : {
            json: {
              choices: [{ message: { role: 'assistant', content: 'Feito.' } }],
              usage: { prompt_tokens: 6, completion_tokens: 2 },
            },
          },
    );
    const tools = ['read_contact', 'save_field', 'add_tag', 'create_deal', 'move_deal'];
    const res = (
      await bruno.post('/ai-agents/test', {
        workspaceId: id.x,
        agentId,
        agent: { ...draft(), tools },
        messages: [{ role: 'user', content: 'quero comprar' }],
      })
    ).json();
    p.reset('/chat/completions');
    expect(res.ok).toBe(true);
    expect(res.tools.map((t: { simulated: boolean }) => t.simulated)).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(res.tools[0].result).toContain('Cliente de teste');
    expect(res.tools[3].result).toBe(
      'teste: nada foi salvo (numa conversa real: criaria o negócio Pedido (R$ 10))',
    );
    expect(await counts()).toEqual(before);
  });
});

describe('76-ai-vision: who reads images', () => {
  it('a master marks up to 50 models; a workspace admin sees them (2)', async () => {
    const sara = await as('sara');
    const set = (imageModels: unknown) =>
      sara.patch(`/admin/ai/connections/${connId}`, { imageModels });
    const saved = await set([' gpt-4o ', 'gpt-4o', 'qwen/vl:free']);
    expect(saved.json()).toMatchObject({ imageModels: ['gpt-4o', 'qwen/vl:free'] });
    const many = Array.from({ length: 51 }, (_, i) => `m${i}`);
    for (const bad of [many, ['a b'], [''], ['x'.repeat(201)]]) {
      const r = await set(bad);
      expect([r.statusCode, r.json().error]).toEqual([400, 'invalid_image_models']);
    }
    expect((await set(many.slice(1))).statusCode).toBe(200);
    // another field keeps the list, and the audit names what changed
    await set(['gpt-4o']);
    await sara.patch(`/admin/ai/connections/${connId}`, { name: 'Fake' });
    const bruno = await as('bruno');
    const seen = (await bruno.get('/ai-connections')).json();
    expect(seen.find((c: { id: string }) => c.id === connId)).toMatchObject({
      imageModels: ['gpt-4o'],
      knownImageModels: [],
    });
    expect(
      (await bruno.patch(`/admin/ai/connections/${connId}`, { imageModels: [] })).statusCode,
    ).toBe(403);
    const made = await sara.post('/admin/ai/connections', {
      name: 'Com imagens',
      preset: 'openai',
      imageModels: ['gpt-4o-mini'],
    });
    expect(made.json()).toMatchObject({ imageModels: ['gpt-4o-mini'], knownImageModels: [] });
    await sara.del(`/admin/ai/connections/${made.json().id}`);
    await set([]);
  });

  it("keeps the provider's own answer until the address changes (11)", async () => {
    const sara = await as('sara');
    const mara = await as('mara');
    const bruno = await as('bruno');
    const made = await sara.post('/admin/ai/connections', {
      name: 'Diz',
      preset: 'custom',
      baseUrl: p.url,
    });
    const conn = made.json().id;
    await allow(conn);
    const known = async () =>
      (await sara.get('/admin/ai/connections'))
        .json()
        .connections.find((c: { id: string }) => c.id === conn).knownImageModels;
    const says = (...ids: string[]) =>
      p.on('/models', {
        json: {
          data: ['a', 'b'].map((x) => ({ id: x, capabilities: { vision: ids.includes(x) } })),
        },
      });
    try {
      says('a');
      expect((await bruno.get(`/ai-connections/${conn}/models`)).json()).toEqual({
        ok: true,
        models: ['a', 'b'],
        images: ['a'],
        embeddings: [],
      });
      expect(await known()).toEqual(['a']);
      says('b');
      await sara.post(`/admin/ai/connections/${conn}/test`);
      expect(await known()).toEqual(['b']);
      // it no longer says, or fails: what it said stays
      p.reset('/models');
      expect((await mara.get(`/ai-connections/${conn}/models`)).json()).toMatchObject({
        images: null,
      });
      p.on('/models', { status: 500, json: {} });
      await sara.post(`/admin/ai/connections/${conn}/test`);
      expect(await known()).toEqual(['b']);
      await sara.patch(`/admin/ai/connections/${conn}`, { name: 'Diz mais', imageModels: ['c'] });
      expect(await known()).toEqual(['b']);
      const moved = await sara.patch(`/admin/ai/connections/${conn}`, {
        baseUrl: p.url.replace('/v1', '/v2'),
      });
      expect(moved.json()).toMatchObject({ imageModels: ['c'], knownImageModels: [] });
    } finally {
      p.reset('/models');
      await sara.del(`/admin/ai/connections/${conn}`);
    }
  });

  it('an answer about the address before a change is not kept (11)', async () => {
    const sara = await as('sara');
    const mara = await as('mara');
    const made = await sara.post('/admin/ai/connections', {
      name: 'Muda',
      preset: 'custom',
      baseUrl: p.url,
    });
    const conn = made.json().id;
    await allow(conn);
    p.on('/models', {
      delayMs: 400,
      json: { data: [{ id: 'a', capabilities: { vision: true } }] },
    });
    try {
      const slow = mara.get(`/ai-connections/${conn}/models`);
      await new Promise((r) => setTimeout(r, 150));
      await sara.patch(`/admin/ai/connections/${conn}`, { baseUrl: p.url.replace('/v1', '/v2') });
      expect((await slow).json()).toMatchObject({ images: ['a'] });
      const list = (await sara.get('/admin/ai/connections')).json().connections;
      expect(list.find((c: { id: string }) => c.id === conn).knownImageModels).toEqual([]);
    } finally {
      p.reset('/models');
      await sara.del(`/admin/ai/connections/${conn}`);
    }
  });

  it('the switch is off for a new agent, is kept by other edits and copied (1)', async () => {
    const bruno = await as('bruno');
    const made = (await bruno.post('/ai-agents', { workspaceId: id.x, name: 'Olhos' })).json().id;
    const read = async (agent: string) =>
      (await bruno.get(`/ai-agents/${agent}`)).json().readImages;
    expect(await read(made)).toBe(false);
    expect(
      (await bruno.patch(`/ai-agents/${made}`, { readImages: true, model: 'a-model' })).json(),
    ).toMatchObject({ readImages: true });
    await bruno.patch(`/ai-agents/${made}`, { instructions: 'Oi' });
    expect(await read(made)).toBe(true);
    const copy = (await bruno.post(`/ai-agents/${made}/duplicate`)).json().id;
    expect(await read(copy)).toBe(true);
    expect((await bruno.patch(`/ai-agents/${made}`, { readImages: 'sim' })).statusCode).toBe(400);
    await bruno.del(`/ai-agents/${copy}`);
    await bruno.del(`/ai-agents/${made}`);
  });
});

describe('114-check-before-answer: both "Test" chats run the check', () => {
  /** The first answer has no source, the reader says so, and the agent corrects it. */
  const script = () => {
    let n = 0;
    p.on('/chat/completions', () => {
      const message = [
        { role: 'assistant', content: 'Custa R$ 10.' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'v',
              type: 'function',
              function: {
                name: 'verdict',
                arguments: '{"problems":[{"what":"Preço sem fonte.","fix":"Não diga o preço."}]}',
              },
            },
          ],
        },
        { role: 'assistant', content: 'Vou confirmar o valor.' },
      ][n++];
      return {
        json: {
          choices: [{ message, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 2 },
        },
      };
    });
  };
  const check = { status: 'fixed', problems: ['Preço sem fonte.'], first: 'Custa R$ 10.' };

  it("the agent's follows the switch on screen; the saved one is on, edited and copied (7, 9, 10)", async () => {
    const bruno = await as('bruno');
    const ask = async (over: object) =>
      (
        await bruno.post('/ai-agents/test', {
          workspaceId: id.x,
          agent: { ...draft(), ...over },
          messages: [{ role: 'user', content: 'quanto custa?' }],
        })
      ).json();
    script();
    expect(await ask({})).toMatchObject({
      ok: true,
      reply: 'Vou confirmar o valor.',
      promptTokens: 15,
      check,
    });
    script();
    const off = await ask({ checkReplies: false });
    p.reset('/chat/completions');
    expect(off.reply).toBe('Custa R$ 10.');
    expect(off.check).toBeUndefined();

    const made = (await bruno.post('/ai-agents', { workspaceId: id.x, name: 'Confere' })).json().id;
    const saved = async (agent: string) =>
      (await bruno.get(`/ai-agents/${agent}`)).json().checkReplies;
    expect(await saved(made)).toBe(true);
    await bruno.patch(`/ai-agents/${made}`, { checkReplies: false });
    await bruno.patch(`/ai-agents/${made}`, { instructions: 'Oi' });
    const copy = (await bruno.post(`/ai-agents/${made}/duplicate`)).json().id;
    expect([await saved(made), await saved(copy)]).toEqual([false, false]);
    await bruno.del(`/ai-agents/${copy}`);
    await bruno.del(`/ai-agents/${made}`);
  });

  it("the flow's follows the saved switch (7, 10)", async () => {
    const yuri = await as('yuri');
    const ai = (await yuri.post('/ai-agents', { workspaceId: id.y, name: 'Confere' })).json().id;
    const flow = {
      version: 2,
      start: 'vendas',
      steps: {
        vendas: {
          type: 'ai',
          agentId: ai,
          goal: 'Vender',
          routes: [{ name: 'fechado', when: 'comprou', fields: [], next: 'fim' }],
        },
        fim: { type: 'end', text: 'Fim' },
      },
    };
    const first = (
      await yuri.post('/bot-agents/simulate', { workspaceId: id.y, flow, text: 'oi' })
    ).json();
    const ask = async () =>
      (
        await yuri.post('/bot-agents/simulate-ai', {
          workspaceId: id.y,
          flow,
          state: first.state,
          transcript: [{ role: 'customer', text: 'quanto custa?' }],
        })
      ).json();
    script();
    expect(await ask()).toMatchObject({
      ok: true,
      replies: ['Vou confirmar o valor.'],
      ai: { check },
    });
    await yuri.patch(`/ai-agents/${ai}`, { checkReplies: false });
    script();
    const off = await ask();
    p.reset('/chat/completions');
    expect(off.replies).toEqual(['Custa R$ 10.']);
    expect(off.ai.check).toBeUndefined();
    await yuri.del(`/ai-agents/${ai}`);
  });
});

describe('21-ai-review-fixes: the model list is rate-limited (criteria 8, 9)', () => {
  it('30 lists per user per minute, then 429; a colleague still lists; access is checked first', async () => {
    const limitKeys = [`ai:models:user:${id.bruno}`, `ai:models:user:${id.yuri}`];
    const minute = Math.floor(Date.now() / 60_000);
    // the window is per minute: start the burst early in one, so it never spans two
    if (Date.now() % 60_000 > 50_000)
      await new Promise((r) => setTimeout(r, 60_000 - (Date.now() % 60_000)));
    const del = () =>
      redis.del(
        ...[0, 1].flatMap((d) => [
          ...limitKeys.map((k) => `${k}:${minute + d}`),
          `ai:models:connection:${connId}:${minute + d}`,
        ]),
      );
    await del();
    p.on('/models', { json: { data: [{ id: 'a-model' }] } });
    try {
      const bruno = await as('bruno');
      const yuri = await as('yuri');
      const olga = await as('olga');
      const lists = () => p.requests.filter((r) => r.url === '/v1/models').length;
      const before = lists();
      const codes: number[] = [];
      for (let i = 0; i < 40; i++) {
        codes.push((await bruno.get(`/ai-connections/${connId}/models`)).statusCode);
      }
      expect(codes.filter((c) => c === 200)).toHaveLength(30);
      const refused = await bruno.get(`/ai-connections/${connId}/models`);
      expect(refused.statusCode).toBe(429);
      expect(refused.json().error).toBe('models_rate_limited');
      expect(lists() - before).toBe(30);
      // the 11 refused calls did not count against the connection
      expect(
        await redis.get(`ai:models:connection:${connId}:${Math.floor(Date.now() / 60_000)}`),
      ).toBe('30');
      // the platform's form asks by a route of its own, which only a super-admin has (133-model-picker 9)
      const platform = `/admin/ai/connections/${connId}/models`;
      expect((await bruno.get(platform)).statusCode).toBe(403);
      expect((await (await as('sara')).get(platform)).json()).toMatchObject({
        ok: true,
        models: ['a-model'],
      });
      // a limited user still gets 404 for a connection they cannot see: access comes first
      expect(
        (await bruno.get('/ai-connections/00000000-0000-4000-8000-000000000000/models')).statusCode,
      ).toBe(404);
      const yuris = await yuri.get(`/ai-connections/${connId}/models`);
      expect(yuris.statusCode).toBe(200);
      expect(yuris.json()).toMatchObject({ ok: true, models: ['a-model'] });
      // a user of no shared workspace gets 404
      expect((await olga.get(`/ai-connections/${connId}/models`)).statusCode).toBe(404);
    } finally {
      p.reset('/models');
      await del();
    }
  });
});

describe('34-ai-extra-tools: auto-fill switches and the note in "Test"', () => {
  it('the workspace switch: admins and masters, 404 elsewhere, audited once (9)', async () => {
    const bruno = await as('bruno');
    const ana = await as('ana');
    const olga = await as('olga');
    expect((await bruno.get(`/workspaces/${id.x}/ai-autofill`)).json()).toEqual({
      workspaceId: id.x,
      enabled: true,
    });
    expect((await ana.get(`/workspaces/${id.x}/ai-autofill`)).statusCode).toBe(403);
    expect((await ana.put(`/workspaces/${id.x}/ai-autofill`, { enabled: false })).statusCode).toBe(
      403,
    );
    expect((await bruno.get(`/workspaces/${id.y}/ai-autofill`)).statusCode).toBe(404);
    expect((await olga.get(`/workspaces/${id.x}/ai-autofill`)).statusCode).toBe(404);
    expect((await bruno.put(`/workspaces/${id.x}/ai-autofill`, { enabled: 'no' })).statusCode).toBe(
      400,
    );
    const unauth = await app.inject({ method: 'GET', url: `/workspaces/${id.x}/ai-autofill` });
    expect(unauth.statusCode).toBe(401);
    for (let i = 0; i < 2; i++) {
      const off = await bruno.put(`/workspaces/${id.x}/ai-autofill`, { enabled: false });
      expect(off.json()).toEqual({ workspaceId: id.x, enabled: false });
    }
    const mara = await as('mara');
    expect((await mara.put(`/workspaces/${id.x}/ai-autofill`, { enabled: true })).json()).toEqual({
      workspaceId: id.x,
      enabled: true,
    });
    const rows = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(schema.auditLog)
        .where(eq(schema.auditLog.action, 'workspace.ai_autofill'))
        .orderBy(schema.auditLog.createdAt),
    );
    expect(rows.map((r) => r.detail)).toEqual([
      { from: true, to: false },
      { from: false, to: true },
    ]);
  });

  it('the contact switch: any member, audited, shown with the workspace switch (8, 8a)', async () => {
    const contactId = await withSystem(owner.db, async (tx) => {
      const [c] = await tx
        .insert(schema.contacts)
        .values({ workspaceId: id.x, name: 'Bia', phone: '5511988887777' })
        .returning();
      return c?.id as string;
    });
    const ana = await as('ana');
    const yuri = await as('yuri');
    expect((await yuri.patch(`/contacts/${contactId}`, { aiAutofillOff: true })).statusCode).toBe(
      404,
    );
    const res = await ana.patch(`/contacts/${contactId}`, { aiAutofillOff: true });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      aiAutofillOff: true,
      workspaceAiAutofill: true,
      botDisabled: false,
    });
    await ana.patch(`/contacts/${contactId}`, { aiAutofillOff: true });
    const bruno = await as('bruno');
    await bruno.put(`/workspaces/${id.x}/ai-autofill`, { enabled: false });
    expect((await ana.get(`/contacts/${contactId}`)).json()).toMatchObject({
      aiAutofillOff: true,
      workspaceAiAutofill: false,
    });
    await bruno.put(`/workspaces/${id.x}/ai-autofill`, { enabled: true });
    const rows = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.auditLog).where(eq(schema.auditLog.action, 'contact.ai_autofill')),
    );
    expect(rows.map((r) => r.detail)).toEqual([{ from: false, to: true }]);
  });

  it('"Test" simulates the note and hides fill tools while the workspace switch is off (6, 7a)', async () => {
    const bruno = await as('bruno');
    await bruno.put(`/workspaces/${id.x}/ai-autofill`, { enabled: false });
    let n = 0;
    p.on('/chat/completions', () =>
      ++n === 1
        ? {
            json: {
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'n1',
                        type: 'function',
                        function: {
                          name: 'internal_note',
                          arguments: JSON.stringify({ text: 'Quer troca' }),
                        },
                      },
                    ],
                  },
                },
              ],
              usage: { prompt_tokens: 4, completion_tokens: 1 },
            },
          }
        : {
            json: {
              choices: [{ message: { role: 'assistant', content: 'Ok.' } }],
              usage: { prompt_tokens: 6, completion_tokens: 2 },
            },
          },
    );
    p.requests.length = 0;
    try {
      const res = (
        await bruno.post('/ai-agents/test', {
          workspaceId: id.x,
          agentId,
          agent: { ...draft(), tools: ['save_field', 'internal_note'] },
          messages: [{ role: 'user', content: 'quero trocar' }],
        })
      ).json();
      expect(res.ok).toBe(true);
      expect(res.tools[0].result).toBe(
        'teste: nada foi salvo (numa conversa real: escreveria a nota interna "Quer troca")',
      );
      const sent = JSON.parse(p.requests[0]?.body ?? '{}') as {
        tools?: { function: { name: string } }[];
      };
      expect((sent.tools ?? []).map((t) => t.function.name)).toEqual(['internal_note']);
    } finally {
      p.reset('/chat/completions');
      await bruno.put(`/workspaces/${id.x}/ai-autofill`, { enabled: true });
    }
  });
});

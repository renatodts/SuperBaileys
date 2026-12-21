import type { Flow } from '@superbaileys/bot-engine';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AiActor } from '../src/ai.js';
import { createAgent, updateAgent } from '../src/bot-agents.js';
import { createDb, type DbHandle } from '../src/client.js';
import {
  cleanHost,
  createHttpCredential,
  deleteHttpCredential,
  HTTP_CIPHER_INFO,
  HTTP_CREDENTIALS_PER_COMPANY,
  type HttpCredentialInput,
  listHttpCredentials,
  openCredential,
  updateHttpCredential,
} from '../src/http-credentials.js';
import type { Actor } from '../src/inbox.js';
import { findRlsGaps } from '../src/rls-coverage.js';
import { agencies, auditLog, companies, httpCredentials, users } from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 51-http-integrations S1: the vault against Postgres with RLS (criteria 1-5, 9, 36).

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cipher = createSecretCipher('x'.repeat(40), HTTP_CIPHER_INFO);
const id = { agency: '', x: '', y: '', other: '', z: '', user: '' };
/** Admin of X and Y. */
let admin: AiActor & Actor;
let agent: AiActor & Actor;

const inAgency = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x, id.y] }, fn);

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 6 });
  await withSystem(owner.db, async (tx) => {
    const [a, b] = await tx
      .insert(agencies)
      .values([
        { name: 'A', slug: 'a' },
        { name: 'B', slug: 'b' },
      ])
      .returning();
    const [x, y, z] = await tx
      .insert(companies)
      .values([
        { agencyId: a?.id as string, name: 'X' },
        { agencyId: a?.id as string, name: 'Y' },
        { agencyId: b?.id as string, name: 'Z' },
      ])
      .returning();
    const [u] = await tx
      .insert(users)
      .values({ name: 'Ana', email: 'ana@x.test', passwordHash: 'x' })
      .returning();
    Object.assign(id, {
      agency: a?.id,
      other: b?.id,
      x: x?.id,
      y: y?.id,
      z: z?.id,
      user: u?.id,
    });
  });
  const base = { id: id.user, name: 'Ana', agencyId: id.agency, isMaster: false };
  admin = { ...base, roleIn: (c: string) => (c === id.x || c === id.y ? 'admin' : null) };
  agent = { ...base, roleIn: (c: string) => (c === id.x ? 'agent' : null) };
});
afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const bearer = (name: string, over: Partial<HttpCredentialInput> = {}): HttpCredentialInput => ({
  name,
  kind: 'bearer',
  host: 'api.loja.com',
  secret: { value: 'segredo-muito-longo' },
  ...over,
});
const create = (input: HttpCredentialInput, company = id.x, who = admin) =>
  inAgency((tx) => createHttpCredential(tx, who, cipher, company, input));
const update = (cid: string, input: HttpCredentialInput, who = admin) =>
  inAgency((tx) => updateHttpCredential(tx, who, cipher, cid, input));
const rowOf = async (cid: string) => {
  const [r] = await withSystem(owner.db, (tx) =>
    tx.select().from(httpCredentials).where(eq(httpCredentials.id, cid)),
  );
  if (!r) throw new Error('gone');
  return r;
};
const flowWith = (credentialId: string, url = 'https://api.loja.com/a'): Flow => ({
  version: 2,
  start: 'h',
  steps: { h: { type: 'http', method: 'GET', url, credentialId } },
});

describe('the vault', () => {
  it('seals the secret and never lists it (2)', async () => {
    const c = await create(bearer('Loja'));
    expect(c).toEqual({
      id: c.id,
      name: 'Loja',
      kind: 'bearer',
      host: 'api.loja.com',
      headerName: null,
      flows: [],
    });
    const row = await rowOf(c.id);
    expect(row.secret.toString('latin1')).not.toContain('segredo');
    expect(openCredential(cipher, row)).toMatchObject({
      name: 'Authorization',
      value: 'Bearer segredo-muito-longo',
    });
    // sealed for its own row: a copied secret does not open elsewhere
    const d = await create(bearer('Outra'));
    const other = await rowOf(d.id);
    expect(() => openCredential(cipher, { ...other, secret: row.secret })).toThrow();
    const listed = await inAgency((tx) => listHttpCredentials(tx, admin, id.x));
    expect(JSON.stringify(listed)).not.toMatch(/segredo|secret/);
  });

  it('builds each type of credential (2)', async () => {
    const k = await create(
      bearer('Chave', { kind: 'header', headerName: 'X-Api-Key', secret: { value: 'abc12345' } }),
    );
    expect(openCredential(cipher, await rowOf(k.id))).toMatchObject({
      name: 'X-Api-Key',
      value: 'abc12345',
    });
    const b = await create(
      bearer('Senha', { kind: 'basic', secret: { username: 'loja', password: 'p@ss1234' } }),
    );
    const pair = Buffer.from('loja:p@ss1234').toString('base64');
    const open = openCredential(cipher, await rowOf(b.id));
    expect(open).toMatchObject({ name: 'Authorization', value: `Basic ${pair}` });
    expect(open.mask).toEqual(expect.arrayContaining(['loja', 'p@ss1234', pair]));
  });

  it('cleans the site and refuses what is not one', () => {
    expect(cleanHost(' https://API.Loja.com/v1/pedidos ')).toBe('api.loja.com');
    expect(cleanHost('http://api.loja.com/')).toBe('api.loja.com');
    expect(cleanHost('api.loja.com:443')).toBe('api.loja.com');
    expect(cleanHost('api.loja.com:8443')).toBe('api.loja.com:8443');
    for (const h of ['', 'a b', 'https://u:p@loja.com', 'ftp://loja.com', '{{x}}.com']) {
      expect(() => cleanHost(h)).toThrow(expect.objectContaining({ code: 'invalid_credential' }));
    }
  });

  it('refuses bad fields and a name in use, also when two arrive together (2)', async () => {
    await expect(create(bearer(''))).rejects.toMatchObject({ code: 'invalid_credential' });
    await expect(
      create(bearer('H', { kind: 'header', headerName: 'Cookie' })),
    ).rejects.toMatchObject({ detail: { field: 'headerName' } });
    await expect(create(bearer('Q', { secret: { value: 'a\nb' } }))).rejects.toMatchObject({
      detail: { field: 'secret' },
    });
    // an answer could not be masked of a shorter one
    await expect(create(bearer('C', { secret: { value: 'abc' } }))).rejects.toMatchObject({
      detail: { field: 'secret' },
    });
    await expect(create(bearer('S', { secret: undefined }))).rejects.toMatchObject({
      code: 'secret_required',
    });
    const r = await Promise.allSettled([create(bearer('Dupla')), create(bearer('DUPLA'))]);
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    // two renames to one name, and a rename against a create
    const [a, b] = [await create(bearer('Um')), await create(bearer('Dois'))];
    const rename = (c: { id: string }) => update(c.id, bearer('Mesmo', { secret: undefined }));
    const both = await Promise.allSettled([rename(a), rename(b), create(bearer('mesmo'))]);
    expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    for (const x of both) {
      if (x.status === 'rejected') expect(x.reason).toMatchObject({ code: 'name_taken' });
    }
    // the same name is free in another company
    await create(bearer('Dupla'), id.y);
  });

  it('keeps the secret on a blank edit, unless the type or the site changes (3)', async () => {
    const c = await create(bearer('Editar'));
    const { secret: _, ...blank } = bearer('Editada');
    expect(await update(c.id, blank)).toMatchObject({ name: 'Editada' });
    expect(openCredential(cipher, await rowOf(c.id)).value).toBe('Bearer segredo-muito-longo');
    for (const over of [{ host: 'mau.com' }, { kind: 'header' as const, headerName: 'X-K' }]) {
      await expect(update(c.id, { ...blank, ...over })).rejects.toMatchObject({
        code: 'secret_required',
      });
    }
    expect((await rowOf(c.id)).host).toBe('api.loja.com');
    await update(c.id, { ...blank, host: 'novo.com', secret: { value: 'outro-segredo' } });
    expect(openCredential(cipher, await rowOf(c.id)).value).toBe('Bearer outro-segredo');
  });

  it('a credential a flow uses cannot be deleted nor change site (4)', async () => {
    const c = await create(bearer('Em uso'));
    const f = await inAgency((tx) => createAgent(tx, admin, { companyId: id.x, name: 'Pedidos' }));
    await inAgency((tx) => updateAgent(tx, admin, f.id, { flow: flowWith(c.id) }));
    const used = { status: 409, code: 'credential_in_use', detail: { flows: ['Pedidos'] } };
    await expect(inAgency((tx) => deleteHttpCredential(tx, admin, c.id))).rejects.toMatchObject(
      used,
    );
    await expect(update(c.id, bearer('Em uso', { host: 'mau.com' }))).rejects.toMatchObject(used);
    await update(c.id, bearer('Em uso', { secret: { value: 'trocado-ok' } }));
    const listed = await inAgency((tx) => listHttpCredentials(tx, admin, id.x));
    expect(listed.find((x) => x.id === c.id)?.flows).toEqual(['Pedidos']);
    // a flow takes only the company's credentials, on their own site (9)
    const refused = async (flow: Flow) =>
      inAgency((tx) => updateAgent(tx, admin, f.id, { flow })).then(
        () => null,
        (e) => e.detail.problems,
      );
    const ofY = await create(bearer('Da Y'), id.y);
    expect(await refused(flowWith(ofY.id))).toEqual([{ stepId: 'h', code: 'missing_credential' }]);
    expect(await refused(flowWith(c.id, 'https://mau.com/'))).toEqual([
      { stepId: 'h', code: 'credential_host' },
    ]);
  });

  it('only admins of the company; other companies and agencies see nothing (1)', async () => {
    const c = await create(bearer('Privada'));
    await expect(create(bearer('N'), id.x, agent)).rejects.toMatchObject({ status: 403 });
    await expect(inAgency((tx) => listHttpCredentials(tx, agent, id.x))).rejects.toMatchObject({
      status: 403,
    });
    await expect(update(c.id, bearer('N'), agent)).rejects.toMatchObject({ status: 403 });
    const other = await withTenant(app.db, { agencyId: id.other, companyIds: [id.z] }, (tx) =>
      tx.select().from(httpCredentials),
    );
    expect(other).toEqual([]);
    expect(await findRlsGaps(owner.sql)).toEqual([]);
  });

  it('audits names and parts, never a value (5)', async () => {
    const rows = await withSystem(owner.db, (tx) =>
      tx.select().from(auditLog).where(eq(auditLog.targetType, 'http_credential')),
    );
    expect(new Set(rows.map((r) => r.action))).toEqual(
      new Set(['http_credential.create', 'http_credential.update']),
    );
    expect(JSON.stringify(rows)).not.toMatch(/segredo-|trocado|p@ss|abc12345/);
    expect(rows.some((r) => (r.detail as { changed?: string[] }).changed?.includes('secret'))).toBe(
      true,
    );
  });

  it('stops at the limit of the company (2)', async () => {
    const n = (await inAgency((tx) => listHttpCredentials(tx, admin, id.y))).length;
    for (let i = n; i < HTTP_CREDENTIALS_PER_COMPANY; i++) await create(bearer(`c${i}`), id.y);
    await expect(create(bearer('demais'), id.y)).rejects.toMatchObject({
      code: 'too_many_credentials',
    });
  });
});

import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AiActor } from '../src/ai.js';
import {
  agentMcpPicks,
  agentMcpView,
  checkAgentMcp,
  companyDiscoveryTarget,
  createGlobalMcp,
  createMcpServer,
  deleteGlobalMcp,
  deleteMcpServer,
  getHidden,
  globalDiscoveryTarget,
  listGlobalMcp,
  listMcpServers,
  type McpPick,
  mcpCallTarget,
  mcpSetup,
  mergeHeaders,
  readHidden,
  recordMcpStatus,
  saveDiscovery,
  setAgentMcp,
  setHidden,
  updateGlobalMcp,
  updateMcpServer,
} from '../src/ai-mcp.js';
import { deleteGlobalSkill, listSkills } from '../src/ai-skills.js';
import { getHiddenTools, readAiSettings, toolCatalog, toolSetup } from '../src/ai-tools.js';
import { createDb, type DbHandle } from '../src/client.js';
import {
  agencies,
  aiAgentMcpTools,
  aiAgents,
  aiConnections,
  aiGlobalMcpServers,
  aiGlobalSkills,
  auditLog,
  companies,
  type McpToolRow,
  mcpServers,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 35-mcp-servers S1-S3 rules against Postgres with RLS: servers, headers, discovery state, picks,
// hidden global items and one turn's offered tools.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cipher = createSecretCipher('x'.repeat(40), 'mcp_servers/v1');
const rules = { privateHosts: ['litellm'] };
const id = { agency: '', other: '', x: '', y: '', z: '', agentX: '', agentY: '', globalSkill: '' };

const actor = (
  over: Partial<AiActor> & { roles?: Record<string, 'admin' | 'agent'> },
): AiActor => ({
  id: null as unknown as string,
  name: 'Ana',
  agencyId: id.agency,
  isMaster: false,
  roleIn: (c) => over.roles?.[c] ?? null,
  ...over,
});
const adminX = () => actor({ roles: { [id.x]: 'admin' } });
const master = () => actor({ isMaster: true, roles: { [id.x]: 'admin', [id.y]: 'admin' } });

const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);
const inAgency = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x, id.y] }, fn);
const sys = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);

const tool = (name: string, extra: Partial<McpToolRow> = {}): McpToolRow => ({
  name,
  title: null,
  description: `faz ${name}`,
  inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
  readOnly: false,
  ...extra,
});

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await sys(async (tx) => {
    const [a, b] = await tx
      .insert(agencies)
      .values([
        { name: 'A', slug: 'a' },
        { name: 'B', slug: 'b' },
      ])
      .returning();
    id.agency = a?.id as string;
    id.other = b?.id as string;
    const [x, y, z] = await tx
      .insert(companies)
      .values([
        { agencyId: id.agency, name: 'X' },
        { agencyId: id.agency, name: 'Y' },
        { agencyId: id.other, name: 'Z' },
      ])
      .returning();
    id.x = x?.id as string;
    id.y = y?.id as string;
    id.z = z?.id as string;
    const [conn] = await tx
      .insert(aiConnections)
      .values({
        agencyId: id.agency,
        name: 'C',
        preset: 'openai',
        baseUrl: 'https://api.openai.com/v1',
      })
      .returning();
    const [ax, ay] = await tx
      .insert(aiAgents)
      .values([
        { agencyId: id.agency, companyId: id.x, name: 'Vendas', connectionId: conn?.id as string },
        { agencyId: id.agency, companyId: id.y, name: 'Outro', connectionId: conn?.id as string },
      ])
      .returning();
    id.agentX = ax?.id as string;
    id.agentY = ay?.id as string;
    const [gs] = await tx
      .insert(aiGlobalSkills)
      .values({ name: 'Global', when: 'sempre', content: 'x' })
      .returning();
    id.globalSkill = gs?.id as string;
  });
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const input = (over: Record<string, unknown> = {}) => ({
  companyId: id.x,
  name: 'Estoque',
  url: 'https://mcp.loja.com/mcp',
  headers: [{ name: 'Authorization', value: 'Bearer abc-secret-wxyz' }],
  ...over,
});

describe('company servers (criteria 1-3, 6, 7, 10, 10a)', () => {
  it('creates a server with encrypted headers and shows only the hint', async () => {
    const item = await inX((tx) => createMcpServer(tx, adminX(), cipher, rules, input()));
    expect(item.headers).toEqual([{ name: 'Authorization', hint: 'wxyz' }]);
    expect(JSON.stringify(item)).not.toContain('abc-secret');
    const [row] = await sys((tx) => tx.select().from(mcpServers).where(eq(mcpServers.id, item.id)));
    expect(row?.headers?.toString('utf8') ?? '').not.toContain('abc-secret');
    const audits = await sys((tx) =>
      tx.select().from(auditLog).where(eq(auditLog.targetId, item.id)),
    );
    expect(audits[0]?.action).toBe('mcp_server.create');
    expect(JSON.stringify(audits[0]?.detail)).not.toContain('abc-secret');
    const target = await inX((tx) => companyDiscoveryTarget(tx, adminX(), cipher, item.id));
    expect(target).toMatchObject({
      headers: [{ name: 'Authorization', value: 'Bearer abc-secret-wxyz' }],
    });
    await inX((tx) => deleteMcpServer(tx, adminX(), item.id));
  });

  it('refuses bad names, URLs and headers', async () => {
    const code = async (over: Record<string, unknown>) =>
      inX((tx) => createMcpServer(tx, adminX(), cipher, rules, input(over))).then(
        () => 'ok',
        (e: { code: string }) => e.code,
      );
    expect(await code({ url: 'http://mcp.loja.com/mcp' })).toBe('invalid_url');
    expect(await code({ url: 'https://10.0.0.5/mcp' })).toBe('blocked_url');
    expect(await code({ url: 'https://litellm/mcp' })).toBe('blocked_url');
    expect(await code({ name: '' })).toBe('invalid_mcp');
    expect(await code({ name: 'x'.repeat(61) })).toBe('invalid_mcp');
    expect(await code({ headers: [{ name: 'Host', value: 'x' }] })).toBe('invalid_mcp');
    expect(await code({ headers: [{ name: 'Mcp-Session-Id', value: 'x' }] })).toBe('invalid_mcp');
    expect(await code({ headers: [{ name: 'Bad Header', value: 'x' }] })).toBe('invalid_mcp');
    expect(await code({ headers: [{ name: 'X-A', value: 'a\nb' }] })).toBe('invalid_mcp');
    expect(
      await code({
        headers: Array.from({ length: 6 }, (_, i) => ({ name: `X-${i}`, value: 'v' })),
      }),
    ).toBe('invalid_mcp');
    expect(
      await code({
        headers: [
          { name: 'X-A', value: 'a' },
          { name: 'x-a', value: 'b' },
        ],
      }),
    ).toBe('invalid_mcp');
  });

  it('allows 20 servers per company and unique names (case ignored)', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) {
      ids.push(
        (await inX((tx) => createMcpServer(tx, adminX(), cipher, rules, input({ name: `S${i}` }))))
          .id,
      );
    }
    await expect(
      inX((tx) => createMcpServer(tx, adminX(), cipher, rules, input({ name: 'S20' }))),
    ).rejects.toMatchObject({ code: 'mcp_limit' });
    await inX((tx) => deleteMcpServer(tx, adminX(), ids.pop() as string));
    await expect(
      inX((tx) => createMcpServer(tx, adminX(), cipher, rules, input({ name: 's0' }))),
    ).rejects.toMatchObject({ code: 'name_taken', status: 409 });
    for (const x of ids) await inX((tx) => deleteMcpServer(tx, adminX(), x));
  });

  it('only admins of the company and masters manage it; others get 403 or 404', async () => {
    const att = actor({ roles: { [id.x]: 'agent' } });
    await expect(inX((tx) => listMcpServers(tx, att, id.x))).rejects.toMatchObject({ status: 403 });
    const item = await inX((tx) =>
      createMcpServer(tx, adminX(), cipher, rules, input({ name: 'Iso' })),
    );
    // an admin of Y sees nothing of X's server (RLS: the row is not visible)
    const adminY = actor({ roles: { [id.y]: 'admin' } });
    await expect(
      withTenant(app.db, { agencyId: id.agency, companyIds: [id.y] }, (tx) =>
        updateMcpServer(tx, adminY, cipher, rules, item.id, { name: 'N' }),
      ),
    ).rejects.toMatchObject({ status: 404 });
    // another agency's master
    const otherMaster = actor({ agencyId: id.other, isMaster: true, roles: { [id.z]: 'admin' } });
    await expect(
      withTenant(app.db, { agencyId: id.other, companyIds: [id.z] }, (tx) =>
        deleteMcpServer(tx, otherMaster, item.id),
      ),
    ).rejects.toMatchObject({ status: 404 });
    const list = await inAgency((tx) => listMcpServers(tx, master(), id.x));
    expect(list.items.map((i) => i.name)).toContain('Iso');
    await inX((tx) => deleteMcpServer(tx, adminX(), item.id));
  });

  it('keeps a header sent without a value, removes one left out, drops all on a new origin', async () => {
    const item = await inX((tx) =>
      createMcpServer(
        tx,
        adminX(),
        cipher,
        rules,
        input({
          name: 'Edit',
          headers: [
            { name: 'Authorization', value: 'Bearer abc-secret-wxyz' },
            { name: 'X-Tenant', value: 'loja-1' },
          ],
        }),
      ),
    );
    const t = (sid: string) => inX((tx) => companyDiscoveryTarget(tx, adminX(), cipher, sid));
    // same origin, other path, no values: kept
    let r = await inX((tx) =>
      updateMcpServer(tx, adminX(), cipher, rules, item.id, { url: 'https://mcp.loja.com/b' }),
    );
    expect(r.headersDropped).toEqual([]);
    expect(r.rediscover).toBe(true);
    expect(r.item.status).toBe('never');
    expect((await t(item.id)) as { headers: unknown[] }).toMatchObject({
      headers: [{ value: 'Bearer abc-secret-wxyz' }, { value: 'loja-1' }],
    });
    // only Authorization kept (no value), X-Tenant left out
    r = await inX((tx) =>
      updateMcpServer(tx, adminX(), cipher, rules, item.id, {
        headers: [{ name: 'Authorization' }],
      }),
    );
    expect(r.item.headers).toEqual([{ name: 'Authorization', hint: 'wxyz' }]);
    // a new host with no values: the key never travels there (criterion 10a)
    r = await inX((tx) =>
      updateMcpServer(tx, adminX(), cipher, rules, item.id, { url: 'https://outro.com/mcp' }),
    );
    expect(r.headersDropped).toEqual(['Authorization']);
    expect(r.item.headers).toEqual([]);
    expect((await t(item.id)) as { headers: unknown[] }).toMatchObject({ headers: [] });
    // a new host with a new value: stored
    r = await inX((tx) =>
      updateMcpServer(tx, adminX(), cipher, rules, item.id, {
        url: 'https://mais.com/mcp',
        headers: [{ name: 'Authorization', value: 'Bearer novo-1234' }],
      }),
    );
    expect(r.headersDropped).toEqual([]);
    expect(r.item.headers).toEqual([{ name: 'Authorization', hint: '1234' }]);
    // a name change alone does not ask for a discovery
    r = await inX((tx) =>
      updateMcpServer(tx, adminX(), cipher, rules, item.id, { name: 'Edit 2' }),
    );
    expect(r.rediscover).toBe(false);
    await inX((tx) => deleteMcpServer(tx, adminX(), item.id));
  });

  it('mergeHeaders: a header without a value needs a stored one', () => {
    expect(() => mergeHeaders([{ name: 'X-A' }], [], false)).toThrow();
  });
});

describe('discovery state (criteria 5, 8, 11a)', () => {
  it('stores tools and ok, keeps tools on a failure, ignores a result for an edited row', async () => {
    const item = await inX((tx) =>
      createMcpServer(tx, adminX(), cipher, rules, input({ name: 'Disc' })),
    );
    const target = (await inX((tx) => companyDiscoveryTarget(tx, adminX(), cipher, item.id))) as {
      version: string;
    };
    await inX((tx) =>
      saveDiscovery(tx, 'company', item.id, target.version, { tools: [tool('a')] }),
    );
    let [row] = await sys((tx) => tx.select().from(mcpServers).where(eq(mcpServers.id, item.id)));
    expect(row?.status).toBe('ok');
    expect(row?.tools.map((x) => x.name)).toEqual(['a']);
    await inX((tx) =>
      saveDiscovery(tx, 'company', item.id, target.version, { code: 'mcp_timeout' }),
    );
    [row] = await sys((tx) => tx.select().from(mcpServers).where(eq(mcpServers.id, item.id)));
    expect(row?.status).toBe('mcp_timeout');
    expect(row?.tools.map((x) => x.name)).toEqual(['a']);
    // edited meanwhile: the old result is dropped
    await new Promise((r) => setTimeout(r, 5));
    await inX((tx) =>
      updateMcpServer(tx, adminX(), cipher, rules, item.id, { url: 'https://mcp.loja.com/z' }),
    );
    await inX((tx) =>
      saveDiscovery(tx, 'company', item.id, target.version, { tools: [tool('b')] }),
    );
    [row] = await sys((tx) => tx.select().from(mcpServers).where(eq(mcpServers.id, item.id)));
    expect(row?.status).toBe('never');
    expect(row?.tools.map((x) => x.name)).toEqual(['a']);
    // a success does not clear `never`: only a discovery does (PO Q11, review 5)
    await inX((tx) => recordMcpStatus(tx, item.id, 'ok'));
    [row] = await sys((tx) => tx.select().from(mcpServers).where(eq(mcpServers.id, item.id)));
    expect(row?.status).toBe('never');
    // a turn's failure, then a success brings it back (PO condition 2)
    await inX((tx) => recordMcpStatus(tx, item.id, 'mcp_unreachable'));
    [row] = await sys((tx) => tx.select().from(mcpServers).where(eq(mcpServers.id, item.id)));
    expect(row?.status).toBe('mcp_unreachable');
    await inX((tx) => recordMcpStatus(tx, item.id, 'ok'));
    [row] = await sys((tx) => tx.select().from(mcpServers).where(eq(mcpServers.id, item.id)));
    expect(row?.status).toBe('ok');
    const at = row?.statusAt?.getTime();
    await new Promise((r) => setTimeout(r, 5));
    await inX((tx) => recordMcpStatus(tx, item.id, 'ok'));
    [row] = await sys((tx) => tx.select().from(mcpServers).where(eq(mcpServers.id, item.id)));
    expect(row?.statusAt?.getTime()).toBe(at); // no write when already ok
    await inX((tx) => deleteMcpServer(tx, adminX(), item.id));
  });

  it('marks long names and unusable schemas as not tickable (criterion 11)', async () => {
    const item = await inX((tx) =>
      createMcpServer(tx, adminX(), cipher, rules, input({ name: 'Marks' })),
    );
    await inX((tx) =>
      saveDiscovery(tx, 'company', item.id, null, {
        tools: [tool('ok'), tool('x'.repeat(60)), tool('bad', { unusable: 'schema' })],
      }),
    );
    const list = await inX((tx) => listMcpServers(tx, adminX(), id.x));
    const tools = list.items.find((i) => i.id === item.id)?.tools ?? [];
    expect(tools.map((t) => t.usable)).toEqual([true, false, false]);
    expect(tools[1]?.reasonCode).toBe('name');
    await inX((tx) => deleteMcpServer(tx, adminX(), item.id));
  });
});

describe('global servers and hiding (criteria 23-29)', () => {
  const sa = { id: null, name: 'Sara' };

  it('creates global servers with AI_PRIVATE_HOSTS allowed, daily limit, no values in audit', async () => {
    const g = await sys((tx) =>
      createGlobalMcp(tx, sa, cipher, rules, {
        name: 'Interno',
        url: 'http://litellm:4000/mcp',
        headers: [{ name: 'X-Key', value: 'global-key-9876' }],
      }),
    );
    expect(g).toMatchObject({ url: 'http://litellm:4000/mcp', dailyPerCompany: 200 });
    await expect(
      sys((tx) =>
        createGlobalMcp(tx, sa, cipher, rules, {
          name: 'Bad',
          url: 'http://mcp.x.com/mcp',
          headers: [],
        }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_url' });
    await expect(
      sys((tx) =>
        createGlobalMcp(tx, sa, cipher, rules, {
          name: 'Bad2',
          url: 'https://mcp.x.com/mcp',
          headers: [],
          dailyPerCompany: -1,
        }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_mcp' });
    const r = await sys((tx) =>
      updateGlobalMcp(tx, sa, cipher, rules, g.id, { dailyPerCompany: 0 }),
    );
    expect(r.item.dailyPerCompany).toBe(0);
    const target = await sys((tx) => globalDiscoveryTarget(tx, cipher, g.id));
    expect(target).toMatchObject({ headers: [{ value: 'global-key-9876' }] });
    expect((await sys((tx) => listGlobalMcp(tx))).map((x) => x.name)).toEqual(['Interno']);
    // the runtime role cannot write it
    await expect(
      inX((tx) =>
        tx.update(aiGlobalMcpServers).set({ name: 'x' }).where(eq(aiGlobalMcpServers.id, g.id)),
      ),
    ).rejects.toThrow();
    await sys((tx) => deleteGlobalMcp(tx, sa, g.id));
  });

  it('companies see a global without its URL or headers; masters hide and show it', async () => {
    const g = await sys((tx) =>
      createGlobalMcp(tx, sa, cipher, rules, {
        name: 'Agenda',
        url: 'https://agenda.example.com/mcp',
        headers: [{ name: 'X-Key', value: 'gk-1111' }],
      }),
    );
    let list = await inX((tx) => listMcpServers(tx, adminX(), id.x));
    const seen = list.globals.find((x) => x.id === g.id);
    expect(seen).toBeDefined();
    expect(seen?.url).toBeUndefined();
    expect(seen?.headers).toBeUndefined();
    // only masters change what is hidden
    await expect(
      inX((tx) => setHidden(tx, adminX(), { mcp: [g.id], skills: [], tools: [] })),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      inAgency((tx) => setHidden(tx, master(), { mcp: [randomUUID()], skills: [], tools: [] })),
    ).rejects.toMatchObject({ code: 'invalid_hidden' });
    await expect(
      inAgency((tx) => setHidden(tx, master(), { mcp: [], skills: [], tools: ['read_contact'] })),
    ).rejects.toMatchObject({ code: 'invalid_hidden' });
    const hidden = await inAgency((tx) =>
      setHidden(tx, master(), { mcp: [g.id], skills: [id.globalSkill], tools: ['search_web'] }),
    );
    expect(hidden).toEqual({ mcp: [g.id], skills: [id.globalSkill], tools: ['search_web'] });
    expect(await inAgency((tx) => getHidden(tx, master()))).toEqual(hidden);
    const tools = await inAgency((tx) => getHiddenTools(tx, master()));
    expect(tools.find((t) => t.id === 'search_web')?.hidden).toBe(true);
    expect(tools.find((t) => t.id === 'calculator')).toMatchObject({ hidden: false });
    expect(tools.find((t) => t.id === 'calculator')?.reason).toBeUndefined();
    expect(tools.some((t) => t.id === 'read_contact')).toBe(false);
    list = await inX((tx) => listMcpServers(tx, adminX(), id.x));
    expect(list.globals.find((x) => x.id === g.id)).toBeUndefined();
    const mList = await inAgency((tx) => listMcpServers(tx, master(), id.x));
    expect(mList.globals.find((x) => x.id === g.id)?.hidden).toBe(true);
    // another agency is not affected
    const other = await withTenant(app.db, { agencyId: id.other, companyIds: [id.z] }, (tx) =>
      readHidden(tx, id.other),
    );
    expect(other.mcp.size).toBe(0);
    await inAgency((tx) => setHidden(tx, master(), { mcp: [], skills: [], tools: [] }));
    await sys((tx) => deleteGlobalMcp(tx, sa, g.id));
  });
});

describe('agent picks and a turn (criteria 12, 13, 25, 27)', () => {
  it('checks, stores and offers picks; hides and gone tools are not offered', async () => {
    const s = await inX((tx) =>
      createMcpServer(tx, adminX(), cipher, rules, input({ name: 'Loja' })),
    );
    await inX((tx) =>
      saveDiscovery(tx, 'company', s.id, null, {
        tools: [
          tool('consultar', { readOnly: true, title: 'Consultar estoque' }),
          tool('reservar'),
        ],
      }),
    );
    const g = await sys((tx) =>
      createGlobalMcp(tx, { id: null, name: 'S' }, cipher, rules, {
        name: 'Global',
        url: 'https://g.example.com/mcp',
        headers: [],
      }),
    );
    await sys((tx) => saveDiscovery(tx, 'global', g.id, null, { tools: [tool('buscar')] }));
    const agent = { id: id.agentX, agencyId: id.agency, companyId: id.x };
    const picks: McpPick[] = [
      { serverId: s.id, global: false, tool: 'consultar' },
      { serverId: s.id, global: false, tool: 'reservar' },
      { serverId: g.id, global: true, tool: 'buscar' },
    ];
    const bad = (p: McpPick[]) =>
      inX((tx) => checkAgentMcp(tx, agent, p)).then(
        () => 'ok',
        (e: { code: string }) => e.code,
      );
    expect(await bad(picks)).toBe('ok');
    expect(await bad([{ serverId: s.id, global: false, tool: 'nao_existe' }])).toBe(
      'invalid_mcp_tools',
    );
    expect(await bad([picks[0] as McpPick, picks[0] as McpPick])).toBe('invalid_mcp_tools');
    expect(await bad([{ serverId: s.id, global: true, tool: 'consultar' }])).toBe(
      'invalid_mcp_tools',
    );
    expect(
      await bad(
        Array.from({ length: 31 }, (_, i) => ({ serverId: s.id, global: false, tool: `t${i}` })),
      ),
    ).toBe('invalid_mcp_tools');
    // a server of another company of the same agency
    const agentY = { id: id.agentY, agencyId: id.agency, companyId: id.y };
    expect(
      await inAgency((tx) => checkAgentMcp(tx, agentY, [picks[0] as McpPick])).catch((e) => e.code),
    ).toBe('invalid_mcp_tools');
    await inX((tx) => setAgentMcp(tx, agent, picks));
    expect(await inX((tx) => agentMcpPicks(tx, id.agentX))).toEqual(
      // a new pick runs its writes after the reply leaves (56-bot-reevaluate, PO Q1)
      picks.map((p) => ({ ...p, runMode: 'after_send' })),
    );

    let setup = await inX((tx) => mcpSetup(tx, agent, picks));
    expect(setup.entries.map((e) => e.tool)).toEqual(['consultar', 'reservar', 'buscar']);
    const first = setup.entries[0];
    expect(first?.modelName).toBe(`mcp_${s.id.replace(/-/g, '').slice(0, 6)}_consultar`);
    expect(first?.label).toBe('MCP Loja: Consultar estoque');
    expect(first?.readOnly).toBe(true);
    expect(setup.entries[2]?.modelName.startsWith('mcp_g')).toBe(true);
    expect(setup.entries[2]?.dailyPerCompany).toBe(200);
    expect(setup.specs[0]?.description.startsWith('[MCP Loja] ')).toBe(true);
    const target = await inX((tx) => mcpCallTarget(tx, cipher, { serverId: s.id, global: false }));
    expect(target?.headers[0]?.value).toBe('Bearer abc-secret-wxyz');

    // hidden global: not offered, picks kept, shown why
    await inAgency((tx) => setHidden(tx, master(), { mcp: [g.id], skills: [], tools: [] }));
    setup = await inX((tx) => mcpSetup(tx, agent, picks));
    expect(setup.entries.map((e) => e.tool)).toEqual(['consultar', 'reservar']);
    const view = await inX((tx) => agentMcpView(tx, agent, picks));
    expect(view[2]).toMatchObject({ available: false, reasonCode: 'hidden' });
    await inAgency((tx) => setHidden(tx, master(), { mcp: [], skills: [], tools: [] }));
    expect((await inX((tx) => mcpSetup(tx, agent, picks))).entries).toHaveLength(3);

    // a tool the server no longer lists stays picked but is not offered
    await inX((tx) => saveDiscovery(tx, 'company', s.id, null, { tools: [tool('consultar')] }));
    setup = await inX((tx) => mcpSetup(tx, agent, picks));
    expect(setup.entries.map((e) => e.tool)).toEqual(['consultar', 'buscar']);
    const v2 = await inX((tx) => agentMcpView(tx, agent, picks));
    expect(v2[1]?.available).toBe(false);

    // deleting servers drops the picks (cascade)
    await inX((tx) => deleteMcpServer(tx, adminX(), s.id));
    await sys((tx) => deleteGlobalMcp(tx, { id: null, name: 'S' }, g.id));
    const left = await sys((tx) =>
      tx.select().from(aiAgentMcpTools).where(eq(aiAgentMcpTools.agentId, id.agentX)),
    );
    expect(left).toHaveLength(0);
  });

  it('a group turn gets no CRM tool through the global default either (96: 4)', async () => {
    await sys((tx) => tx.execute(sql`update ai_settings set crm_tools = '{nota_interna}'`));
    try {
      const none = { tools: [], toolsOff: [] };
      const alone = await inX((tx) => toolSetup(tx, id.x, none, []));
      expect(alone.offered).toContain('internal_note');
      const group = await inX((tx) => toolSetup(tx, id.x, none, [], { noCrm: true }));
      expect(group.offered).toEqual(['date_time', 'calculator', 'read_page']);
    } finally {
      await sys((tx) => tx.execute(sql`update ai_settings set crm_tools = '{}'`));
    }
  });

  it('a hidden default tool or global skill is not offered; ticks stay (25, 27)', async () => {
    const skill = { name: 'Global', when: 'sempre', content: 'x', globalId: id.globalSkill };
    const only = { tools: [], toolsOff: ['read_page', 'search_knowledge'] };
    let setup = await inX((tx) => toolSetup(tx, id.x, only, [skill]));
    expect(setup.offered).toEqual(['date_time', 'calculator', 'load_skill']);
    await inAgency((tx) =>
      setHidden(tx, master(), { mcp: [], skills: [id.globalSkill], tools: ['calculator'] }),
    );
    try {
      setup = await inX((tx) => toolSetup(tx, id.x, only, [skill]));
      expect(setup.offered).toEqual(['date_time']);
      expect(setup.skills).toEqual([]);
      const catalog = await inX(async (tx) =>
        toolCatalog(await readAiSettings(tx), (await readHidden(tx, id.agency)).tool),
      );
      expect(catalog.find((t) => t.id === 'calculator')).toMatchObject({
        available: false,
        hidden: true,
        reason: 'Escondida pela agência',
      });
      // admins no longer see the hidden global skill; masters see it marked
      const forAdmin = await inX((tx) => listSkills(tx, adminX(), id.x));
      expect(forAdmin.global.map((g) => g.id)).not.toContain(id.globalSkill);
      const forMaster = await inAgency((tx) => listSkills(tx, master(), id.x));
      expect(forMaster.global.find((g) => g.id === id.globalSkill)?.hidden).toBe(true);
      expect(forMaster.canHide).toBe(true);
    } finally {
      await inAgency((tx) => setHidden(tx, master(), { mcp: [], skills: [], tools: [] }));
    }
  });

  it('a stored pick that is hidden or gone can stay on a save; a new one cannot (25)', async () => {
    const s = await inX((tx) =>
      createMcpServer(tx, adminX(), cipher, rules, {
        companyId: id.x,
        name: 'Fica',
        url: 'https://fica.example.com/mcp',
        headers: [],
      }),
    );
    const agent = { id: id.agentX, agencyId: id.agency, companyId: id.x };
    const gone = { serverId: s.id, global: false, tool: 'sumiu' };
    await expect(inX((tx) => checkAgentMcp(tx, agent, [gone]))).rejects.toMatchObject({
      code: 'invalid_mcp_tools',
    });
    expect(await inX((tx) => checkAgentMcp(tx, agent, [gone], [gone]))).toEqual([
      { ...gone, runMode: 'after_send' },
    ]);
  });

  it('the hide audit names the ids; deleting a hidden global skill keeps hiding usable (28, review 3, 4)', async () => {
    const [gs] = await sys((tx) =>
      tx.insert(aiGlobalSkills).values({ name: 'Some', when: 'x', content: 'y' }).returning(),
    );
    const sid = gs?.id as string;
    await inAgency((tx) => setHidden(tx, master(), { mcp: [], skills: [sid], tools: [] }));
    const rows = await sys((tx) =>
      tx.select().from(auditLog).where(eq(auditLog.action, 'agency_ai_hidden.update')),
    );
    expect(rows.at(-1)?.detail).toEqual({ mcp: [], skills: [sid], tools: [] });
    await sys((tx) => deleteGlobalSkill(tx, { id: null, name: 'S' }, sid));
    const after = await inAgency((tx) => getHidden(tx, master()));
    expect(after.skills).toEqual([]);
    const next = await inAgency((tx) =>
      setHidden(tx, master(), { ...after, tools: ['calculator'] }),
    );
    expect(next.tools).toEqual(['calculator']);
    await inAgency((tx) => setHidden(tx, master(), { mcp: [], skills: [], tools: [] }));
  });
});

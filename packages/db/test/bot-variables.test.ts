import type { Flow, Step } from '@superbaileys/bot-engine';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Actor,
  type AiActor,
  createAgent,
  createDb,
  type DbHandle,
  getAgent,
  updateAgent,
  withSystem,
  withTenant,
} from '../src/index.js';
import { agencies, botAgents, botWebhooks, companies, users, waNumbers } from '../src/schema.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 96-flow-variables criteria 5 to 7: a save refuses a new variable that nothing fills, and never
// traps a flow over an old one.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
let actor: Actor & AiActor;
const id = { agency: '', x: '', y: '', number: '', user: '' };

const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);
const system = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);
const say = (text: string, next?: string): Step => ({
  type: 'message',
  text,
  ...(next && { next }),
});
const flow = (steps: Record<string, Step>): Flow => ({ version: 2, start: 'a', steps });
const make = (name: string) => inX((tx) => createAgent(tx, actor, { companyId: id.x, name }));
const save = (flowId: string, f: Flow) => inX((tx) => updateAgent(tx, actor, flowId, { flow: f }));
const refused = (stepId: string, names: string[]) => ({
  code: 'invalid_flow',
  detail: { problems: [{ stepId, code: 'unknown_variable', names }] },
});

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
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
    const [n] = await tx
      .insert(waNumbers)
      .values({ agencyId, companyId: x?.id as string, label: 'Loja', phone: '5511900000001' })
      .returning();
    Object.assign(id, { agency: agencyId, x: x?.id, y: y?.id, user: u?.id, number: n?.id });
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

describe('saving a flow with a variable nothing fills', () => {
  it('refuses a new one by name and keeps what was stored', async () => {
    const f = await make('Novo');
    const before = await inX((tx) => getAgent(tx, actor, f.id));
    await expect(save(f.id, flow({ a: say('{{nome}} {{cpf}} {{x y}}') }))).rejects.toMatchObject(
      refused('a', ['{{cpf}}', '{{x y}}']),
    );
    expect((await inX((tx) => getAgent(tx, actor, f.id))).flow).toEqual(before.flow);
  });

  it('accepts what a webhook gives and, once it is gone, only that same use', async () => {
    const f = await make('Pago');
    await system((tx) =>
      tx.insert(botWebhooks).values({
        agencyId: id.agency,
        companyId: id.x,
        agentId: f.id,
        waNumberId: id.number,
        name: 'Loja',
        phonePath: 'p',
        vars: [{ path: 'n', name: 'pedido' }],
        secretHash: Buffer.from('x'),
      } as typeof botWebhooks.$inferInsert),
    );
    await save(f.id, flow({ a: say('Pedido {{pedido}}') }));
    expect((await inX((tx) => getAgent(tx, actor, f.id))).outside).toEqual({
      loops: false,
      vars: [{ name: 'pedido', from: 'webhook', label: 'Loja', own: true }],
    });
    await system((tx) => tx.delete(botWebhooks).where(eq(botWebhooks.agentId, f.id)));
    await save(f.id, flow({ a: say('Seu pedido {{pedido}}', 'b'), b: say('Tchau') }));
    await expect(
      save(f.id, flow({ a: say('Pedido {{pedido}}', 'b'), b: say('{{pedido}}') })),
    ).rejects.toMatchObject(refused('b', ['{{pedido}}']));
  });

  it('accepts what a flow of the same company brings by a bridge', async () => {
    const [target, from] = [await make('Destino'), await make('Origem')];
    const uses = flow({ a: say('{{produto}}') });
    const gives = flow({
      a: { type: 'question', text: '?', save: { to: 'var', name: 'produto' }, next: 'b' },
      b: { type: 'bridge', flowId: target.id },
    });
    // another company's flow that names this one counts for nothing
    await system((tx) =>
      tx.insert(botAgents).values({
        agencyId: id.agency,
        companyId: id.y,
        name: 'De Y',
        flow: gives,
      } as typeof botAgents.$inferInsert),
    );
    await expect(save(target.id, uses)).rejects.toMatchObject(refused('a', ['{{produto}}']));
    await save(from.id, gives);
    await save(target.id, uses);
  });
});

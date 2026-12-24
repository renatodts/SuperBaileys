// 58-inbox-queues: departments, what enters them and the round-robin sweep.

import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Manager, removeMember } from '../src/accounts.js';
import { botOnInbound } from '../src/bot.js';
import { createDb, type DbHandle } from '../src/client.js';
import {
  createDepartment,
  deleteDepartment,
  departmentsToDistribute,
  distributeDepartments,
  listDepartments,
  moveToDepartment,
  openedByOwner,
  setNumberDepartment,
  setReceivingPreference,
  updateDepartment,
} from '../src/departments.js';
import {
  type Actor,
  getConversation,
  ingestInbound,
  listConversations,
  listMessages,
  releaseConversation,
  resolveConversation,
  takeConversation,
  transferConversation,
} from '../src/inbox.js';
import {
  auditLog,
  botAgents,
  conversations,
  departmentMembers,
  departments,
  messages,
  users,
  waNumbers,
  workspaceMembers,
  workspaces,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import {
  blockOrganization,
  createTestDatabase,
  LATER_ORGANIZATION,
  makeAdmins,
  type TestDatabase,
} from './helpers.js';
import { expectStoredNames } from './stored-names.js';

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { x: '', y: '', nx: '', nbot: '', ny: '', agent: '' };
/** Ids in order, so ties fall A, B, C. */
const uid = {
  ana: '00000000-0000-4000-8000-00000000000a',
  bruno: '00000000-0000-4000-8000-00000000000b',
  caio: '00000000-0000-4000-8000-00000000000c',
  admin: '00000000-0000-4000-8000-0000000000ad',
  master: '00000000-0000-4000-8000-0000000000ff',
  master2: '00000000-0000-4000-8000-0000000000fe',
};
type Who = keyof typeof uid;
const NAMES: Record<Who, string> = {
  ana: 'Ana',
  bruno: 'Bruno',
  caio: 'Caio',
  admin: 'Dora',
  master: 'Mario',
  master2: 'Mila',
};
const all = [uid.ana, uid.bruno, uid.caio];

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await withSystem(owner.db, async (tx) => {
    const [x, y] = await tx
      .insert(workspaces)
      .values([{ name: 'X' }, { name: 'Y' }])
      .returning();
    if (!x || !y) throw new Error('seed');
    await tx.insert(users).values(
      (Object.keys(uid) as Who[]).map((k) => ({
        id: uid[k],
        name: NAMES[k],
        email: `${k}@x.com`,
        passwordHash: 'x',
      })),
    );
    await makeAdmins(tx, [uid.master, uid.master2], x.id, y.id);
    const [agent] = await tx
      .insert(botAgents)
      .values({ workspaceId: x.id, name: 'Robô', flow: {} })
      .returning();
    const nums = await tx
      .insert(waNumbers)
      .values([
        { workspaceId: x.id, label: 'Balcão' },
        { workspaceId: x.id, label: 'Com bot', botAgentId: agent?.id },
        { workspaceId: y.id, label: 'Outra' },
      ])
      .returning();
    Object.assign(id, {
      x: x.id,
      y: y.id,
      nx: nums[0]?.id,
      nbot: nums[1]?.id,
      ny: nums[2]?.id,
      agent: agent?.id,
    });
  });
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

// whatever a test wrote, v0.1.0 can read (124-departments criterion 4)
afterEach(() => expectStoredNames(owner.db));

beforeEach(async () => {
  await withSystem(owner.db, async (tx) => {
    await tx.delete(messages);
    await tx.delete(conversations);
    await tx.delete(departments);
    await tx.delete(workspaceMembers);
    await tx.update(users).set({ receiving: true });
    await tx.insert(workspaceMembers).values([
      ...all.map((userId) => ({
        workspaceId: id.x,
        userId,
        role: 'agent' as const,
      })),
      { workspaceId: id.x, userId: uid.admin, role: 'admin' },
      { workspaceId: id.x, userId: uid.master, role: 'admin' },
      { workspaceId: id.y, userId: uid.master, role: 'admin' },
    ]);
  });
});

const actor = (who: Who): Actor => ({
  id: uid[who],
  name: NAMES[who],
  roleIn: (c) =>
    who === 'master' ? 'admin' : c !== id.x ? null : who === 'admin' ? 'admin' : 'agent',
});
const inX = <T>(fn: Parameters<typeof withTenant<T>>[2], workspaceIds = [id.x]) =>
  withTenant(app.db, { workspaceIds }, fn);
const code = (c: string) => expect.objectContaining({ code: c });

const department = (over: Partial<Parameters<typeof createDepartment>[2]> = {}) =>
  inX((tx) =>
    createDepartment(tx, actor('admin'), {
      workspaceId: id.x,
      name: 'Vendas',
      autoAssign: true,
      maxOpen: 20,
      memberIds: all,
      ...over,
    }),
  );
const feed = (numberId: string, departmentId: string | null) =>
  inX((tx) => setNumberDepartment(tx, actor('admin'), numberId, departmentId));

let seq = 0;
async function customer(phone: number, over: Record<string, unknown> = {}) {
  seq += 1;
  const r = await ingestInbound(app.db, {
    workspaceId: id.x,
    numberId: id.nx,
    waMessageId: `WA${seq}-${randomUUID().slice(0, 8)}`,
    chatJid: `55119${String(phone).padStart(8, '0')}@s.whatsapp.net`,
    fromMe: false,
    pushName: `Cliente ${phone}`,
    timestamp: 1_800_000_000 + seq,
    kind: 'text',
    text: 'oi',
    ...over,
  });
  if (!r) throw new Error('not stored');
  return r.conversationId;
}
async function conv(conversationId: string) {
  const [c] = await withSystem(owner.db, (tx) =>
    tx.select().from(conversations).where(eq(conversations.id, conversationId)),
  );
  if (!c) throw new Error('no conversation');
  return c;
}
const patch = (conversationId: string, set: Partial<typeof conversations.$inferInsert>) =>
  withSystem(owner.db, (tx) =>
    tx.update(conversations).set(set).where(eq(conversations.id, conversationId)),
  );
const sweep = (online: string[] = all, now?: Date) =>
  distributeDepartments(app.db, { workspaceIds: [id.x, id.y] }, online, {
    ...(now ? { now } : {}),
  });
const ownersOf = (ids: string[]) => Promise.all(ids.map(async (c) => (await conv(c)).ownerUserId));
const open = (conversationId: string, who: Who) =>
  inX((tx) => openedByOwner(tx, conversationId, uid[who]));
const events = async (conversationId: string) =>
  (await inX((tx) => listMessages(tx, conversationId))).items
    .filter((m) => m.event)
    .map((m) => m.event);
const minutes = (n: number) => new Date(Date.now() + n * 60_000);

describe('departments of a workspace (criteria 1, 2, 4)', () => {
  it('creates, changes and deletes, with one audit row each', async () => {
    const q = await department({ memberIds: [uid.bruno, uid.ana] });
    expect(q.members.map((m) => m.name)).toEqual(['Ana', 'Bruno']);
    await expect(department({ name: ' vendas ' })).rejects.toEqual(code('name_taken'));
    await expect(department({ name: ' ' })).rejects.toEqual(code('invalid_department'));
    await expect(department({ name: 'a'.repeat(61) })).rejects.toEqual(code('invalid_department'));
    await expect(department({ name: 'B', maxOpen: 201 })).rejects.toEqual(
      code('invalid_department'),
    );
    await expect(department({ name: 'B', memberIds: [randomUUID()] })).rejects.toEqual(
      code('invalid_assignee'),
    );
    await expect(
      inX((tx) => updateDepartment(tx, actor('ana'), q.id, { name: 'Outro' })),
    ).rejects.toEqual(code('forbidden'));
    const { department: saved } = await inX((tx) =>
      updateDepartment(tx, actor('admin'), q.id, { name: 'Suporte', memberIds: [uid.master] }),
    );
    expect(saved).toMatchObject({
      name: 'Suporte',
      members: [{ name: 'Mario' }],
      autoAssign: true,
    });
    // nothing changed, nothing written
    await inX((tx) => updateDepartment(tx, actor('admin'), q.id, { name: 'Suporte' }));
    await inX((tx) => deleteDepartment(tx, actor('admin'), q.id));
    const rows = await withSystem(owner.db, (tx) =>
      tx.select().from(auditLog).where(eq(auditLog.targetId, q.id)).orderBy(auditLog.createdAt),
    );
    expect(rows.map((r) => r.action)).toEqual([
      'department.created',
      'department.updated',
      'department.deleted',
    ]);
    expect(rows[1]?.detail).toEqual({
      name: 'Suporte',
      from: 'Vendas',
      changes: ['name', 'members'],
      members: ['Mario'],
    });
  });

  it('swaps two people with one name, and says so in the audit', async () => {
    const rename = (name: string) =>
      withSystem(owner.db, (tx) => tx.update(users).set({ name }).where(eq(users.id, uid.bruno)));
    await rename('Ana');
    const q = await department({ memberIds: [uid.ana] });
    const { department: saved } = await inX((tx) =>
      updateDepartment(tx, actor('admin'), q.id, { memberIds: [uid.bruno] }),
    );
    expect(saved.members).toEqual([{ id: uid.bruno, name: 'Ana' }]);
    const rows = await withSystem(owner.db, (tx) =>
      tx.select().from(auditLog).where(eq(auditLog.targetId, q.id)),
    );
    expect(rows.map((r) => r.action).sort()).toEqual(['department.created', 'department.updated']);
    await rename('Bruno');
  });

  it('a kept member keeps their turn when others change', async () => {
    const q = await department();
    await feed(id.nx, q.id);
    await customer(1);
    await sweep([uid.ana]);
    await inX((tx) =>
      updateDepartment(tx, actor('admin'), q.id, { memberIds: [uid.ana, uid.bruno] }),
    );
    const [ana] = await withSystem(owner.db, (tx) =>
      tx.select().from(departmentMembers).where(eq(departmentMembers.userId, uid.ana)),
    );
    expect(ana?.lastAssignedAt).not.toBeNull();
  });

  it('deleting a department leaves its conversations and number with none', async () => {
    const q = await department();
    await feed(id.nx, q.id);
    const c = await customer(1);
    expect((await conv(c)).departmentId).toBe(q.id);
    await inX((tx) => deleteDepartment(tx, actor('admin'), q.id));
    expect(await conv(c)).toMatchObject({ departmentId: null, status: 'waiting' });
    const [n] = await withSystem(owner.db, (tx) =>
      tx.select().from(waNumbers).where(eq(waNumbers.id, id.nx)),
    );
    expect(n?.departmentId).toBeNull();
  });

  it('a department of another workspace is refused', async () => {
    const q = await department();
    await expect(
      inX((tx) => setNumberDepartment(tx, actor('master'), id.ny, q.id), [id.x, id.y]),
    ).rejects.toEqual(code('invalid_department'));
    expect(await inX((tx) => listDepartments(tx, actor('ana')), [id.y])).toEqual([]);
  });

  it('who stops working in the workspace leaves its departments', async () => {
    await department({ memberIds: [uid.ana, uid.admin] });
    const m: Manager = { id: uid.master, name: 'Mario', adminWorkspaceIds: [id.x] };
    const left = async () =>
      (await withSystem(owner.db, (tx) => tx.select().from(departmentMembers))).map(
        (q) => q.userId,
      );
    await inX((tx) => removeMember(tx, m, id.x, uid.ana));
    expect(await left()).toEqual([uid.admin]);
    await inX((tx) => removeMember(tx, m, id.x, uid.admin));
    expect(await left()).toEqual([]);
  });
});

describe('what enters a department (criteria 3, 5-8)', () => {
  it('new and reopened take the number department; waiting without one too; the rest keep theirs', async () => {
    const before = await customer(1);
    const owned = await customer(2);
    await inX((tx) => takeConversation(tx, owned, actor('ana')));
    const sales = await department({ autoAssign: false });
    const support = await department({ name: 'Suporte', autoAssign: false });
    await feed(id.nx, sales.id);
    expect((await conv(before)).departmentId).toBeNull();
    await customer(1);
    await customer(2);
    const fresh = await customer(3);
    expect((await conv(before)).departmentId).toBe(sales.id);
    expect((await conv(owned)).departmentId).toBeNull();
    expect((await conv(fresh)).departmentId).toBe(sales.id);
    await feed(id.nx, support.id);
    await customer(3);
    expect((await conv(fresh)).departmentId).toBe(sales.id);
    await inX((tx) => resolveConversation(tx, fresh, actor('ana')));
    await customer(3);
    expect(await conv(fresh)).toMatchObject({ departmentId: support.id, status: 'waiting' });
    // giving back keeps the department
    await inX((tx) => takeConversation(tx, fresh, actor('ana')));
    await inX((tx) => releaseConversation(tx, fresh, actor('ana')));
    expect((await conv(fresh)).departmentId).toBe(support.id);
  });

  it('moves to a department: waiting there, no owner, bot held, one line', async () => {
    const q = await department({ autoAssign: false });
    const c = await customer(1);
    await inX((tx) => takeConversation(tx, c, actor('ana')));
    await expect(inX((tx) => moveToDepartment(tx, c, actor('bruno'), q.id))).rejects.toEqual(
      code('forbidden'),
    );
    await expect(inX((tx) => moveToDepartment(tx, c, actor('ana'), randomUUID()))).rejects.toEqual(
      code('invalid_department'),
    );
    await inX((tx) => moveToDepartment(tx, c, actor('ana'), q.id));
    expect(await conv(c)).toMatchObject({
      status: 'waiting',
      ownerType: 'none',
      departmentId: q.id,
      botHold: true,
      departmentSkipUserId: uid.ana,
    });
    expect((await events(c)).at(-1)).toMatchObject({
      event: 'department',
      actorName: 'Ana',
      departmentName: 'Vendas',
    });
    const item = await inX((tx) => getConversation(tx, c, actor('bruno')));
    expect(item).toMatchObject({
      department: { name: 'Vendas' },
      canAct: { department: true, take: true },
    });
    await inX((tx) => resolveConversation(tx, c, actor('bruno')));
    await expect(inX((tx) => moveToDepartment(tx, c, actor('ana'), q.id))).rejects.toEqual(
      code('already_resolved'),
    );
  });

  it('filters by department, my departments and none', async () => {
    const sales = await department({ autoAssign: false, memberIds: [uid.ana] });
    const support = await department({
      name: 'Suporte',
      autoAssign: false,
      memberIds: [uid.bruno],
    });
    const [a, b, c] = [await customer(1), await customer(2), await customer(3)];
    await inX((tx) => moveToDepartment(tx, a, actor('ana'), sales.id));
    await inX((tx) => moveToDepartment(tx, b, actor('ana'), support.id));
    const list = async (departmentArg?: string) =>
      (
        await inX((tx) =>
          listConversations(tx, {
            view: 'all',
            userId: uid.ana,
            ...(departmentArg ? { department: departmentArg } : {}),
          }),
        )
      ).items.map((i) => i.id);
    expect(await list(support.id)).toEqual([b]);
    expect(await list('mine')).toEqual([a]);
    expect(await list('none')).toEqual([c]);
    // a filter, never a permission (criterion 17)
    expect((await list()).sort()).toEqual([a, b, c].sort());
  });
});

describe('round-robin (criteria 9-12, 14-16, 18, 22)', () => {
  it('gives the oldest first, one each per sweep, in turns', async () => {
    const q = await department();
    await feed(id.nx, q.id);
    const cs = [await customer(1), await customer(2), await customer(3), await customer(4)];
    const r = await sweep();
    expect(r).toMatchObject({ assigned: 3, returned: 0 });
    expect(await ownersOf(cs)).toEqual([...all, null]);
    await sweep();
    expect(await ownersOf(cs)).toEqual([...all, uid.ana]);
    expect(await conv(cs[0] as string)).toMatchObject({
      status: 'open',
      ownerType: 'user',
      botHold: true,
      autoAssignedHold: false,
    });
    expect((await events(cs[0] as string)).at(-1)).toMatchObject({
      event: 'assign',
      targetName: 'Ana',
      departmentName: 'Vendas',
    });
  });

  it('only available people: online, receiving, below the limit, still in the workspace', async () => {
    const q = await department({ maxOpen: 1 });
    await feed(id.nx, q.id);
    const cs = [await customer(1), await customer(2), await customer(3), await customer(4)];
    await sweep([uid.ana, uid.caio]);
    expect(await ownersOf(cs)).toEqual([uid.ana, uid.caio, null, null]);
    // both at the limit of 1
    expect((await sweep([uid.ana, uid.caio])).assigned).toBe(0);
    expect((await inX((tx) => listDepartments(tx, actor('ana'))))[0]).toMatchObject({
      mine: true,
      full: true,
    });
    await setReceivingPreference(app.db, uid.bruno, false);
    expect((await sweep([uid.bruno])).assigned).toBe(0);
    await setReceivingPreference(app.db, uid.bruno, true);
    await withSystem(owner.db, (tx) =>
      tx.delete(workspaceMembers).where(eq(workspaceMembers.userId, uid.bruno)),
    );
    expect((await sweep([uid.bruno])).assigned).toBe(0);
    // online but not a member of the department
    expect((await sweep([uid.admin])).assigned).toBe(0);
  });

  it('off by default means manual; an empty panel leaves it waiting', async () => {
    const q = await department({ autoAssign: false });
    await feed(id.nx, q.id);
    const c = await customer(1);
    expect((await sweep()).assigned).toBe(0);
    await inX((tx) => updateDepartment(tx, actor('admin'), q.id, { autoAssign: true }));
    expect((await sweep([])).assigned).toBe(0);
    await sweep([uid.bruno]);
    expect((await conv(c)).ownerUserId).toBe(uid.bruno);
  });

  it('a person taking it at the same moment: exactly one owner', async () => {
    const q = await department({ memberIds: [uid.bruno] });
    await feed(id.nx, q.id);
    for (let i = 0; i < 8; i += 1) {
      const c = await customer(100 + i);
      const [taken, swept] = await Promise.allSettled([
        inX((tx) => takeConversation(tx, c, actor('ana'))),
        sweep([uid.bruno]),
      ]);
      const row = await conv(c);
      const given = swept.status === 'fulfilled' && swept.value.assigned === 1;
      expect(given).toBe(taken.status === 'rejected');
      expect(row.ownerUserId).toBe(given ? uid.bruno : uid.ana);
      const lines = (await events(c)).filter((e) => e?.event === 'take' || e?.event === 'assign');
      expect(lines).toHaveLength(1);
      await inX((tx) => resolveConversation(tx, c, actor('admin')));
    }
  });

  it('two sweeps at once never give two to one person', async () => {
    const q = await department({ memberIds: [uid.ana, uid.bruno] });
    await feed(id.nx, q.id);
    const cs = [await customer(1), await customer(2)];
    await Promise.all([sweep(), sweep()]);
    expect((await ownersOf(cs)).sort()).toEqual([uid.ana, uid.bruno]);
  });

  it('does not bounce back to who gave it back until somebody else has it', async () => {
    const q = await department({ memberIds: [uid.ana, uid.bruno] });
    await feed(id.nx, q.id);
    const c = await customer(1);
    await sweep([uid.ana]);
    await inX((tx) => releaseConversation(tx, c, actor('ana')));
    expect((await sweep([uid.ana])).assigned).toBe(0);
    // the only free one is skipped, another waiting one is not blocked by it
    const other = await customer(2);
    await sweep([uid.ana]);
    expect((await conv(other)).ownerUserId).toBe(uid.ana);
    await sweep([uid.ana, uid.bruno]);
    expect((await conv(c)).ownerUserId).toBe(uid.bruno);
    await inX((tx) => releaseConversation(tx, c, actor('bruno')));
    await sweep([uid.ana]);
    expect((await conv(c)).ownerUserId).toBe(uid.ana);
    // an admin moving it back counts the same
    await inX((tx) => releaseConversation(tx, c, actor('admin')));
    expect((await conv(c)).departmentSkipUserId).toBe(uid.ana);
    await inX((tx) => resolveConversation(tx, c, actor('bruno')));
    expect((await conv(c)).departmentSkipUserId).toBeNull();
  });

  it('nobody gets a fourth while three are not opened', async () => {
    const q = await department({ memberIds: [uid.ana] });
    await feed(id.nx, q.id);
    const cs = [];
    for (let i = 1; i <= 5; i += 1) cs.push(await customer(i));
    for (let i = 0; i < 5; i += 1) await sweep([uid.ana]);
    expect((await ownersOf(cs)).filter(Boolean)).toHaveLength(3);
    await open(cs[0] as string, 'ana');
    await sweep([uid.ana]);
    expect((await ownersOf(cs)).filter(Boolean)).toHaveLength(4);
  });

  it('one turn and one count for a person of two workspaces', async () => {
    const other = await inX(
      (tx) =>
        createDepartment(tx, actor('master'), {
          workspaceId: id.y,
          name: 'Outra',
          autoAssign: true,
          maxOpen: 20,
          memberIds: [uid.master],
        }),
      [id.x, id.y],
    );
    const q = await department({ memberIds: [uid.master] });
    await feed(id.nx, q.id);
    await inX((tx) => setNumberDepartment(tx, actor('master'), id.ny, other.id), [id.x, id.y]);
    for (let i = 1; i <= 4; i += 1) {
      await customer(i);
      await customer(i, { workspaceId: id.y, numberId: id.ny });
    }
    const got = [];
    for (let i = 0; i < 5; i += 1) got.push((await sweep([uid.master])).assigned);
    expect(got).toEqual([1, 1, 1, 0, 0]);
  });

  it('groups enter a department and are never handed out', async () => {
    const q = await department();
    await feed(id.nx, q.id);
    const g = await customer(1, {
      chatJid: '120363000000000001@g.us',
      sender: { jid: '5511988887777@s.whatsapp.net', pushName: 'Rui' },
      mentionsMe: true,
    });
    expect(await conv(g)).toMatchObject({ departmentId: q.id, status: 'waiting' });
    expect((await sweep()).assigned).toBe(0);
  });
});

describe('the bot and the phone (criteria 13, 21)', () => {
  it('waits for the bot to look, at most 15 s from being stored', async () => {
    const q = await department();
    await feed(id.nbot, q.id);
    const c = await customer(1, { numberId: id.nbot });
    expect((await sweep()).assigned).toBe(0);
    expect((await sweep(all, new Date(Date.now() + 16_000))).assigned).toBe(1);
    await inX((tx) => releaseConversation(tx, c, actor('ana')));
    // consumed by the bot, which did not enter: free at once
    await withSystem(owner.db, (tx) =>
      tx.update(messages).set({ botTurnAt: new Date() }).where(eq(messages.conversationId, c)),
    );
    expect((await sweep()).assigned).toBe(1);
  });

  it('waits for a planned bot message to leave, and not for one lost long ago', async () => {
    const q = await department();
    await feed(id.nx, q.id);
    const c = await customer(1);
    const say = async (dueAt: Date, status: 'pending' | 'sent') =>
      withSystem(owner.db, async (tx) => {
        await tx
          .delete(messages)
          .where(sql`${messages.conversationId} = ${c} and ${messages.authorType} = 'bot'`);
        await tx.insert(messages).values({
          workspaceId: id.x,
          conversationId: c,
          waNumberId: id.nx,
          direction: 'out',
          authorType: 'bot',
          kind: 'text',
          text: 'Vou chamar alguém',
          status,
          createdAt: new Date(1_900_000_000_000),
          payload: { botSay: { dueAt: dueAt.toISOString(), turnId: 't' } },
        });
      });
    await say(new Date(Date.now() + 5_000), 'pending');
    expect((await sweep()).assigned).toBe(0);
    await say(new Date(Date.now() - 11 * 60_000), 'pending');
    expect((await sweep()).assigned).toBe(1);
  });

  it('answered on the phone: not handed out until the customer writes again', async () => {
    const q = await department();
    await feed(id.nx, q.id);
    const c = await customer(1);
    await customer(1, { fromMe: true });
    expect((await conv(c)).status).toBe('waiting');
    expect((await sweep()).assigned).toBe(0);
    await customer(1);
    expect((await sweep()).assigned).toBe(1);
  });

  it('what the store sent answers nobody, and hides no answer before it (78, criterion 3)', async () => {
    const q = await department();
    await feed(id.nx, q.id);
    const byStore = async (conversationId: string) => {
      const c = await conv(conversationId);
      await withSystem(owner.db, (tx) =>
        tx.insert(messages).values({
          workspaceId: c.workspaceId,
          conversationId,
          waNumberId: c.waNumberId,
          direction: 'out',
          authorType: 'system',
          kind: 'text',
          text: 'x',
          payload: { store: { by: 'Bia' } },
          status: 'sent',
        }),
      );
    };
    await byStore(await customer(1));
    expect((await sweep()).assigned).toBe(1);
    const c = await customer(2);
    await customer(2, { fromMe: true });
    await byStore(c);
    expect((await sweep()).assigned).toBe(0);
  });

  it('an automatic reply is not an answer, and hides no answer before it (67, criterion 4)', async () => {
    const q = await department();
    await feed(id.nx, q.id);
    await customer(1);
    await customer(1, { fromMe: true, automatic: true });
    expect((await sweep()).assigned).toBe(1);
    await customer(2);
    await customer(2, { fromMe: true });
    await customer(2, { fromMe: true, automatic: true });
    expect((await sweep()).assigned).toBe(0);
  });
});

describe('not opened in 5 minutes (criterion 20)', () => {
  it('goes back to the department, to somebody else, with the bot free as it was', async () => {
    const q = await department();
    await feed(id.nx, q.id);
    const c = await customer(1);
    await sweep([uid.ana]);
    expect((await sweep([uid.ana], minutes(4))).returned).toBe(0);
    const r = await sweep([uid.ana], minutes(5.1));
    expect(r).toMatchObject({ returned: 1, assigned: 0 });
    expect(await conv(c)).toMatchObject({
      status: 'waiting',
      ownerType: 'none',
      botHold: false,
      autoAssignedAt: null,
      departmentSkipUserId: uid.ana,
      departmentId: q.id,
    });
    expect((await events(c)).at(-1)).toMatchObject({
      event: 'unattended',
      targetName: 'Ana',
      departmentName: 'Vendas',
    });
    await sweep([uid.ana, uid.bruno], minutes(5.2));
    expect((await conv(c)).ownerUserId).toBe(uid.bruno);
  });

  it('keeps the bot held when it was held before', async () => {
    const q = await department();
    const c = await customer(1);
    await inX((tx) => moveToDepartment(tx, c, actor('bruno'), q.id));
    await sweep([uid.ana]);
    await sweep([], minutes(6));
    expect(await conv(c)).toMatchObject({ status: 'waiting', botHold: true });
    // given back by hand too: only resolving, or switching the bot on, lets it in (criterion 5)
    await sweep([uid.caio]);
    await inX((tx) => releaseConversation(tx, c, actor('caio')));
    expect((await conv(c)).botHold).toBe(true);
    await inX((tx) => resolveConversation(tx, c, actor('caio')));
    await customer(1);
    expect(await conv(c)).toMatchObject({
      status: 'waiting',
      botHold: false,
      departmentHold: false,
    });
  });

  it('answered on the phone meanwhile: the bot stays out when it goes back', async () => {
    const q = await department();
    await feed(id.nbot, q.id);
    const c = await customer(1, { numberId: id.nbot });
    await sweep([uid.ana], minutes(1));
    expect((await conv(c)).ownerUserId).toBe(uid.ana);
    const waMessageId = randomUUID();
    await customer(1, { numberId: id.nbot, fromMe: true, waMessageId });
    await botOnInbound(app.db, {
      workspaceId: id.x,
      numberId: id.nbot,
      waMessageId,
    });
    expect((await sweep([], minutes(7))).returned).toBe(1);
    expect(await conv(c)).toMatchObject({ status: 'waiting', botHold: true });
  });

  it('opened, transferred or answered by hand: it stays', async () => {
    const q = await department();
    await feed(id.nx, q.id);
    const [a, b] = [await customer(1), await customer(2)];
    await sweep([uid.ana, uid.bruno]);
    await open(a, 'bruno'); // not the owner: does not count
    expect((await conv(a)).autoAssignedAt).not.toBeNull();
    await open(a, 'ana');
    await inX((tx) => transferConversation(tx, b, actor('bruno'), uid.caio));
    expect((await sweep([], minutes(10))).returned).toBe(0);
    expect(await ownersOf([a, b])).toEqual([uid.ana, uid.caio]);
  });
});

describe('which workspaces have work (criterion 19)', () => {
  it('ids only, active ones, with something waiting or not opened', async () => {
    expect(await departmentsToDistribute(app.db)).toEqual([]);
    const q = await department();
    await feed(id.nx, q.id);
    const c = await customer(1);
    const mine = [id.x];
    expect(await departmentsToDistribute(app.db)).toEqual(mine);
    await sweep([uid.ana]);
    expect(await departmentsToDistribute(app.db)).toEqual(mine);
    await open(c, 'ana');
    expect(await departmentsToDistribute(app.db)).toEqual([]);
    await patch(c, { status: 'waiting', ownerType: 'none', ownerUserId: null });
    const set = (status: 'active' | 'archived') =>
      owner.db
        .update(workspaces)
        .set({ status })
        .where(eq(workspaces.id, id.x ?? ''));
    await set('archived');
    expect(await departmentsToDistribute(app.db)).toEqual([]);
    await set('active');
    await blockOrganization(owner.db, LATER_ORGANIZATION);
    expect(await departmentsToDistribute(app.db)).toEqual([]);
    await blockOrganization(owner.db, LATER_ORGANIZATION, false);
    expect(await departmentsToDistribute(app.db)).toEqual(mine);
  });
});

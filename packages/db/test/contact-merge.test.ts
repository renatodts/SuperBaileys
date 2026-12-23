// 60-contact-merge: joining two contacts of one person, likely duplicates, and correcting a phone.

import { randomUUID } from 'node:crypto';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type DbHandle } from '../src/client.js';
import {
  dismissDuplicate,
  listDuplicates,
  mergeContacts,
  previewMerge,
} from '../src/contact-merge.js';
import { contactActivity, createField, getContact, updateContact } from '../src/contacts.js';
import { createDeal } from '../src/deal-create.js';

import { ensureGroup, nameBook } from '../src/groups.js';
import { type Actor, getConversation, ingestInbound, listMessages } from '../src/inbox.js';
import { phoneKey } from '../src/phone.js';
import { distributeAgency } from '../src/queues.js';
import {
  agencies,
  auditLog,
  botRuns,
  companies,
  companyMembers,
  contactDistinct,
  contacts,
  contactTags,
  contactWaIds,
  conversations,
  customFields,
  deals,
  mergedRecords,
  messages,
  tags,
  users,
  waGroupParticipants,
  waGroups,
  waNumbers,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { agency: '', x: '', y: '', n1: '', n2: '', admin: '', ana: '', bia: '' };
const NEW = '5511987654321';
const OLD = '551187654321';
const pn = (digits: string) => `${digits}@s.whatsapp.net`;
const L1 = '111111@lid';
const L2 = '222222@lid';

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    if (!a) throw new Error('seed');
    const cos = await tx
      .insert(companies)
      .values(['X', 'Y'].map((name) => ({ agencyId: a.id, name })))
      .returning();
    const people = await tx
      .insert(users)
      .values(
        ['Dora', 'Ana', 'Bia'].map((name) => ({ name, email: `${name}@x.com`, passwordHash: 'x' })),
      )
      .returning();
    const nums = await tx
      .insert(waNumbers)
      .values(
        ['Balcão', 'Suporte'].map((label) => ({
          agencyId: a.id,
          companyId: cos[0]?.id as string,
          label,
        })),
      )
      .returning();
    Object.assign(id, {
      agency: a.id,
      x: cos[0]?.id,
      y: cos[1]?.id,
      admin: people[0]?.id,
      ana: people[1]?.id,
      bia: people[2]?.id,
      n1: nums[0]?.id,
      n2: nums[1]?.id,
    });
    await tx.insert(companyMembers).values(
      people.map((p, i) => ({
        agencyId: a.id,
        companyId: id.x,
        userId: p.id,
        role: i === 0 ? ('admin' as const) : ('agent' as const),
      })),
    );
  });
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const system = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);
const inX = <T>(fn: Parameters<typeof withTenant<T>>[2], companyIds = [id.x]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds }, fn);

beforeEach(async () => {
  await system(async (tx) => {
    for (const t of [deals, messages, conversations, contacts, tags, customFields]) {
      await tx.delete(t);
    }
    for (const t of [mergedRecords, waGroupParticipants, waGroups]) await tx.delete(t);
  });
});

const admin: Actor = {
  get id() {
    return id.admin;
  },
  name: 'Dora',
  roleIn: (c) => (c === id.x || c === id.y ? 'admin' : null),
};
const ana: Actor = {
  get id() {
    return id.ana;
  },
  name: 'Ana',
  roleIn: (c) => (c === id.x ? 'agent' : null),
};
const code = (c: string) => expect.objectContaining({ code: c });

type NewContact = Partial<typeof contacts.$inferInsert>;
const contact = (over: NewContact = {}) =>
  system(async (tx) => {
    const [c] = await tx
      .insert(contacts)
      .values({ agencyId: id.agency, companyId: id.x, ...over })
      .returning();
    return (c as { id: string }).id;
  });
const row = async (contactId: string) =>
  (await system((tx) => tx.select().from(contacts).where(eq(contacts.id, contactId))))[0];
const conv = async (conversationId: string) =>
  (
    await system((tx) =>
      tx.select().from(conversations).where(eq(conversations.id, conversationId)),
    )
  )[0];
const setConv = (conversationId: string, set: Partial<typeof conversations.$inferInsert>) =>
  system((tx) => tx.update(conversations).set(set).where(eq(conversations.id, conversationId)));
const people = () => system((tx) => tx.$count(contacts));

let seq = 0;
async function wrote(chatJid: string, over: Record<string, unknown> = {}) {
  seq += 1;
  const r = await ingestInbound(app.db, {
    agencyId: id.agency,
    companyId: id.x,
    numberId: id.n1,
    waMessageId: `M${seq}-${randomUUID().slice(0, 8)}`,
    chatJid,
    fromMe: false,
    timestamp: 1_800_000_000 + seq,
    kind: 'text',
    text: `oi ${seq}`,
    ...over,
  });
  if (!r) throw new Error('not stored');
  return r.conversationId;
}
const contactOf = async (conversationId: string) => (await conv(conversationId))?.contactId;

const preview = (keep: string, other: string, who = admin) =>
  inX((tx) => previewMerge(tx, who, keep, other));
async function merge(keep: string, other: string) {
  const { version } = await preview(keep, other);
  return inX((tx) => mergeContacts(tx, admin, keep, other, version));
}

describe('phoneKey', () => {
  it('is one for both forms of a mobile and separate for a landline', () => {
    expect(phoneKey(NEW)).toBe(phoneKey(OLD));
    expect(phoneKey('551132654321')).not.toBe(phoneKey('5511932654321'));
    expect(phoneKey('14155550100')).toBe('14155550100');
  });
});

describe('what is refused (criteria 2-4, 24)', () => {
  it('a non-admin, the same contact, another company, a gone one', async () => {
    const a = await contact({ name: 'A' });
    const b = await contact({ name: 'B' });
    const y = await contact({ name: 'Y', companyId: id.y });
    await expect(preview(a, b, ana)).rejects.toEqual(code('forbidden'));
    await expect(inX((tx) => mergeContacts(tx, ana, a, b, 'x'))).rejects.toEqual(code('forbidden'));
    await expect(preview(a, a)).rejects.toEqual(code('invalid_request'));
    await expect(preview(a, y)).rejects.toEqual(code('not_found'));
    await expect(inX((tx) => previewMerge(tx, admin, a, y), [id.x, id.y])).rejects.toEqual(
      code('not_found'),
    );
    await expect(preview(a, randomUUID())).rejects.toEqual(code('not_found'));
  });

  it.each([
    [
      'one number in two forms, two LIDs',
      { jid: pn(NEW), lid: L1 },
      { jid: pn(OLD), lid: L2 },
      false,
    ],
    ['two numbers', { jid: pn(NEW) }, { jid: pn('5511987654322') }, true],
    ['two LIDs', { lid: L1 }, { lid: L2 }, true],
    ['two LIDs, one number', { jid: pn(NEW), lid: L1 }, { lid: L2 }, true],
    ['LID only and imported', { lid: L1 }, { phone: NEW }, false],
    ['typed with a mistake', { jid: pn(NEW), phone: NEW }, { phone: '5511987654329' }, false],
    ['LID only and number only', { lid: L1 }, { jid: pn(NEW) }, false],
  ])('%s', async (_name, a, b, refused) => {
    const [x, y] = [await contact(a), await contact(b)];
    const p = await preview(x, y);
    expect(p.refusal).toBe(refused ? 'different_people' : null);
    const done = inX((tx) => mergeContacts(tx, admin, x, y, p.version));
    if (refused) {
      await expect(done).rejects.toEqual(code('different_people'));
      expect(await people()).toBe(2);
    } else expect(await done).toMatchObject({ contactId: x, removedId: y });
  });

  it('a comparison that is no longer true writes nothing', async () => {
    const a = await contact({ name: 'Rui' });
    const b = await contact({ name: 'Rui Lima' });
    const { version } = await preview(a, b);
    await inX((tx) => updateContact(tx, b, ana, { name: 'Rui L.' }));
    await expect(inX((tx) => mergeContacts(tx, admin, a, b, version))).rejects.toEqual(
      code('contact_changed'),
    );
    expect(await people()).toBe(2);
    // a new message in between does not get in the way
    const again = await preview(a, b);
    await wrote(L1);
    await inX((tx) => mergeContacts(tx, admin, a, b, again.version));
  });
});

describe('what the kept contact gets (criteria 1, 5, 7, 10)', () => {
  it('stays out of the AI when either one was (93-privacy 30)', async () => {
    const a = await contact({ name: 'Rui', lid: L1 });
    const b = await contact({ name: 'Rui Lima', phone: NEW, aiOff: true });
    await merge(a, b);
    expect((await inX((tx) => getContact(tx, a, admin))).aiOff).toBe(true);
  });

  it('fills what it lacks, keeps what it has, and lists the rest whole', async () => {
    for (const [key, label] of [
      ['cidade', 'Cidade'],
      ['origem', 'Origem'],
      ['obs', 'Observação'],
    ] as const) {
      await inX((tx) => createField(tx, admin, { companyId: id.x, key, label, type: 'text' }));
    }
    const long = 'x'.repeat(400);
    const a = await contact({ name: 'Rui', lid: L1, customFields: { cidade: 'Santos', obs: 'a' } });
    const b = await contact({
      name: 'Rui Lima',
      phone: NEW,
      customFields: { cidade: 'Santos', obs: long, origem: 'Feira' },
      botDisabled: true,
    });
    await system(async (tx) => {
      const [t1, t2] = await tx
        .insert(tags)
        .values(
          ['VIP', 'Novo'].map((name) => ({
            agencyId: id.agency,
            companyId: id.x,
            name,
            color: 'red',
          })),
        )
        .returning();
      const link = (contactId: string, tagId?: string) => ({
        contactId,
        tagId: tagId as string,
        agencyId: id.agency,
        companyId: id.x,
      });
      await tx.insert(contactTags).values([link(a, t1?.id), link(b, t1?.id), link(b, t2?.id)]);
    });
    const p = await preview(a, b);
    expect(p.result).toEqual({ name: 'Rui', phone: NEW, tags: ['VIP', 'Novo'] });
    expect(p.lost).toEqual([
      { field: 'Nome', value: 'Rui Lima' },
      { field: 'Observação', value: long },
    ]);
    await merge(a, b);
    const c = await row(a);
    expect(c).toMatchObject({ name: 'Rui', phone: NEW, lid: L1, jid: null, botDisabled: true });
    expect(c?.customFields).toEqual({ cidade: 'Santos', obs: 'a', origem: 'Feira' });
    const shown = await inX((tx) => getContact(tx, a, admin));
    expect(shown.tags.map((t) => t.name).sort()).toEqual(['Novo', 'VIP']);
    const [log] = await system((tx) =>
      tx
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.targetId, a), eq(auditLog.action, 'contact.merge'))),
    );
    expect(log?.detail).toMatchObject({ other: { id: b, name: 'Rui Lima' }, lost: p.lost });
  });

  it('uses the id the customer wrote from last, and shows that number', async () => {
    const a = (await contactOf(await wrote(pn(OLD)))) as string;
    const b = (await contactOf(await wrote(pn(NEW)))) as string;
    expect(a).not.toBe(b);
    await merge(a, b);
    // the same number: its own way of writing it stays
    expect(await row(a)).toMatchObject({ jid: pn(NEW), phone: OLD });
  });

  it('a phone typed with a mistake gives way to the WhatsApp number', async () => {
    const wa = await contact({ jid: pn(NEW), phone: NEW });
    const typed = await contact({ name: 'Rui', phone: '5511987654329' });
    const p = await preview(typed, wa);
    expect(p.result.phone).toBe(NEW);
    expect(p.lost).toEqual([{ field: 'Telefone', value: '5511987654329' }]);
    await merge(typed, wa);
    expect(await row(typed)).toMatchObject({ jid: pn(NEW), phone: NEW });
    // the mistyped number belongs to somebody else (criterion 8)
    expect(await contactOf(await wrote(pn('5511987654329')))).not.toBe(typed);
  });
});

describe('conversations (criteria 5, 6, 9, 11, 25)', () => {
  async function two() {
    const v1 = await wrote(L1);
    const v2 = await wrote(pn(NEW));
    return {
      v1,
      v2,
      a: (await contactOf(v1)) as string,
      b: (await contactOf(v2)) as string,
    };
  }

  it('become one per number, with the messages of both in order and a line saying so', async () => {
    const { v1, v2, a, b } = await two();
    await wrote(L1);
    const other = await wrote(pn(NEW), { numberId: id.n2 });
    await inX((tx) => createDeal(tx, admin, { contactId: b, title: 'Venda', conversationId: v2 }));
    const done = await merge(a, b);
    expect(done.conversations.map((c) => c.conversationId).sort()).toEqual([v1, v2, other].sort());
    expect(await conv(v2)).toBeUndefined();
    expect(await conv(v1)).toMatchObject({ contactId: a, unreadCount: 3, status: 'waiting' });
    expect((await conv(other))?.contactId).toBe(a);
    const { items } = await inX((tx) => listMessages(tx, v1));
    expect(items.filter((m) => !m.event).map((m) => m.text)).toEqual(
      [seq - 3, seq - 2, seq - 1].map((n) => `oi ${n}`),
    );
    expect(items.filter((m) => m.event)).toHaveLength(1);
    const [d] = await system((tx) => tx.select().from(deals).where(eq(deals.contactId, a)));
    expect(d).toMatchObject({ contactId: a, conversationId: v1 });
    // old links lead to what remained, whichever of the chat's two requests answers first (F1)
    await expect(inX((tx) => listMessages(tx, v2))).rejects.toMatchObject({
      status: 404,
      detail: { movedTo: v1 },
    });
    await expect(inX((tx) => getConversation(tx, v2, admin))).rejects.toMatchObject({
      status: 404,
      detail: { movedTo: v1 },
    });
    await expect(inX((tx) => getContact(tx, b, admin))).rejects.toMatchObject({
      status: 404,
      detail: { movedTo: a },
    });
  });

  it.each([
    ['a person beats waiting', { status: 'open', ownerType: 'user', ownerUserId: 'bia' }, {}, 1],
    ['waiting beats resolved', { status: 'resolved' }, {}, 2],
    [
      'two people: the kept contact',
      { status: 'open', ownerType: 'user', ownerUserId: 'bia' },
      { status: 'open', ownerType: 'user', ownerUserId: 'ana' },
      1,
    ],
    ['a tie goes to the latest message', {}, {}, 2],
  ] as const)('%s', async (_n, s1, s2, stays) => {
    const { v1, v2, a, b } = await two();
    const set = (s: object) =>
      'ownerUserId' in s ? { ...s, ownerUserId: id[s.ownerUserId as 'ana' | 'bia'] } : s;
    if (Object.keys(s1).length) await setConv(v1, set(s1));
    if (Object.keys(s2).length) await setConv(v2, set(s2));
    const p = await preview(a, b);
    if ('ownerUserId' in s2) {
      expect(p.joined).toEqual([{ number: 'Balcão', owner: 'Bia', loses: 'Ana' }]);
    }
    await merge(a, b);
    const [stay, gone] = stays === 1 ? [v1, v2] : [v2, v1];
    expect(await conv(gone)).toBeUndefined();
    expect(await conv(stay)).toMatchObject({ contactId: a, unreadCount: 2 });
  });

  it('an entry in a queue stays only where nothing keeps bots out (75-queue-bot 10)', async () => {
    const queueBotAt = new Date();
    const free = await two();
    await setConv(free.v2, { queueBotAt });
    await merge(free.a, free.b);
    expect(await conv(free.v2)).toMatchObject({ queueBotAt, botHold: false });
  });

  it('ends the bot of the one that goes; the other bot stays unless a switch is off', async () => {
    const start = (conversationId: string) =>
      system(async (tx) => {
        await tx
          .update(conversations)
          .set({ status: 'open', ownerType: 'bot' })
          .where(eq(conversations.id, conversationId));
        await tx.insert(botRuns).values({
          agencyId: id.agency,
          companyId: id.x,
          conversationId,
          agentName: 'Robô',
          flowVersion: 1,
          state: { step: 's', vars: {}, answers: [], retries: 0 },
        });
      });
    const active = () => system((tx) => tx.$count(botRuns, isNull(botRuns.endedAt)));
    const t = await two();
    await start(t.v1);
    await start(t.v2);
    await setConv(t.v1, { queueHold: true });
    await merge(t.a, t.b);
    expect(await active()).toBe(1);
    expect(await conv(t.v2)).toMatchObject({ ownerType: 'bot', queueHold: true });
    const runs = await system((tx) => tx.select().from(botRuns));
    expect(runs.map((r) => r.conversationId)).toEqual([t.v2, t.v2]);

    const [c3] = [await contact({ botDisabled: true })];
    await merge(t.a, c3 as string);
    expect(await active()).toBe(0);
    expect(await conv(t.v2)).toMatchObject({ status: 'waiting', ownerType: 'none' });
  });

  it('a held bot stays held after a round-robin take-back (25, review F2)', async () => {
    const { v1, v2, a, b } = await two();
    await setConv(v1, {
      status: 'open',
      ownerType: 'user',
      ownerUserId: id.ana,
      botHold: true,
      autoAssignedAt: new Date(Date.now() - 6 * 60_000),
      autoAssignedHold: false,
    });
    await setConv(v2, { botHold: true });
    await merge(a, b);
    expect(await conv(v1)).toMatchObject({ botHold: true, autoAssignedHold: true });
    await distributeAgency(app.db, { agencyId: id.agency, companyIds: [id.x] }, []);
    expect(await conv(v1)).toMatchObject({ status: 'waiting', botHold: true });
  });

  it('a chain of merges leads every old link to the last one', async () => {
    const { v1, v2, a, b } = await two();
    await merge(a, b);
    const c = await contact({ name: 'Final' });
    await merge(c, a);
    for (const old of [a, b]) {
      await expect(inX((tx) => getContact(tx, old, admin))).rejects.toMatchObject({
        detail: { movedTo: c },
      });
    }
    const left = (await conv(v1)) ? v1 : v2;
    expect(await contactOf(left)).toBe(c);
    const { items } = await inX((tx) => contactActivity(tx, c, admin));
    expect(items.filter((i) => i.action === 'contact.merge')).toHaveLength(2);
  });

  it('a message arriving during the merge lands on the kept contact, once', async () => {
    const { a, b } = await two();
    const { version } = await preview(a, b);
    const store = async (n: number): Promise<string> => {
      try {
        return await wrote(pn(NEW), { waMessageId: 'RACE' });
      } catch (err) {
        // the queue tries again
        if (n === 0) throw err;
        return store(n - 1);
      }
    };
    await Promise.all([inX((tx) => mergeContacts(tx, admin, a, b, version)), store(5)]);
    expect(await people()).toBe(1);
    const found = await system((tx) =>
      tx.select().from(messages).where(eq(messages.waMessageId, 'RACE')),
    );
    expect(found).toHaveLength(1);
    expect(await contactOf(found[0]?.conversationId as string)).toBe(a);
  });
});

describe('ids after a merge (criteria 8, 21, 22, 23)', () => {
  it('every id either had reaches the kept contact', async () => {
    const a = (await contactOf(await wrote(pn(OLD), { chatJidAlt: L1 }))) as string;
    const b = (await contactOf(await wrote(pn(NEW), { chatJidAlt: L2 }))) as string;
    await merge(a, b);
    for (const from of [pn(OLD), pn(NEW), L1, L2]) {
      expect(await contactOf(await wrote(from))).toBe(a);
    }
    expect(await people()).toBe(1);
  });

  it('LID only with an imported phone: the phone counts, unless the LID says otherwise', async () => {
    const setup = async () => {
      const k = await contact({ lid: L1 });
      await merge(k, await contact({ name: 'Rui', phone: NEW }));
      return k;
    };
    const k = await setup();
    expect(await contactOf(await wrote(pn(NEW), { chatJidAlt: L2 }))).not.toBe(k);
    await system(async (tx) => {
      await tx.delete(messages);
      await tx.delete(conversations);
      await tx.delete(contacts);
    });
    const again = await setup();
    // the other form of the number, without a LID
    expect(await contactOf(await wrote(pn(OLD)))).toBe(again);
    expect(await row(again)).toMatchObject({ jid: pn(OLD), lid: L1, phone: NEW });
    expect(await contactOf(await wrote(pn(NEW)))).toBe(again);
  });

  it('a typed phone alone is no id, and one that is changed stops being one', async () => {
    const k = await contact({ lid: L1 });
    await inX((tx) => updateContact(tx, k, ana, { phone: '11 98765-4321' }));
    expect((await row(k))?.phone).toBe(NEW);
    expect(await contactOf(await wrote(pn(NEW)))).not.toBe(k);

    const m = await contact({ lid: L2 });
    await merge(m, await contact({ phone: '5511955554444' }));
    expect(await system((tx) => tx.$count(contactWaIds, eq(contactWaIds.contactId, m)))).toBe(2);
    await inX((tx) => updateContact(tx, m, ana, { phone: '' }));
    expect(await system((tx) => tx.$count(contactWaIds, eq(contactWaIds.contactId, m)))).toBe(0);
    expect(await contactOf(await wrote(pn('5511955554444')))).not.toBe(m);
  });

  it('groups keep the name and the link under a former id', async () => {
    const a = await contact({ name: 'Rui', jid: pn(OLD) });
    await merge(a, await contact({ jid: pn(NEW) }));
    const book = await inX(async (tx) => {
      const g = await ensureGroup(
        tx,
        { agencyId: id.agency, companyId: id.x, numberId: id.n1 },
        '120363@g.us',
      );
      return nameBook(tx, g.id, [{ jid: pn(OLD) }, { jid: pn(NEW) }]);
    });
    for (const jid of [pn(OLD), pn(NEW)]) {
      expect(book.nameOf({ jid })).toBe('Rui');
      expect(book.contactOf(jid)).toBe(a);
    }
  });
});

describe('likely duplicates (criteria 14, 16)', () => {
  const list = (who = admin) => inX((tx) => listDuplicates(tx, who, id.x));
  const found = async () =>
    (await list()).items.map((i) => [i.reason, ...[i.a.id, i.b.id].sort()].join());
  const pair = (reason: string, a: string, b: string) => [reason, ...[a, b].sort()].join();

  it('by phone, by group and by full name; never two different people', async () => {
    expect(await list()).toEqual({ items: [], more: false });
    const p1 = await contact({ jid: pn(NEW), phone: NEW, name: 'Bia' });
    const p2 = await contact({ phone: OLD });
    const g1 = await contact({ lid: L1, name: 'Zé' });
    const g2 = await contact({ jid: pn('5521991112222') });
    await system(async (tx) => {
      const [g] = await tx
        .insert(waGroups)
        .values({ agencyId: id.agency, companyId: id.x, waNumberId: id.n1, jid: '1@g.us' })
        .returning();
      await tx.insert(waGroupParticipants).values({
        agencyId: id.agency,
        companyId: id.x,
        groupId: g?.id as string,
        jid: L1,
        altJid: pn('552191112222'),
      });
    });
    const n1 = await contact({ lid: L2, name: 'Maria  Souza' });
    const n2 = await contact({ phone: '5511900001111', name: 'maria souza' });
    // not duplicates: one first name, or two known phones, or two numbers
    await contact({ lid: '333333@lid', name: 'Maria' });
    await contact({ phone: '5511900002222', name: 'Maria' });
    await contact({ phone: '5511900003333', name: 'Ana Reis' });
    await contact({ phone: '5511900004444', name: 'Ana Reis' });
    await system((tx) =>
      tx.update(contacts).set({ name: 'Maria Souza' }).where(eq(contacts.id, n1)),
    );
    expect((await found()).sort()).toEqual(
      [pair('phone', p1, p2), pair('group', g1, g2), pair('name', n1, n2)].sort(),
    );
    await expect(list(ana)).rejects.toEqual(code('forbidden'));

    await inX((tx) => dismissDuplicate(tx, admin, n2, n1));
    await inX((tx) => dismissDuplicate(tx, admin, n1, n2));
    expect(await found()).toHaveLength(2);
    expect(
      await system((tx) => tx.$count(auditLog, eq(auditLog.action, 'contact.not_duplicate'))),
    ).toBe(1);
    await merge(n1, n2);
    expect(await system((tx) => tx.$count(contactDistinct))).toBe(0);
  });

  it('a pair said to be two people stays off the list after one of them is merged', async () => {
    const a = await contact({ phone: NEW, name: 'A' });
    const b = await contact({ phone: OLD, name: 'B' });
    await inX((tx) => dismissDuplicate(tx, admin, a, b));
    const c = await contact({ lid: L1 });
    await merge(c, b);
    expect(await found()).toEqual([]);
  });
});

describe('correcting a phone (criteria 17-20)', () => {
  const phone = (contactId: string, value: string | null, who = ana) =>
    inX((tx) => updateContact(tx, contactId, who, { phone: value }));

  it('saves it as "Novo contato" does, with both values in the activity', async () => {
    const a = await contact({ name: 'Rui', phone: '5511987654329' });
    await phone(a, '(11) 98765-4321');
    expect((await row(a))?.phone).toBe(NEW);
    const { items } = await inX((tx) => contactActivity(tx, a, ana));
    expect(items[0]?.detail).toEqual({
      changes: [{ field: 'Telefone', from: '5511987654329', to: NEW }],
    });
    expect(await phone(a, NEW)).toBeNull();
    await expect(phone(a, 'ramal 12')).rejects.toEqual(code('invalid_phone'));
    await expect(phone(a, '')).rejects.toEqual(code('invalid_phone'));
  });

  it('refuses the phone of another contact, in either form', async () => {
    const a = await contact({ phone: '5511987654329' });
    const b = await contact({ jid: pn(OLD) });
    await expect(phone(a, NEW)).rejects.toMatchObject({
      status: 409,
      code: 'contact_exists',
      detail: { contactId: b },
    });
  });

  it('a number that comes from WhatsApp changes only its form', async () => {
    const a = await contact({ jid: pn(OLD), phone: OLD });
    await phone(a, NEW);
    expect(await row(a)).toMatchObject({ phone: NEW, jid: pn(OLD) });
    await expect(phone(a, '5511987654329')).rejects.toEqual(code('phone_of_whatsapp'));
    await expect(phone(a, null)).rejects.toEqual(code('invalid_phone'));
  });
});

it('other companies see no trace of a merge', async () => {
  const a = await contact({ lid: L1 });
  await merge(a, await contact({ phone: NEW }));
  const seen = await inX(
    async (tx) => [
      await tx.select().from(contactWaIds),
      await tx.select().from(mergedRecords).orderBy(asc(mergedRecords.oldId)),
    ],
    [id.y],
  );
  expect(seen).toEqual([[], []]);
});

import { allowConnections } from './helpers.js';
// 93-privacy S4, S5 and S7: the copy of a person's data, the requests with their deadlines, and who receives data.

import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Tx } from '../src/client.js';
import { mergeContacts, previewMerge } from '../src/contact-merge.js';
import { deleteContact } from '../src/contacts.js';
import { eraseContact } from '../src/erasure.js';
import { ingestInbound } from '../src/inbox.js';
import {
  claimPersonData,
  personDataDone,
  personMessages,
  planPersonData,
} from '../src/person-data.js';
import { createPersonKeys } from '../src/person-keys.js';
import {
  closeRequest,
  companyPrivacy,
  listRequests,
  recipientsOf,
  registerRequest,
  savePrivacy,
} from '../src/privacy-requests.js';
import {
  aiAgents,
  aiConnections,
  auditLog,
  botAgents,
  botRuns,
  companies,
  contacts,
  customFields,
  messages,
  privacyRequests,
  storeOrders,
  waGroupParticipants,
  waGroups,
  waNumbers,
} from '../src/schema.js';
import { type Fixture, startFixture } from './store-fixture.js';

let f: Fixture;
let number = '';
let seq = 0;
const PHONE = '5511987654321';
const JID = `${PHONE}@s.whatsapp.net`;
const OTHER = '5511911112222@s.whatsapp.net';
const GROUP = '120363000000000001@g.us';
const personKeys = createPersonKeys('s'.repeat(40));

beforeAll(async () => {
  f = await startFixture();
  const [n] = await f.asOwner((tx) =>
    tx
      .insert(waNumbers)
      .values({ agencyId: f.id.agency, companyId: f.id.x, label: 'Shop' })
      .returning(),
  );
  number = n?.id as string;
});
afterAll(() => f.stop());
beforeEach(async () => {
  await f.asOwner(async (tx) => {
    await tx.execute(
      sql`truncate privacy_requests, erasures, file_deletions, audit_log, conversations, wa_groups, ai_agents cascade`,
    );
    await tx.delete(botAgents);
    await tx.delete(aiConnections);
    await tx.update(companies).set({ privacy: {} });
  });
  await f.reset();
});

const said = (chatJid: string, over: Partial<Parameters<typeof ingestInbound>[1]> = {}) => {
  seq += 1;
  return ingestInbound(
    f.app.db,
    {
      agencyId: f.id.agency,
      companyId: f.id.x,
      numberId: number,
      waMessageId: `P${seq}`,
      chatJid,
      fromMe: false,
      timestamp: Math.floor(Date.now() / 1000) - 60 + seq,
      kind: 'text',
      text: 'hello',
      ...over,
    },
    { personKeys },
  );
};
const day = (offset: number) => {
  const d = new Date(Date.now() - 3 * 3600_000);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};

describe('requests (17 to 21)', () => {
  const register = (contactId: string, over: object = {}) =>
    f.inX((tx) =>
      registerRequest(tx, f.admin, f.id.x, {
        contactId,
        kind: 'erasure',
        receivedOn: '2026-01-31',
        ...over,
      }),
    );

  it('take the day of who registers, wherever they are, and not a later one', async () => {
    const id = await f.contact({ name: 'Early' });
    const day = (hours: number) =>
      new Date(Date.now() + hours * 3_600_000).toISOString().slice(0, 10);
    await register(id, { kind: 'other', receivedOn: day(14) });
    await expect(register(id, { kind: 'other', receivedOn: day(14 + 24) })).rejects.toMatchObject({
      code: 'date_in_future',
    });
  });
  const list = () => f.inX((tx) => listRequests(tx, f.admin, f.id.x));

  it('has the deadline of the law of the company, and lists open ones first', async () => {
    const id = await f.contact({ name: 'A', phone: PHONE });
    const first = await register(id);
    await f.inX((tx) =>
      savePrivacy(tx, f.admin, f.id.x, {
        law: 'gdpr',
        controller: ' Shop Ltd ',
        contactEmail: 'dpo@shop.test',
        basis: 'contract',
      }),
    );
    await register(id, { kind: 'access' });
    await register(id, { kind: 'copy', receivedOn: day(0) });
    await f.inX((tx) => closeRequest(tx, f.admin, first.id, 'identity'));
    const { items, total } = await list();
    expect(total).toBe(3);
    expect(items.map((r) => [r.kind, r.dueOn > r.receivedOn, r.late, r.outcome])).toEqual([
      ['access', true, true, null],
      ['copy', true, false, null],
      ['erasure', true, false, 'identity'],
    ]);
    expect(items[0]).toMatchObject({ dueOn: '2026-02-28', contact: { id, name: 'A' } });
    expect(items[2]).toMatchObject({ dueOn: '2026-02-15', closedByName: 'Ana' });
    expect(await f.inX((tx) => companyPrivacy(tx, f.admin, f.id.x))).toMatchObject({
      details: {
        law: 'gdpr',
        controller: 'Shop Ltd',
        contactEmail: 'dpo@shop.test',
        basis: 'contract',
      },
      open: 2,
    });
  });

  it('refuses a day to come, a contact of another company, closing twice and an attendant', async () => {
    const id = await f.contact();
    await expect(register(id, { receivedOn: day(2) })).rejects.toMatchObject({ status: 422 });
    const y = await f.contact({ companyId: f.id.y });
    await expect(register(y)).rejects.toMatchObject({ status: 404 });
    const r = await register(id);
    await f.inX((tx) => closeRequest(tx, f.admin, r.id, 'done'));
    await expect(f.inX((tx) => closeRequest(tx, f.admin, r.id, 'done'))).rejects.toMatchObject({
      code: 'request_closed',
    });
    const who = { ...f.admin, roleIn: () => 'agent' as const };
    for (const run of [
      (tx: Tx) => listRequests(tx, who, f.id.x),
      (tx: Tx) => companyPrivacy(tx, who, f.id.x),
      (tx: Tx) => closeRequest(tx, who, r.id, 'done'),
      (tx: Tx) => claimPersonData(tx, who, id),
      (tx: Tx) => planPersonData(tx, who, id),
    ]) {
      await expect(f.inX<unknown>(run)).rejects.toMatchObject({ status: 403 });
    }
  });

  it('is closed by what it asked for, stays after the person is gone, and follows a merge', async () => {
    const id = await f.contact({ name: 'A', phone: PHONE });
    const other = await f.contact({ name: 'B', phone: null });
    await register(other);
    const { version } = await f.inX((tx) => previewMerge(tx, f.admin, id, other));
    await f.inX((tx) => mergeContacts(tx, f.admin, id, other, version));
    expect((await list()).items[0]?.contact?.id).toBe(id);
    await f.inX((tx) => personDataDone(tx, f.admin, id));
    await f.inX((tx) =>
      eraseContact(tx, f.admin, id, { personKeys, seen: { name: 'A', phone: PHONE } }),
    );
    const { items } = await list();
    expect(items.map((r) => [r.kind, r.outcome, r.contact]).sort()).toEqual([
      ['copy', 'done', null],
      ['erasure', 'done', null],
    ]);
    const gone = await f.contact({ name: 'C' });
    await register(gone, { kind: 'other' });
    await f.inX((tx) => deleteContact(tx, gone, f.admin));
    expect((await list()).items[0]).toMatchObject({ kind: 'other', contact: null, outcome: null });
    // no name anywhere in them
    const rows = await f.asOwner((tx) => tx.select().from(privacyRequests));
    expect(JSON.stringify(rows)).not.toContain(PHONE);
  });
});

describe('the copy (14, 15)', () => {
  it('has what is stored of the person, the team without names and nobody else', async () => {
    const [field] = await f.asOwner((tx) =>
      tx.select().from(customFields).where(eq(customFields.companyId, f.id.x)),
    );
    await said(JID, { pushName: 'Ana Lima', text: 'I want one' });
    const [c] = await f.asOwner((tx) => tx.select().from(contacts).where(eq(contacts.jid, JID)));
    const id = c?.id as string;
    await f.asOwner((tx) =>
      tx
        .update(contacts)
        .set({ customFields: { [field?.key as string]: 'a@lima.test' } })
        .where(eq(contacts.id, id)),
    );
    await said(GROUP, {
      sender: { jid: JID, pushName: 'Ana Lima' },
      text: 'ask @5511911112222 and @5511987654321',
    });
    await said(GROUP, { sender: { jid: OTHER, pushName: 'Joana' }, text: 'words of Joana' });
    await said(OTHER, { text: 'private of Joana', pushName: 'Joana' });
    const [chat] = await f.asOwner((tx) =>
      tx.select().from(messages).where(eq(messages.text, 'I want one')),
    );
    const base = {
      agencyId: f.id.agency,
      companyId: f.id.x,
      waNumberId: number,
      conversationId: chat?.conversationId as string,
      direction: 'out',
      authorType: 'user',
      authorUserId: f.id.user,
    } as const;
    await f.asOwner((tx) =>
      tx.insert(messages).values([
        {
          ...base,
          kind: 'image',
          payload: {
            caption: 'the photo',
            media: { key: 'secret/key', mimetype: 'image/jpeg', fileName: '../../e vil.jpg' },
          },
        },
        {
          ...base,
          direction: 'internal',
          kind: 'note',
          text: 'likes blue',
          createdAt: new Date(Date.now() + 1000),
        },
        {
          ...base,
          direction: 'internal',
          authorType: 'system',
          kind: 'event',
          text: 'Ana took it',
        },
      ]),
    );
    await f.deal(id, { title: 'Blue one' });

    const plan = await f.inX((tx) => planPersonData(tx, f.admin, id));
    const page = await f.inX((tx) => personMessages(tx, plan, 0));
    expect(page.files).toEqual([{ key: 'secret/key', path: 'files/00002-_.._e vil.jpg' }]);
    expect(page.items).toMatchObject([
      { from: 'person', kind: 'text', text: 'I want one' },
      { from: 'team', kind: 'image', caption: 'the photo', file: page.files[0]?.path },
      { from: 'team', kind: 'note', text: 'likes blue' },
      { from: 'person', text: 'ask @… and @5511987654321' },
    ]);
    expect(plan.head).toMatchObject({
      format: 'superbaileys-person/v1',
      company: { name: 'X', law: 'lgpd' },
      contact: { name: 'Ana Lima', phone: PHONE, fields: [{ value: 'a@lima.test' }] },
      conversations: [{ number: 'Shop' }],
      deals: [{ title: 'Blue one' }],
    });
    const all = JSON.stringify([plan.head, page.items]);
    for (const word of ['Joana', '5511911112222', 'secret/key', f.id.user, 'Ana took it']) {
      expect(all).not.toContain(word);
    }
    // a message that left the person before its page was read is not theirs to have
    await f.asOwner((tx) => tx.delete(messages).where(eq(messages.text, 'I want one')));
    await expect(f.inX((tx) => personMessages(tx, plan, 0))).rejects.toMatchObject({
      code: 'contact_changed',
    });
  });

  it('has places, votes, reactions, groups and answers to a bot, of the person only', async () => {
    await said(JID, {
      kind: 'location',
      location: { latitude: -27.5, longitude: -48.5 },
    });
    const card = (name: string, phone: string) => ({ name, phones: [phone] });
    await said(JID, {
      kind: 'contact',
      text: 'Joana: +5511911112222',
      special: {
        type: 'contacts',
        contacts: [card('Joana', '+5511911112222'), card('Ana', `+${PHONE}`)],
      },
    });
    await said(GROUP, { sender: { jid: OTHER, pushName: 'Joana' }, text: 'words of Joana' });
    const [c] = await f.asOwner((tx) => tx.select().from(contacts).where(eq(contacts.jid, JID)));
    await f.asOwner(async (tx) => {
      const [place] = await tx.select().from(messages).where(eq(messages.kind, 'location'));
      const cast = {
        reactions: { [JID]: 'heart', [OTHER]: 'joanas', me: 'thumb' },
        votes: {
          [JID]: { options: ['Blue'], at: '2026-01-01T00:00:00.000Z' },
          [OTHER]: { options: ['Red'], at: '2026-01-01T00:00:00.000Z' },
        },
      };
      await tx
        .update(messages)
        .set({ payload: sql`${messages.payload} || ${JSON.stringify(cast)}::jsonb` })
        .where(eq(messages.text, 'words of Joana'));
      const [group] = await tx.select().from(waGroups);
      const of = { agencyId: f.id.agency, companyId: f.id.x };
      await tx
        .insert(waGroupParticipants)
        .values({ ...of, groupId: group?.id as string, jid: JID });
      await tx.insert(botRuns).values({
        ...of,
        conversationId: place?.conversationId as string,
        agentName: 'Bot',
        flowVersion: 1,
        state: { vars: { token: 'hidden' }, answers: [{ question: 'Size?', answer: 'M' }] },
      });
    });
    const plan = await f.inX((tx) => planPersonData(tx, f.admin, c?.id as string));
    const { items } = await f.inX((tx) => personMessages(tx, plan, 0));
    expect(items).toMatchObject([
      { conversation: 1, location: { latitude: -27.5, longitude: -48.5 } },
      { text: null, details: { contacts: [{ name: 'Ana' }], others: 1 } },
    ]);
    expect(plan.head).toMatchObject({
      groups: [{}],
      groupReactions: [
        {
          reactions: [{ from: 'person', emoji: 'heart' }],
          vote: { options: ['Blue'] },
        },
      ],
      botAnswers: [{ question: 'Size?', answer: 'M' }],
    });
    const all = JSON.stringify([plan.head, items]);
    for (const word of ['Joana', '5511911112222', 'joanas', 'thumb', 'Red', 'hidden']) {
      expect(all).not.toContain(word);
    }
  });

  it("has the store's orders field by field, and the buyer only when it is them", async () => {
    const id = await f.contact({ name: 'Ana Lima', phone: PHONE });
    const order = (number: number, whatsapp: string) => ({
      agencyId: f.id.agency,
      companyId: f.id.x,
      storeId: f.id.store,
      origin: 'shop',
      number,
      version: 1,
      status: 'paid',
      contactId: id,
      contactVia: 'person',
      wasPaid: true,
      orderedAt: new Date(),
      data: {
        items: [{ name: 'Mug', quantity: 1 }],
        totalCents: 100,
        panelUrl: 'https://store.test/admin/1',
        customer: { name: 'Buyer', whatsapp, email: null },
      },
    });
    await f.asOwner((tx) =>
      tx.insert(storeOrders).values([order(1, PHONE), order(2, '5511911112222')]),
    );
    const { head } = await f.inX((tx) => planPersonData(tx, f.admin, id));
    const orders = head.orders as { number: number; customer?: object }[];
    expect(orders.map((o) => [o.number, !!o.customer]).sort()).toEqual([
      [1, true],
      [2, false],
    ]);
    expect(JSON.stringify(orders)).not.toContain('store.test');
  });

  it('is in the log, and its row loses the person with an erasure', async () => {
    const id = await f.contact({ name: 'Zilda', phone: PHONE });
    await f.inX((tx) => claimPersonData(tx, f.admin, id));
    await f.inX((tx) =>
      eraseContact(tx, f.admin, id, { personKeys, seen: { name: 'Zilda', phone: PHONE } }),
    );
    const rows = await f.asOwner((tx) => tx.select().from(auditLog));
    expect(rows.find((r) => r.action === 'contact.data_export')?.detail).toEqual({ erased: true });
  });
});

describe('who receives data (27)', () => {
  it('lists what is on, once each, with its address', async () => {
    const of = { agencyId: f.id.agency, companyId: f.id.x };
    await f.asOwner(async (tx) => {
      const [c] = await tx
        .insert(aiConnections)
        .values({
          agencyId: f.id.agency,
          name: 'Main',
          preset: 'openai',
          baseUrl: 'https://api.openai.com/v1',
        })
        .returning();
      await allowConnections(tx);
      await tx
        .insert(aiAgents)
        .values(['a', 'b'].map((name) => ({ ...of, name, connectionId: c?.id as string })));
      const step = (url: string) => ({ type: 'http', method: 'GET', url, next: null });
      await tx.insert(botAgents).values([
        {
          ...of,
          name: 'on',
          active: true,
          flow: {
            version: 2,
            steps: {
              x: step('https://erp.test/orders?x={{telefone}}'),
              y: step('https://{{host}}/a'),
            },
          },
        },
        { ...of, name: 'off', flow: { version: 2, steps: { x: step('https://off.test') } } },
      ]);
    });
    const list = await f.inX((tx) => recipientsOf(tx, f.id.x));
    expect(list.filter((r) => r.kind !== 'store')).toEqual([
      { kind: 'ai', name: 'Main', host: 'api.openai.com' },
      // both agents read pages through the global default (96-global-tool-defaults criterion 5)
      { kind: 'web_page', name: '', host: null },
      { kind: 'http', name: '', host: 'erp.test' },
      { kind: 'http', name: '', host: null },
    ]);
    expect(list.filter((r) => r.kind === 'store')).toHaveLength(1);
  });
});

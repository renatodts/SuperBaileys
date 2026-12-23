// 68-contact-names: names and phones WhatsApp sends apart from messages (AD-087).

import type { WaContactName } from '@superbaileys/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runCrmTool } from '../src/ai-crm.js';
import { applyEffects, runContext } from '../src/bot.js';
import { createDb, type DbHandle } from '../src/client.js';
import { listDuplicates, mergeContacts } from '../src/contact-merge.js';
import {
  applyContactNames,
  customerName,
  forgetContactNames,
  lacksContactNames,
  lidsWithoutPhone,
  markContactNamesRead,
} from '../src/contact-names.js';
import { getContact } from '../src/contacts.js';
import { findOrCreateContact, getConversation, ingestInbound } from '../src/inbox.js';
import {
  agencies,
  companies,
  contacts,
  contactWaIds,
  conversations,
  users,
  waContactNames,
  waNumbers,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { agency: '', x: '', y: '', nx: '', ny: '' };
const PN = '5511987654321@s.whatsapp.net';
const PN2 = '5511911112222@s.whatsapp.net';
const LID = '111111@lid';
const LID2 = '222222@lid';
const MASTER = '00000000-0000-4000-8000-000000000001';
const master = { id: MASTER, name: 'M', roleIn: () => 'admin' } as never;

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 6 });
  await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    if (!a) throw new Error('seed');
    await tx.insert(users).values({ id: MASTER, name: 'M', email: 'm@x.com', passwordHash: 'x' });
    const cos = await tx
      .insert(companies)
      .values(['X', 'Y'].map((name) => ({ agencyId: a.id, name })))
      .returning();
    const nums = await tx
      .insert(waNumbers)
      .values(cos.map((c) => ({ agencyId: a.id, companyId: c.id, label: c.name })))
      .returning();
    Object.assign(id, {
      agency: a.id,
      x: cos[0]?.id,
      y: cos[1]?.id,
      nx: nums[0]?.id,
      ny: nums[1]?.id,
    });
  });
});
beforeEach(() =>
  withSystem(owner.db, async (tx) => {
    await tx.delete(conversations);
    await tx.delete(contacts);
    await tx.delete(waContactNames);
    await tx.update(waNumbers).set({ contactsReadAt: null });
  }),
);
afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const number = () => ({ id: id.nx, agencyId: id.agency, companyId: id.x });
const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);
const names = (...entries: WaContactName[]) =>
  applyContactNames(app.db, {
    type: 'wa.contact.names',
    numberId: id.nx,
    agencyId: id.agency,
    companyId: id.x,
    at: new Date().toISOString(),
    entries,
  });
let seq = 0;
const message = (chatJid: string, extra: Record<string, unknown> = {}) =>
  ingestInbound(app.db, {
    numberId: id.nx,
    agencyId: id.agency,
    companyId: id.x,
    waMessageId: `M${++seq}`,
    chatJid,
    fromMe: false,
    timestamp: Math.floor(Date.now() / 1000),
    kind: 'text',
    text: 'oi',
    ...extra,
  });
const all = () =>
  withSystem(owner.db, (tx) => tx.select().from(contacts).orderBy(contacts.createdAt));
const only = async () => {
  const rows = await all();
  expect(rows).toHaveLength(1);
  return rows[0] as (typeof rows)[number];
};

describe('stored names (criterion 2)', () => {
  it('creates no contact, keeps what a later entry lacks, and a repeat changes nothing', async () => {
    expect(await names({ waId: PN, saved: 'Maria Padaria' }, { waId: PN, push: 'Mari' })).toBe(0);
    await names({ waId: PN, altId: LID });
    const read = () => withSystem(owner.db, (tx) => tx.select().from(waContactNames));
    const [row] = await read();
    expect(row).toMatchObject({ altId: LID, savedName: 'Maria Padaria', pushName: 'Mari' });
    await names({ waId: PN, altId: LID });
    expect((await read())[0]?.updatedAt).toEqual(row?.updatedAt);
    expect(await all()).toHaveLength(0);
  });

  it('is not seen by another company', async () => {
    await names({ waId: PN, saved: 'Maria' });
    const seen = await withTenant(app.db, { agencyId: id.agency, companyIds: [id.y] }, (tx) =>
      tx.select().from(waContactNames),
    );
    expect(seen).toHaveLength(0);
    await ingestInbound(app.db, {
      numberId: id.ny,
      agencyId: id.agency,
      companyId: id.y,
      waMessageId: 'Y1',
      chatJid: PN,
      fromMe: false,
      timestamp: 1,
      kind: 'text',
      text: 'oi',
    });
    expect((await only()).name).toBeNull();
  });
});

describe('contacts that exist (criteria 3, 5)', () => {
  it('names an unnamed contact, saved before own, and never replaces a name', async () => {
    await message(PN, { fromMe: true });
    expect(await names({ waId: PN, saved: 'Maria Padaria', push: 'Mari' })).toBe(1);
    expect(await only()).toMatchObject({ name: 'Maria Padaria', pushName: 'Mari' });
    await names({ waId: PN, saved: 'Outra' });
    expect((await only()).name).toBe('Maria Padaria');
  });

  it('keeps a name the person or the team gave', async () => {
    await message(PN, { pushName: 'Mari' });
    await names({ waId: PN, saved: 'Maria Padaria' });
    expect((await only()).name).toBe('Mari');
  });

  it('gives a LID-only contact its phone, and the name stored under that phone', async () => {
    await message(LID, { fromMe: true });
    await names({ waId: PN, saved: 'Maria' });
    expect((await only()).name).toBeNull();
    expect(await names({ waId: LID, altId: PN })).toBe(1);
    expect(await only()).toMatchObject({ jid: PN, phone: '5511987654321', name: 'Maria' });
    expect(await names({ waId: LID, altId: PN })).toBe(0);
  });

  it('names a LID-only contact from the phone when the pair came first', async () => {
    await names({ waId: LID, altId: PN });
    await message(LID, { fromMe: true });
    await names({ waId: PN, saved: 'Maria' });
    expect(await only()).toMatchObject({ jid: PN, name: 'Maria' });
  });

  it('only shows the phone another contact holds, and the pair is a likely duplicate', async () => {
    await message(PN, { pushName: 'Mari' });
    await message(LID, { fromMe: true });
    await names({ waId: LID, altId: PN });
    const rows = await all();
    const lidOnly = rows.find((r) => r.lid === LID);
    expect(lidOnly).toMatchObject({ jid: null, phone: '5511987654321' });
    const dup = await inX((tx) => listDuplicates(tx, master, id.x));
    expect(dup.items).toHaveLength(1);
  });

  it('reaches a contact by an id a merge kept, but not by one made from a typed phone', async () => {
    await message(LID, { fromMe: true });
    await message(LID2, { fromMe: true });
    const rows = await all();
    await withSystem(owner.db, (tx) =>
      tx.insert(contactWaIds).values([
        {
          agencyId: id.agency,
          companyId: id.x,
          contactId: rows[0]?.id as string,
          waId: PN,
          seen: true,
        },
        {
          agencyId: id.agency,
          companyId: id.x,
          contactId: rows[1]?.id as string,
          waId: PN2,
          seen: false,
        },
      ]),
    );
    await names({ waId: PN, saved: 'Certa' }, { waId: PN2, saved: 'Errada' });
    expect((await all()).map((r) => r.name)).toEqual(['Certa', null]);
  });
});

describe('contacts made after (criterion 4)', () => {
  it('takes the saved name before the name of the message', async () => {
    await names({ waId: PN, saved: 'Maria Padaria' });
    await message(PN, { pushName: 'Mari' });
    expect(await only()).toMatchObject({
      name: 'Maria Padaria',
      savedName: 'Maria Padaria',
      pushName: 'Mari',
    });
  });

  it('takes the message name, then the stored own name', async () => {
    await names({ waId: PN, push: 'Antigo' }, { waId: PN2, push: 'Beto' });
    await message(PN, { pushName: 'Novo' });
    await message(PN2, { fromMe: true });
    expect((await all()).map((r) => r.name)).toEqual(['Novo', 'Beto']);
  });

  it('puts a LID chat on the contact that holds the paired phone', async () => {
    await message(PN, { pushName: 'Mari' });
    await names({ waId: LID, altId: PN });
    await message(LID);
    expect(await only()).toMatchObject({ jid: PN, lid: LID });
  });

  it('a batch waits for a message being stored, so no name is lost between them', async () => {
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    let created = () => {};
    const ready = new Promise<void>((r) => {
      created = r;
    });
    const ingest = inX(async (tx) => {
      await findOrCreateContact(tx, {
        agencyId: id.agency,
        companyId: id.x,
        chatJid: PN,
        fromMe: true,
      });
      created();
      await held;
    });
    await ready;
    const batch = names({ waId: PN, saved: 'Maria' });
    await new Promise((r) => setTimeout(r, 150));
    release();
    await Promise.all([ingest, batch]);
    expect((await only()).name).toBe('Maria');
  });
});

describe('what the customer may read (criterion 9)', () => {
  const context = async () => {
    const c = await only();
    return (await inX((tx) => runContext(tx, c))).name;
  };

  const aiReads = async () => {
    const c = await only();
    const call = {
      agencyId: id.agency,
      companyId: id.x,
      contactId: c.id,
      crm: { fields: [], tags: [], stages: [] },
      offered: ['read_contact'],
      group: null,
    } as never;
    const ref = {
      agencyId: id.agency,
      companyId: id.x,
      conversationId: MASTER,
      runId: MASTER,
    } as never;
    return `${(await runCrmTool(app.db, ref, call, 'read_contact', {})).content}\n`;
  };

  it('is never the address book name: the own name, else nothing', async () => {
    await names({ waId: PN, saved: 'João Caloteiro' });
    const changed = await message(PN, { fromMe: true });
    expect(await context()).toBeNull();
    expect(await aiReads()).toContain('Nome: (sem nome)');
    await message(PN, { pushName: 'João' });
    expect(await aiReads()).toContain('Nome: João\n');
    expect(await context()).toBe('João');
    expect((await only()).name).toBe('João Caloteiro');
    const detail = await inX(async (tx) => getContact(tx, (await only()).id, master));
    expect(detail).toMatchObject({ name: 'João Caloteiro', customerName: 'João' });
    const view = await inX((tx) => getConversation(tx, changed?.conversationId as string, master));
    expect(view).toMatchObject({ contact: { name: 'João Caloteiro', customerName: 'João' } });
  });

  it('is the address book name once the customer says it to the bot', async () => {
    await names({ waId: PN, saved: 'João' });
    await message(PN, { fromMe: true });
    const c = await only();
    await inX((tx) => applyEffects(tx, c, 'Bia', [{ type: 'setName', value: 'João' }]));
    expect(await context()).toBe('João');
  });

  it('is the name typed by the team or given to a webhook', async () => {
    await names({ waId: PN, saved: 'João Caloteiro' });
    await inX((tx) =>
      findOrCreateContact(tx, {
        agencyId: id.agency,
        companyId: id.x,
        chatJid: PN,
        fromMe: false,
        givenName: 'João Silva',
      }),
    );
    expect(await context()).toBe('João Silva');
    expect(customerName({ name: 'Ana', savedName: 'Aninha', pushName: 'A' })).toBe('Ana');
  });

  it('keeps where the name came from through a merge', async () => {
    await message(PN, { fromMe: true });
    await names({ waId: LID, saved: 'Apelido' });
    await message(LID, { fromMe: true });
    const rows = await all();
    const keep = rows.find((r) => r.jid)?.id as string;
    const other = rows.find((r) => r.lid)?.id as string;
    await withSystem(owner.db, async (tx) => {
      const { previewMerge } = await import('../src/contact-merge.js');
      const p = await previewMerge(tx, master, keep, other);
      await mergeContacts(tx, master, keep, other, p.version);
    });
    expect((await only()).name).toBe('Apelido');
    expect(await context()).toBeNull();
  });
});

describe('contacts already stored (criteria 6, 7, 10)', () => {
  it('lists only this number conversations with no phone id', async () => {
    await message(LID, { fromMe: true });
    await message(PN, { fromMe: true });
    expect(await lidsWithoutPhone(app.db, number())).toEqual([LID]);
    expect(
      await lidsWithoutPhone(app.db, { id: id.ny, agencyId: id.agency, companyId: id.y }),
    ).toEqual([]);
  });

  it('marks the read once, and an unlink forgets names and mark but not the contacts', async () => {
    expect(await lacksContactNames(app.db, number())).toBe(true);
    await markContactNamesRead(app.db, number());
    expect(await lacksContactNames(app.db, number())).toBe(false);
    await message(PN, { fromMe: true });
    await names({ waId: PN, saved: 'Maria' });
    await inX((tx) => forgetContactNames(tx, number()));
    expect(await lacksContactNames(app.db, number())).toBe(true);
    const late = {
      type: 'wa.contact.names' as const,
      numberId: id.nx,
      agencyId: id.agency,
      companyId: id.x,
      at: new Date(Date.now() - 60_000).toISOString(),
      entries: [{ waId: PN2, saved: 'Antiga' }],
    };
    expect(await applyContactNames(app.db, late)).toBe(0);
    const left = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(waContactNames)
        .where(and(eq(waContactNames.numberId, id.nx))),
    );
    expect(left).toHaveLength(0);
    expect((await only()).name).toBe('Maria');
  });
});

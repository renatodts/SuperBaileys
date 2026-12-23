// 61-crm-tools: conversations started from a contact, the export, the tag filter of the inbox, the
// photo's bookkeeping and the new field types where they are stored.

import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pickedNames } from '../src/ai-crm.js';
import { applyEffects, runContext } from '../src/bot.js';
import { createDb, type DbHandle } from '../src/client.js';
import { mergeContacts, previewMerge } from '../src/contact-merge.js';
import { claimPhoto, photoObject, photoVersion, savePhoto } from '../src/contact-photo.js';
import {
  createField,
  deleteContact,
  exportContacts,
  getContact,
  importContacts,
  updateContact,
  updateField,
} from '../src/contacts.js';
import { decodeCsv, parseCsv } from '../src/contacts-csv.js';
import {
  type Actor,
  getConversation,
  ingestInbound,
  listConversations,
  listMessages,
  postMessage,
} from '../src/inbox.js';
import { distributeAgency } from '../src/queues.js';
import {
  agencies,
  auditLog,
  companies,
  companyMembers,
  contacts,
  contactTags,
  contactWaIds,
  conversations,
  customFields,
  messages,
  tags,
  users,
  waNumbers,
} from '../src/schema.js';
import { startConversation } from '../src/start-conversation.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { agency: '', x: '', y: '', n1: '', n2: '', ny: '', admin: '', ana: '', bia: '' };
const PHONE = '5511987654321';
const pn = (digits: string) => `${digits}@s.whatsapp.net`;
const JID = pn('551187654321');
const LID = '111111@lid';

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
    const number = (label: string, company: number) => ({
      agencyId: a.id,
      companyId: cos[company]?.id as string,
      label,
      desiredState: 'running' as const,
      status: 'connected' as const,
    });
    const nums = await tx
      .insert(waNumbers)
      .values([number('Balcão', 0), number('Suporte', 0), number('Outra', 1)])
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
      ny: nums[2]?.id,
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
    for (const t of [messages, conversations, contacts, tags, customFields, auditLog]) {
      await tx.delete(t);
    }
    await tx.update(waNumbers).set({ desiredState: 'running', status: 'connected' });
  });
});

const person = (key: 'admin' | 'ana' | 'bia', name: string): Actor => ({
  get id() {
    return id[key];
  },
  name,
  roleIn: (c) => (c === id.x ? (key === 'admin' ? 'admin' : 'agent') : null),
});
const admin = person('admin', 'Dora');
const ana = person('ana', 'Ana');
const bia = person('bia', 'Bia');
const code = (c: string) => expect.objectContaining({ code: c });

type NewContact = Partial<typeof contacts.$inferInsert>;
const contact = (over: NewContact = {}) =>
  system(async (tx) => {
    const [c] = await tx
      .insert(contacts)
      .values({ agencyId: id.agency, companyId: id.x, ...over })
      .returning();
    return c?.id as string;
  });
const row = (contactId: string) =>
  system(async (tx) => {
    const [c] = await tx.select().from(contacts).where(eq(contacts.id, contactId));
    return c;
  });
let seq = 0;
const inbound = (chatJid: string, over: Record<string, unknown> = {}) =>
  inX((tx) =>
    ingestInbound(tx, {
      agencyId: id.agency,
      companyId: id.x,
      numberId: id.n1,
      waMessageId: `m${++seq}`,
      chatJid,
      altJid: null,
      fromMe: false,
      pushName: 'Cliente',
      timestamp: Math.floor(Date.now() / 1000) + seq,
      kind: 'text',
      text: 'oi',
      ...over,
    } as Parameters<typeof ingestInbound>[1]),
  );
const start = (
  contactId: string,
  who = ana,
  answer?: Parameters<typeof startConversation>[4],
  number = id.n1,
) => inX((tx) => startConversation(tx, who, contactId, number, answer));
const found = { phone: PHONE, found: { jid: JID, lid: LID } };

describe('S1: start a conversation', () => {
  it('creates it open and owned by who started it, with a line in the timeline (3)', async () => {
    const c = await contact({ name: 'Zé', phone: PHONE, jid: JID });
    const r = await start(c);
    if (r.kind !== 'done') throw new Error('asked');
    expect(r.created).toBe(true);
    const conv = await inX((tx) => getConversation(tx, r.id, ana));
    expect(conv).toMatchObject({ status: 'open', owner: { type: 'user', id: id.ana } });
    const { items } = await inX((tx) => listMessages(tx, r.id));
    expect(items.map((m) => m.event?.event)).toEqual(['start']);
    const logs = await system((tx) => tx.select().from(auditLog));
    expect(logs).toMatchObject([
      { action: 'conversation.start', detail: { contact: 'Zé', number: 'Balcão' } },
    ]);
  });

  it('opens the one that exists as it is, even with the number off (2)', async () => {
    await inbound(JID);
    const [conv] = await system((tx) => tx.select().from(conversations));
    await system((tx) => tx.update(waNumbers).set({ status: 'reconnecting' }));
    const r = await start(conv?.contactId as string);
    expect(r).toMatchObject({ kind: 'done', id: conv?.id, created: false });
    const [after] = await system((tx) => tx.select().from(conversations));
    expect(after).toEqual(conv);
  });

  it('two starts at once give one conversation, the first one keeps it (2)', async () => {
    const c = await contact({ phone: PHONE, jid: JID });
    const both = await Promise.all([start(c, ana), start(c, bia)]);
    expect(new Set(both.map((r) => r.kind === 'done' && r.id)).size).toBe(1);
    const created = both.findIndex((r) => r.kind === 'done' && r.created);
    const convs = await system((tx) => tx.select().from(conversations));
    expect(convs).toHaveLength(1);
    expect(convs[0]?.ownerUserId).toBe([id.ana, id.bia][created]);
  });

  it('the first answer stays with the owner: no bot, no round-robin (3)', async () => {
    const c = await contact({ phone: PHONE, jid: JID });
    await start(c);
    await inbound(JID);
    await distributeAgency(app.db, { agencyId: id.agency, companyIds: [id.x] }, [id.bia]);
    const [conv] = await system((tx) => tx.select().from(conversations));
    expect(conv).toMatchObject({ status: 'open', ownerUserId: id.ana, botHold: true });
  });

  it('a contact with only a phone is asked about first, then gets both ids (4, 5)', async () => {
    const c = await contact({ phone: PHONE });
    expect(await start(c)).toMatchObject({ kind: 'ask', phone: PHONE });
    expect(await system((tx) => tx.select().from(conversations))).toEqual([]);
    expect(await start(c, ana, found)).toMatchObject({ kind: 'done', created: true });
    // the phone keeps the form it was typed in
    expect(await row(c)).toMatchObject({ phone: PHONE, jid: JID, lid: LID, waIdAsked: true });
    // the customer answers on the LID: same contact, same conversation
    await inbound(LID);
    expect(await system((tx) => tx.select().from(conversations))).toHaveLength(1);
  });

  it('writes nothing without an account, or when the phone changed meanwhile (4, 5)', async () => {
    const c = await contact({ phone: PHONE });
    const none = { phone: PHONE, found: { jid: null, lid: null } };
    await expect(start(c, ana, none)).rejects.toEqual(code('not_on_whatsapp'));
    await inX((tx) => updateContact(tx, c, ana, { phone: '11 91111-2222' }));
    await expect(start(c, ana, found)).rejects.toEqual(code('contact_changed'));
    expect(await row(c)).toMatchObject({ jid: null, lid: null });
    expect(await system((tx) => tx.select().from(conversations))).toEqual([]);
  });

  it.each([
    ['the same number in its other form', { jid: pn(PHONE) }, null],
    ['the LID', { lid: LID }, null],
    ['the LID, through a merge', {}, LID],
    ['the number, through a merge', {}, JID],
  ])('refuses when another contact has %s (5)', async (_name, over, merged) => {
    const other = await contact({ name: 'Outro', ...over });
    if (merged) {
      await system((tx) =>
        tx.insert(contactWaIds).values({
          agencyId: id.agency,
          companyId: id.x,
          contactId: other,
          waId: merged,
          seen: true,
        }),
      );
    }
    const c = await contact({ phone: PHONE });
    await expect(start(c, ana, found)).rejects.toMatchObject({
      code: 'contact_exists',
      detail: { contactId: other },
    });
    expect(await row(c)).toMatchObject({ jid: null, lid: null });
  });

  it('refuses a number of another company, stopped or off, and what the caller cannot see (7)', async () => {
    const c = await contact({ phone: PHONE, jid: JID });
    await expect(start(c, ana, undefined, id.ny)).rejects.toEqual(code('not_found'));
    await expect(inX((tx) => startConversation(tx, ana, c, id.ny), [id.x, id.y])).rejects.toEqual(
      code('number_off'),
    );
    await system((tx) => tx.update(waNumbers).set({ status: 'reconnecting' }));
    await expect(start(c)).rejects.toEqual(code('number_off'));
    await system((tx) =>
      tx.update(waNumbers).set({ status: 'connected', desiredState: 'stopped' }),
    );
    await expect(start(c)).rejects.toEqual(code('number_off'));
    const bare = await contact({ name: 'Sem nada' });
    await system((tx) => tx.update(waNumbers).set({ desiredState: 'running' }));
    await expect(start(bare)).rejects.toEqual(code('invalid_phone'));
  });

  it('a mistyped phone is corrected while nobody wrote, and not after (5a)', async () => {
    const c = await contact({ phone: PHONE });
    await start(c, ana, found);
    expect(await inX((tx) => getContact(tx, c, admin))).toMatchObject({
      phoneOfWhatsApp: false,
      canDelete: true,
    });
    // only the ninth digit: the same number, everything stays
    await inX((tx) => updateContact(tx, c, ana, { phone: '11 8765-4321' }));
    expect(await row(c)).toMatchObject({ jid: JID, phone: '551187654321' });
    await inX((tx) => updateContact(tx, c, ana, { phone: '11 91111-2222' }));
    expect(await row(c)).toMatchObject({ jid: null, lid: null, phone: '5511911112222' });
    expect(await system((tx) => tx.select().from(conversations))).toEqual([]);

    const other = { phone: '5511911112222', found: { jid: pn('5511911112222'), lid: null } };
    await start(c, ana, other);
    await inbound(pn('5511911112222'));
    await expect(
      inX((tx) => updateContact(tx, c, ana, { phone: '11 93333-4444' })),
    ).rejects.toEqual(code('phone_of_whatsapp'));
    await expect(inX((tx) => deleteContact(tx, c, admin))).rejects.toEqual(
      code('contact_has_history'),
    );
  });

  it('a contact started by mistake can be deleted; one WhatsApp showed cannot (5a)', async () => {
    const c = await contact({ phone: PHONE });
    await start(c, ana, found);
    await inX((tx) => deleteContact(tx, c, admin));
    expect(await row(c)).toBeUndefined();
    const shown = await contact({ jid: JID });
    await start(shown);
    await expect(inX((tx) => deleteContact(tx, shown, admin))).rejects.toEqual(
      code('contact_has_history'),
    );
  });
});

describe('review finding 1: a message being sent while the contact changes', () => {
  it.each<[string, (c: string) => Promise<unknown>, string]>([
    [
      'correcting the phone',
      (c) => inX((tx) => updateContact(tx, c, ana, { phone: '11 91111-2222' })),
      'phone_of_whatsapp',
    ],
    ['deleting', (c) => inX((tx) => deleteContact(tx, c, admin)), 'contact_has_history'],
  ])('%s waits and is refused; the message stays', async (_name, change, refused) => {
    const c = await contact({ phone: PHONE });
    const r = await start(c, ana, found);
    if (r.kind !== 'done') throw new Error('asked');
    let written = () => {};
    const inFlight = new Promise<void>((done) => {
      written = done;
    });
    const sending = inX(async (tx) => {
      await postMessage(tx, r.id, ana, {
        clientMessageId: randomUUID(),
        text: 'Bom dia',
      });
      written();
      await new Promise((done) => setTimeout(done, 300));
    });
    await inFlight;
    await expect(change(c)).rejects.toEqual(code(refused));
    await sending;
    const kept = await system((tx) =>
      tx.select().from(messages).where(eq(messages.text, 'Bom dia')),
    );
    expect(kept).toHaveLength(1);
  });
});

describe('S2: export', () => {
  const read = async (input: { q?: string; tagId?: string } = {}) => {
    const csv = await inX((tx) => exportContacts(tx, admin, { companyId: id.x, ...input }));
    return { csv, ...parseCsv(decodeCsv(new TextEncoder().encode(csv))) };
  };
  const field = (
    key: string,
    label: string,
    type: 'text' | 'multiselect' | 'money' | 'date' | 'select',
    options?: string[],
  ) => inX((tx) => createField(tx, admin, { companyId: id.x, key, label, type, options }));

  it('has every contact of the company in the order of the list, filtered, and audits (8, 9, 11)', async () => {
    const zeca = await contact({ name: 'zeca', phone: PHONE });
    await contact({ name: 'Álvaro' });
    await contact({ name: 'De outra', companyId: id.y });
    const [vip] = await system((tx) =>
      tx
        .insert(tags)
        .values({ agencyId: id.agency, companyId: id.x, name: 'VIP', color: 'gray' })
        .returning(),
    );
    const tagId = vip?.id as string;
    await system((tx) =>
      tx
        .insert(contactTags)
        .values({ agencyId: id.agency, companyId: id.x, contactId: zeca, tagId }),
    );
    expect((await read()).rows.map((r) => r.cells)).toEqual([
      ['Álvaro', '', ''],
      ['zeca', '+55 11 98765-4321', 'VIP'],
    ]);
    expect((await read({ tagId })).rows).toHaveLength(1);
    expect((await read({ q: 'alv' })).rows).toHaveLength(1);
    const logs = await system((tx) =>
      tx.select().from(auditLog).where(eq(auditLog.action, 'contacts.export')),
    );
    expect(logs.map((l) => l.detail)).toEqual(
      expect.arrayContaining([
        { count: 2, search: false, tag: false },
        { count: 1, search: false, tag: true },
        { count: 1, search: true, tag: false },
      ]),
    );
  });

  it('only a company admin or master (8)', async () => {
    await expect(inX((tx) => exportContacts(tx, ana, { companyId: id.x }))).rejects.toEqual(
      code('forbidden'),
    );
  });

  it('imports back the same, a removed option and a spreadsheet date included (10)', async () => {
    await field('celular_2', 'Celular', 'text');
    await field('cidades', 'Cidades', 'multiselect', ['Rio', 'Campinas, SP', 'Manaus']);
    await field('renda', 'Renda', 'money');
    await field('nasc', 'Nascimento', 'date');
    const values = {
      celular_2: '=2',
      cidades: ['Rio', 'Campinas, SP', 'Manaus'],
      renda: 1234.5,
      nasc: '1990-02-28',
    };
    const c = await contact({ name: "'=1+1", phone: '351912345678', customFields: values });
    const def = await system((tx) =>
      tx.select().from(customFields).where(eq(customFields.key, 'cidades')),
    );
    await inX((tx) =>
      updateField(tx, def[0]?.id as string, admin, { options: ['Rio', 'Campinas, SP'] }),
    );
    const { csv, header } = await read();
    expect(header).toEqual([
      'Nome',
      'Telefone',
      'Etiquetas',
      'campo:celular_2',
      'Cidades',
      'Renda',
      'Nascimento',
    ]);
    await system((tx) => tx.update(contacts).set({ customFields: {}, name: null }));
    // the removed option is gone from the contact too: the row says so instead of losing it
    const load = (text: string) =>
      inX((tx) =>
        importContacts(tx, admin, {
          companyId: id.x,
          file: new TextEncoder().encode(text),
          dryRun: false,
        }),
      );
    expect(await load(csv)).toMatchObject({ skippedCount: 1, unknownColumns: [] });
    await system((tx) => tx.update(contacts).set({ customFields: { cidades: ['Manaus'] } }));
    expect(await load(csv.replace('1990-02-28', '28/02/1990'))).toMatchObject({ updated: 1 });
    expect(await row(c)).toMatchObject({
      name: "'=1+1",
      phone: '351912345678',
      customFields: values,
    });
  });
});

describe('S3: the inbox by tag (12)', () => {
  it('shows only conversations of contacts with the tag, with the other filters', async () => {
    const a = await contact({ name: 'A', jid: pn('5511900000001') });
    const b = await contact({ name: 'B', jid: pn('5511900000002') });
    await start(a);
    await start(b, bia);
    const [vip] = await system((tx) =>
      tx
        .insert(tags)
        .values({ agencyId: id.agency, companyId: id.x, name: 'VIP', color: 'gray' })
        .returning(),
    );
    const tagId = vip?.id as string;
    await system((tx) =>
      tx.insert(contactTags).values({ agencyId: id.agency, companyId: id.x, contactId: a, tagId }),
    );
    const list = async (view: 'all' | 'mine', userId: string, tag?: string) =>
      (
        await inX((tx) => listConversations(tx, { view, userId, ...(tag ? { tagId: tag } : {}) }))
      ).items.map((i) => i.contact?.name);
    expect((await list('all', id.ana)).sort()).toEqual(['A', 'B']);
    expect(await list('all', id.ana, tagId)).toEqual(['A']);
    expect(await list('mine', id.bia, tagId)).toEqual([]);
  });
});

describe('S4: the photo', () => {
  const claim = (c: string) => inX((tx) => claimPhoto(tx, ana, c));

  it('is asked once a day, only for who is on WhatsApp, from the number they talk to (13)', async () => {
    expect(await claim(await contact({ phone: PHONE }))).toBeNull();
    const c = await contact({ jid: JID });
    await start(c, ana, undefined, id.n1);
    const both = await Promise.all([claim(c), claim(c)]);
    expect(both.filter(Boolean)).toEqual([
      { agencyId: id.agency, companyId: id.x, contactId: c, numberId: id.n1, jid: JID },
    ]);
    await system((tx) => tx.update(waNumbers).set({ status: 'reconnecting' }));
    await system((tx) => tx.update(contacts).set({ photoCheckedAt: null }));
    expect(await claim(c)).toBeNull();
  });

  it('keeps, replaces and forgets the picture; a failure is tried again in an hour (13, 15)', async () => {
    const c = await contact({ jid: JID });
    const asked = await claim(c);
    if (!asked) throw new Error('not asked');
    const save = (photo: 'stored' | 'none' | 'failed') =>
      inX((tx) => savePhoto(tx, asked, 'k', photo));
    expect(await save('stored')).toMatchObject({ changed: { contactId: c }, remove: null });
    expect(await inX((tx) => photoObject(tx, ana, c))).toBe('k');
    expect((await inX((tx) => getContact(tx, c, ana))).photo).toMatch(/^\d+$/);
    expect(await save('failed')).toEqual({ changed: null, remove: null });
    const failed = (await row(c)) as typeof contacts.$inferSelect;
    expect(photoVersion(failed)).not.toBeNull();
    const age = Date.now() - (failed.photoCheckedAt?.getTime() ?? 0);
    expect(age / 3_600_000).toBeCloseTo(23, 1);
    expect(await save('none')).toMatchObject({ changed: { contactId: c }, remove: 'k' });
    await expect(inX((tx) => photoObject(tx, ana, c))).rejects.toEqual(code('not_found'));
  });

  it('is served only to who sees the contact (14)', async () => {
    const c = await contact({ jid: JID, photoKey: 'k' });
    await expect(inX((tx) => photoObject(tx, ana, c), [id.y])).rejects.toEqual(code('not_found'));
  });

  it('a picture that arrives for a contact that went away is removed', async () => {
    const c = await contact({ jid: JID });
    const asked = await claim(c);
    if (!asked) throw new Error('not asked');
    await system((tx) => tx.delete(contacts));
    expect(await inX((tx) => savePhoto(tx, asked, 'k', 'stored'))).toEqual({
      changed: null,
      remove: 'k',
    });
  });

  it('merging keeps the kept photo, asks again and gives back the other one (16)', async () => {
    const a = await contact({ jid: JID, photoKey: 'a', photoCheckedAt: new Date() });
    const b = await contact({ lid: LID, photoKey: 'b' });
    const p = await inX((tx) => previewMerge(tx, admin, a, b));
    const r = await inX((tx) => mergeContacts(tx, admin, a, b, p.version));
    expect(r.removedPhoto).toBe('b');
    expect(await row(a)).toMatchObject({ photoKey: 'a', photoCheckedAt: null });
  });
});

describe('S5: the new types where they are stored (17, 18)', () => {
  const plans = (options: string[]) =>
    inX((tx) =>
      createField(tx, admin, {
        companyId: id.x,
        key: 'planos',
        label: 'Planos',
        type: 'multiselect',
        options,
      }),
    );

  it('a list is saved in the order of the options and audited as text', async () => {
    await plans(['Ouro', 'Prata', 'Bronze']);
    const c = await contact();
    const save = (picked: unknown) =>
      inX((tx) => updateContact(tx, c, ana, { fields: { planos: picked } }));
    await save(['Bronze', 'Ouro']);
    expect((await row(c))?.customFields).toEqual({ planos: ['Ouro', 'Bronze'] });
    expect(await save('Ouro\nBronze')).toBeNull();
    await expect(save(['Ouro', 'Outro'])).rejects.toEqual(code('invalid_field'));
    await save([]);
    expect((await row(c))?.customFields).toEqual({});
    const [first] = await system((tx) =>
      tx
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.action, 'contact.update'))),
    );
    expect(first?.detail).toMatchObject({ changes: [{ field: 'Planos', to: 'Ouro, Bronze' }] });
  });

  it('a flow replaces the list, and the same list again changes nothing', async () => {
    await plans(['Ouro', 'Prata']);
    const c = (await row(
      await contact({ customFields: { planos: ['Prata'] } }),
    )) as typeof contacts.$inferSelect;
    const effect = (value: string[]) =>
      inX((tx) => applyEffects(tx, c, 'Fluxo', [{ type: 'setField', key: 'planos', value }]));
    expect(await effect(['Ouro'])).toBe(true);
    expect(await effect(['Ouro'])).toBe(false);
    expect((await inX((tx) => runContext(tx, c))).parseField('planos', 'prata')).toEqual({
      ok: true,
      value: ['Prata'],
    });
  });

  it('the AI hears the options and what the contact has now (18, 20)', async () => {
    await plans(['Ouro', 'Prata']);
    const names = await inX((tx) =>
      pickedNames(tx, id.x, { fields: ['planos'], tags: [] }, { planos: ['Prata'] }),
    );
    expect(names.fields).toEqual(['Planos']);
    expect(names.formats[0]).toMatch(/^Planos: .*"Ouro", "Prata".*\(hoje: Prata\)$/);
  });
});

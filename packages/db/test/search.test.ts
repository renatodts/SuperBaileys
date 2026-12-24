import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type DbHandle } from '../src/client.js';
import { eraseContact } from '../src/erasure.js';
import { excerptOf, typedWords } from '../src/excerpt.js';
import { type Actor, AROUND, listMessages, PAGE } from '../src/inbox.js';
import {
  contacts,
  conversations,
  messages,
  users,
  waGroups,
  waNumbers,
  workspaces,
} from '../src/schema.js';
import { searchContacts, searchConversations, searchMessages, stillFound } from '../src/search.js';
import { ensureSearchIndex, SEARCH_INDEX } from '../src/search-index.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 125-inbox-search (AD-146).

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { x: '', y: '', nx1: '', nx2: '', ny: '' };
const sys = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);
const inside = <T>(workspaceIds: string[], fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { workspaceIds }, fn);
const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) => inside([id.x], fn);

type Said = Partial<typeof messages.$inferInsert> & { minute?: number };
const START = Date.parse('2026-12-01T10:00:00Z');

/** A contact, or a group, with its conversation and what was said in it. */
async function chat(
  who: { name?: string; phone?: string; group?: string; y?: boolean; second?: boolean },
  said: Said[] = [],
  over: Partial<typeof conversations.$inferInsert> = {},
) {
  const workspaceId = who.y ? id.y : id.x;
  const waNumberId = who.y ? id.ny : who.second ? id.nx2 : id.nx1;
  return sys(async (tx) => {
    let of: { contactId: string } | { groupId: string };
    if (who.group) {
      const [g] = await tx
        .insert(waGroups)
        .values({ workspaceId, waNumberId, jid: `${Math.random()}@g.us`, subject: who.group })
        .returning();
      of = { groupId: g?.id as string };
    } else {
      const [c] = await tx
        .insert(contacts)
        .values({ workspaceId, name: who.name ?? null, phone: who.phone ?? null })
        .returning();
      of = { contactId: c?.id as string };
    }
    const [c] = await tx
      .insert(conversations)
      .values({ workspaceId, waNumberId, ...of, status: 'resolved', ...over })
      .returning();
    if (!c) throw new Error('seed');
    const ids: string[] = [];
    for (const [i, { minute = i, ...m }] of said.entries()) {
      const [row] = await tx
        .insert(messages)
        .values({
          workspaceId,
          waNumberId,
          conversationId: c.id,
          direction: 'in',
          authorType: 'contact',
          kind: 'text',
          createdAt: new Date(START + minute * 60_000),
          ...m,
        })
        .returning({ id: messages.id });
      ids.push(row?.id as string);
    }
    return { id: c.id, contactId: c.contactId as string, messages: ids };
  });
}

const people = async (q: string, ws = [id.x]) =>
  (await inside(ws, (tx) => searchConversations(tx, { q, limit: 20 }))).items.map((c) => c.id);
const said = async (q: string, ws = [id.x]) =>
  (await inside(ws, (tx) => searchMessages(tx, { q, limit: 20 }))).items.map((f) => f.message.id);

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await sys(async (tx) => {
    const [x, y] = await tx
      .insert(workspaces)
      .values([{ name: 'X' }, { name: 'Y' }])
      .returning();
    const n = await tx
      .insert(waNumbers)
      .values([
        { workspaceId: x?.id as string, label: 'X1' },
        { workspaceId: x?.id as string, label: 'X2' },
        { workspaceId: y?.id as string, label: 'Y1' },
      ])
      .returning();
    Object.assign(id, { x: x?.id, y: y?.id, nx1: n[0]?.id, nx2: n[1]?.id, ny: n[2]?.id });
  });
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

describe('the index (criteria 23, 24)', () => {
  it('is asked for before any message is read, and built again when a build was stopped', async () => {
    await expect(said('vela')).rejects.toMatchObject({ status: 503, code: 'search_preparing' });
    // two processes that start together: one builds, the other steps aside or finds it done
    const both = await Promise.all([
      ensureSearchIndex(tdb.ownerUrl),
      ensureSearchIndex(tdb.ownerUrl),
    ]);
    expect(both.filter((r) => r === 'built')).toHaveLength(1);
    await owner.sql`update pg_index set indisvalid = false where indexrelid = ${SEARCH_INDEX}::regclass`;
    await expect(said('vela')).rejects.toMatchObject({ code: 'search_preparing' });
    expect(await ensureSearchIndex(tdb.ownerUrl)).toBe('built');
    expect(await ensureSearchIndex(tdb.ownerUrl)).toBe('ready');
    expect(await said('vela')).toEqual([]);
  });

  it('never refuses a message, whatever is in it (criterion 11)', async () => {
    const texts = [
      'x'.repeat(65_000),
      '😀'.repeat(20_000),
      'Привет, ты где? 你好 مرحبا',
      '\ufdfa'.repeat(20_000),
    ];
    const c = await chat(
      { name: 'Textos' },
      texts.map((text) => ({ text })),
    );
    expect(c.messages).toHaveLength(4);
    expect(await said('привет')).toEqual([c.messages[2]]);
  });
});

describe('people and groups (criteria 2 to 4)', () => {
  it('finds every status by all the words of a name, in any order, on every number', async () => {
    const at = (m: number) => ({ lastMessageAt: new Date(START + m * 60_000) });
    const ana = await chat({ name: 'Ana Paula Silva' }, [], at(1));
    const jose = await chat({ name: 'José 100%' }, [], { ...at(3), status: 'open' });
    const group = await chat({ group: 'Família da Silva' }, [], { ...at(2), status: 'waiting' });
    const [again] = await sys((tx) =>
      tx
        .insert(conversations)
        .values({ workspaceId: id.x, waNumberId: id.nx2, contactId: ana.contactId, ...at(4) })
        .returning(),
    );
    expect(await people('silva ana')).toEqual([again?.id, ana.id]);
    expect(await people('SILVA')).toEqual([again?.id, group.id, ana.id]);
    expect(await people('jose')).toEqual([jose.id]);
    expect(await people('0%')).toEqual([jose.id]);
    expect(await people('ana%')).toEqual([]);
    // the letters of any language, typed as they are shown or plain
    const tomas = await chat({ name: 'Tomáš Şule' });
    for (const q of ['Tomáš', 'tomas', 'Şule', 'sule']) expect(await people(q)).toEqual([tomas.id]);
    const first = await inX((tx) => searchConversations(tx, { q: 'silva', limit: 2 }));
    expect(first.items.map((c) => c.id)).toEqual([again?.id, group.id]);
    const rest = await inX((tx) =>
      searchConversations(tx, { q: 'silva', limit: 2, cursor: first.nextCursor as string }),
    );
    expect(rest.items.map((c) => c.id)).toEqual([ana.id]);
    expect(rest.nextCursor).toBeNull();
  });

  it('finds a phone as people type it, with or without the ninth digit', async () => {
    const nine = await chat({ name: 'Nove', phone: '5511987654321' });
    const eight = await chat({ name: 'Oito', phone: '551187654321' });
    const both = [nine.id, eight.id].sort();
    for (const q of ['(11) 98765-4321', '11987654321', '+55 11 98765-4321', '98765-4321', '4321'])
      expect((await people(q)).sort(), q).toEqual(both);
    expect(await people('11')).toEqual([]);
    expect(await people('pedido 4321')).toEqual([]);
  });

  it('lists apart who has no conversation yet', async () => {
    await chat({ name: 'Rita Com Conversa' });
    await sys((tx) =>
      tx.insert(contacts).values([
        { workspaceId: id.x, name: 'Rita B', phone: '5521999990001' },
        { workspaceId: id.x, name: 'Rita A' },
        { workspaceId: id.y, name: 'Rita de Y' },
      ]),
    );
    const names = async (offset: number) => {
      const r = await inX((tx) => searchContacts(tx, { q: 'rita', limit: 1, offset }));
      return [r.items.map((c) => c.name), r.more];
    };
    expect(await names(0)).toEqual([['Rita A'], true]);
    expect(await names(1)).toEqual([['Rita B'], false]);
    expect(
      (await inX((tx) => searchContacts(tx, { q: '99999-0001', limit: 5 }))).items,
    ).toHaveLength(1);
  });
});

describe('what was said (criteria 7 to 10, 12)', () => {
  it('finds the newest message of each conversation with every word, by its start', async () => {
    const a = await chat({ name: 'Cliente A' }, [
      { text: 'Velas azuis chegaram?', minute: 1 },
      { text: 'quero a VELA azul', minute: 5 },
      { text: 'só vela', minute: 9 },
    ]);
    const b = await chat({ name: 'Cliente B' }, [
      { text: 'vela', minute: 1 },
      { text: 'azul', minute: 2 },
    ]);
    const c = await chat({ name: 'Cliente C' }, [
      { kind: 'image', payload: { caption: 'vela azul-clara' }, minute: 7 },
      { kind: 'document', payload: { media: { fileName: 'nota-778899.pdf' } }, minute: 8 },
      { kind: 'audio', payload: { transcript: { status: 'done', text: 'manda o orçamento' } } },
      { direction: 'internal', authorType: 'user', kind: 'note', text: 'cliente difícil' },
    ]);
    expect(await said('vela azu')).toEqual([c.messages[0], a.messages[1]]);
    expect(await said('zuis')).toEqual([]);
    expect(await said('só vela')).toEqual([a.messages[2]]);
    expect(await said('778899')).toEqual([c.messages[1]]);
    // a code that reads as a number and a letter
    const code = await chat({ name: 'Cliente D' }, [{ text: 'peça 1e5a' }]);
    expect(await said('1e5a')).toEqual(code.messages);
    expect(await said('ORCAMENTO')).toEqual([c.messages[2]]);
    expect(await said('dificil')).toEqual([c.messages[3]]);
    expect(await said('v')).toEqual([]);
    expect(await said('!!')).toEqual([]);
    // what looks like the query language is only words
    expect(await said("vela' | 'só")).toEqual([a.messages[2]]);
    const seen: string[] = [];
    let cursor: string | null | undefined;
    do {
      const r = await inX((tx) =>
        searchMessages(tx, { q: 'vela', limit: 1, ...(cursor ? { cursor } : {}) }),
      );
      seen.push(...r.items.map((f) => f.conversation.id));
      cursor = r.nextCursor;
    } while (cursor);
    expect(seen).toEqual([a.id, c.id, b.id]);
  });

  it('gives nothing of another workspace, nor without one', async () => {
    const x = await chat({ name: 'Igor Xis' }, [{ text: 'segredo xis' }]);
    const y = await chat({ name: 'Igor Ypsilon', y: true }, [
      { text: 'segredo ypsilon', minute: 1 },
    ]);
    expect(await said('segredo')).toEqual(x.messages);
    expect(await said('segredo', [id.y])).toEqual(y.messages);
    expect(await said('segredo', [id.y, id.x])).toEqual([...y.messages, ...x.messages]);
    expect(await said('segredo', [])).toEqual([]);
    expect(await people('igor')).toEqual([x.id]);
    expect(await people('igor', [])).toEqual([]);
    // the function itself, which runs as the owner
    const raw = await inX((tx) =>
      tx.execute(sql`select conversation_id from search_messages('segredo', null, null, 10)`),
    );
    expect([...raw]).toEqual([{ conversation_id: x.id }]);
  });

  it('leaves out what was deleted, the lines of the system and who was erased', async () => {
    const c = await chat({ name: 'Zuleica Apagada', phone: '5531988887777' }, [
      { text: 'abacaxi', deletedAt: new Date() },
      {
        kind: 'event',
        direction: 'internal',
        authorType: 'system',
        text: 'abacaxi',
        payload: { event: 'bot_http' },
      },
      { text: 'tangerina' },
    ]);
    expect(await said('abacaxi')).toEqual([]);
    expect(await said('tangerina')).toEqual([c.messages[2]]);
    // what was on screen, read again after a change
    const again = async (q: string, ws = [id.x]) =>
      (await inside(ws, (tx) => stillFound(tx, { q, ids: c.messages }))).map((f) => f.message.id);
    expect(await again('abacaxi')).toEqual([]);
    expect(await again('tanger')).toEqual([c.messages[2]]);
    expect(await again('tanger', [id.y])).toEqual([]);
    const [boss] = await sys((tx) =>
      tx.insert(users).values({ name: 'Chefe', email: 'c@x.com', passwordHash: 'x' }).returning(),
    );
    const actor: Actor = { id: boss?.id as string, name: 'Chefe', roleIn: () => 'admin' };
    const seen = { name: 'Zuleica Apagada', phone: '5531988887777' };
    const personKeys = (_: string, v: string) => `k:${v}`;
    await inX((tx) => eraseContact(tx, actor, c.contactId, { personKeys, seen }));
    expect(await said('tangerina')).toEqual([]);
    expect(await again('tanger')).toEqual([]);
    expect(await people('zuleica')).toEqual([]);
    expect(await people('88887777')).toEqual([]);
  });

  it('gives up after its time, and says so', async () => {
    await sys(async (tx) => {
      await tx.execute(sql`lock table messages in access exclusive mode`);
      await expect(
        inX((other) => searchMessages(other, { q: 'vela', limit: 5, timeoutMs: 50 })),
      ).rejects.toMatchObject({ status: 503, code: 'search_slow' });
    });
  });
});

describe('the excerpt (criterion 7)', () => {
  const show = (text: string, q: string) =>
    excerptOf(text, typedWords(q))
      .map((p) => (p.hit ? `[${p.text}]` : p.text))
      .join('');
  it('marks the words found, around the first', () => {
    expect(show('Chegaram as  Vêlas\nazuis?', 'vela azu')).toBe('Chegaram as [Vêlas] [azuis]?');
    expect(show('nada aqui', 'vela')).toBe('nada aqui');
    const long = show(`${'palavra '.repeat(40)}vela ${'depois '.repeat(40)}`, 'vela');
    expect(long).toMatch(/^…palavra .*\[vela\] depois .*…$/);
    expect(long.length).toBeLessThan(130);
  });
});

describe('the timeline at a message (criterion 15)', () => {
  it('gives both sides, then goes on to the end with nothing repeated or skipped', async () => {
    // the same instant twice, and microseconds a Date does not have
    const c = await chat(
      { name: 'Longa' },
      Array.from({ length: 120 }, (_, i) => ({ text: `m${i}`, minute: Math.floor(i / 2) })),
    );
    await sys((tx) =>
      tx.execute(
        sql`update messages set created_at = created_at + interval '0.000456 s' where conversation_id = ${c.id}`,
      ),
    );
    const order = (
      await sys((tx) =>
        tx.execute<{ id: string }>(
          sql`select id from messages where conversation_id = ${c.id} order by created_at, id`,
        ),
      )
    ).map((r) => r.id);
    const at = order[40] as string;
    const page = await inX((tx) => listMessages(tx, c.id, { around: at }));
    expect(page.items.map((m) => m.id)).toEqual(order.slice(40 - AROUND, 41 + AROUND));
    expect([page.hasMore, page.hasNewer]).toEqual([true, true]);
    const next = await inX((tx) =>
      listMessages(tx, c.id, { after: page.items.at(-1)?.id as string }),
    );
    expect(next.items.map((m) => m.id)).toEqual(order.slice(41 + AROUND, 41 + AROUND + PAGE));
    expect(next.hasNewer).toBe(true);
    const end = await inX((tx) =>
      listMessages(tx, c.id, { after: next.items.at(-1)?.id as string }),
    );
    expect(end.items.at(-1)?.id).toBe(order[119]);
    expect(end.hasNewer).toBe(false);
    const before = await inX((tx) =>
      listMessages(tx, c.id, { before: page.items[0]?.id as string }),
    );
    expect(before.items.map((m) => m.id)).toEqual(order.slice(0, 40 - AROUND));
    const other = await chat({ name: 'Outra' }, [{ text: 'x' }]);
    await expect(inX((tx) => listMessages(tx, other.id, { around: at }))).rejects.toMatchObject({
      status: 400,
    });
  });
});

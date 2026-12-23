// 93-privacy S6 (criteria 23 to 26): what is older than the company chose goes, and nothing else.

import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ingestHistoryBatch } from '../src/history.js';
import { ingestInbound } from '../src/inbox.js';
import { registerRequest } from '../src/privacy-requests.js';
import {
  applyRetention,
  companiesWithRetentionDue,
  previewRetention,
  RETENTION_WAIT_MS,
  retentionOf,
  saveRetention,
} from '../src/retention.js';
import {
  auditLog,
  botRuns,
  companies,
  contacts,
  conversations,
  erasures,
  fileDeletions,
  messages,
  storeOrders,
  waGroupParticipants,
  waGroups,
  waNumbers,
} from '../src/schema.js';
import { type Fixture, startFixture } from './store-fixture.js';

let f: Fixture;
let number = '';
let seq = 0;
const DAY = 24 * 3_600_000;
const jid = (n: number) => `55119000000${String(n).padStart(2, '0')}@s.whatsapp.net`;
const GROUP = '120363000000000009@g.us';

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
      sql`truncate privacy_requests, erasures, file_deletions, audit_log, conversations, wa_groups cascade`,
    );
    await tx
      .update(companies)
      .set({ retentionMonths: null, retentionFrom: null, retentionDoneAt: null });
  });
  await f.reset();
});

const event = (chatJid: string, daysAgo: number, over: object = {}) => {
  seq += 1;
  return {
    agencyId: f.id.agency,
    companyId: f.id.x,
    numberId: number,
    waMessageId: `R${seq}`,
    chatJid,
    fromMe: false,
    timestamp: Math.floor((Date.now() - daysAgo * DAY) / 1000),
    kind: 'text' as const,
    text: `m${seq}`,
    ...over,
  };
};
const said = (chatJid: string, daysAgo: number, over: object = {}) =>
  ingestInbound(f.app.db, event(chatJid, daysAgo, over));
/** Everything about them is as old as their messages. */
const age = (days: number) =>
  f.asOwner(async (tx) => {
    const at = new Date(Date.now() - days * DAY);
    await tx.update(contacts).set({ createdAt: at, updatedAt: at });
    await tx.execute(sql`update conversations v set last_message_at = coalesce(
      (select max(m.created_at) from messages m where m.conversation_id = v.id), ${at.toISOString()}::timestamptz)`);
  });
const on = (months: number, from = new Date(Date.now() - 1000)) =>
  f.asOwner((tx) =>
    tx
      .update(companies)
      .set({ retentionMonths: months, retentionFrom: from })
      .where(eq(companies.id, f.id.x)),
  );
const of = () => ({ agencyId: f.id.agency, companyId: f.id.x });
const people = () => f.asOwner((tx) => tx.select().from(contacts));
const kept = () => f.asOwner((tx) => tx.select().from(messages));

describe('the setting (23, 24)', () => {
  it('starts a day later when shorter, at once when longer, and is in the log', async () => {
    const at = new Date('2026-12-01T12:00:00Z');
    const save = (months: 3 | 12 | 24 | null, now: Date, who = f.admin) =>
      f.inX((tx) => saveRetention(tx, who, f.id.x, months, now));
    expect(await f.inX((tx) => retentionOf(tx, f.id.x))).toEqual({ months: null, from: null });
    const first = await save(12, at);
    expect(first.from).toBe(new Date(at.getTime() + RETENTION_WAIT_MS).toISOString());
    // not started yet: the other choice waits as well
    const hour = new Date(at.getTime() + 3_600_000);
    expect((await save(24, hour)).from).toBe(
      new Date(hour.getTime() + RETENTION_WAIT_MS).toISOString(),
    );
    const later = new Date(at.getTime() + 10 * DAY);
    const shorter = await save(12, later);
    expect(new Date(shorter.from as string) > later).toBe(true);
    const running = new Date(later.getTime() + 2 * DAY);
    expect(new Date((await save(24, running)).from as string) < running).toBe(true);
    expect(await save(null, running)).toEqual({ months: null, from: null });
    const agent = { ...f.admin, roleIn: () => 'agent' as const };
    await expect(save(3, at, agent)).rejects.toMatchObject({ status: 403 });
    const rows = await f.asOwner((tx) => tx.select().from(auditLog));
    expect(rows.filter((r) => r.action === 'privacy.retention')).toHaveLength(5);
  });

  it('is off, or waits, and then nothing goes', async () => {
    await said(jid(1), 200);
    await age(200);
    expect(await companiesWithRetentionDue(f.app.db)).toEqual([]);
    await applyRetention(f.app.db, of());
    await on(3, new Date(Date.now() + DAY));
    expect(await companiesWithRetentionDue(f.app.db)).toEqual([]);
    await applyRetention(f.app.db, of());
    expect(await kept()).toHaveLength(1);
  });
});

describe('what goes (25, 26)', () => {
  it('is what the preview counts: old messages with their files, empty conversations, idle contacts', async () => {
    await said(jid(1), 200, { text: 'old one' });
    await said(jid(2), 200, { text: 'old two' });
    await said(jid(2), 5, { text: 'new two' });
    await said(jid(3), 200, { text: 'old open' });
    await f.asOwner(async (tx) => {
      await tx
        .update(messages)
        .set({ kind: 'image', payload: { media: { key: 'k/old', status: 'ready' } } })
        .where(eq(messages.text, 'old one'));
      const [v] = await tx.select().from(messages).where(eq(messages.text, 'old open'));
      await tx
        .update(conversations)
        .set({ status: 'open' })
        .where(eq(conversations.id, v?.conversationId as string));
      const [two] = await tx.select().from(messages).where(eq(messages.text, 'new two'));
      await tx.insert(botRuns).values({
        ...of(),
        conversationId: two?.conversationId as string,
        agentName: 'Bot',
        flowVersion: 1,
        state: { answers: [] },
        endedAt: new Date(Date.now() - 200 * DAY),
      });
    });
    await age(200);
    const seen = await f.inX((tx) => previewRetention(tx, f.admin, f.id.x, 3));
    // the one of an open conversation loses the message and stays
    expect(seen).toEqual({ messages: 3, files: 1, contacts: 1 });
    await on(3);
    expect(await companiesWithRetentionDue(f.app.db)).toEqual([of()]);
    const done = await applyRetention(f.app.db, of());
    expect(done).toMatchObject({ ...seen, conversations: 1, failed: 0, finished: true });
    expect((await kept()).map((m) => m.text)).toEqual(['new two']);
    expect((await people()).map((c) => c.jid).sort()).toEqual([jid(2), jid(3)]);
    const chats = await f.asOwner((tx) => tx.select().from(conversations));
    expect(chats.find((v) => v.status === 'open')?.lastMessagePreview).toBeNull();
    const files = await f.asOwner((tx) => tx.select().from(fileDeletions));
    expect(files.map((r) => r.key)).toContain('k/old');
    expect(await f.asOwner((tx) => tx.$count(botRuns))).toBe(0);
    // no keys: who writes again is welcome
    const [row] = await f.asOwner((tx) => tx.select().from(erasures));
    expect(row).toMatchObject({ kind: 'retention', personKeys: [], erasedBy: null });
    expect(await companiesWithRetentionDue(f.app.db)).toEqual([]);
    await said(jid(1), 0);
    expect(await people()).toHaveLength(3);
  });

  it('is never who has a deal, an open request, a word in a group, or was changed lately', async () => {
    const ids: Record<string, string> = {};
    for (const name of ['deal', 'request', 'group', 'changed', 'idle']) {
      ids[name] = await f.contact({ name, phone: `551190000001${Object.keys(ids).length}` });
    }
    await f.deal(ids.deal as string);
    await f.inX((tx) =>
      registerRequest(tx, f.admin, f.id.x, {
        contactId: ids.request as string,
        kind: 'access',
        receivedOn: '2026-01-10',
      }),
    );
    await said(GROUP, 2, { sender: { jid: '5511900000012@s.whatsapp.net', pushName: 'G' } });
    await age(400);
    await f.asOwner(async (tx) => {
      await tx.update(contacts).set({ updatedAt: new Date() }).where(eq(contacts.name, 'changed'));
      await tx.delete(auditLog);
    });
    expect((await f.inX((tx) => previewRetention(tx, f.admin, f.id.x, 12))).contacts).toBe(1);
    await on(12);
    expect(await applyRetention(f.app.db, of())).toMatchObject({ contacts: 1, finished: true });
    expect((await people()).map((c) => c.name).sort()).toEqual([
      'changed',
      'deal',
      'group',
      'request',
    ]);
  });

  it('is never who has a store order, an act in the log, a pending message or a switch on', async () => {
    const ids: Record<string, string> = {};
    const names = ['order', 'log', 'aiOff', 'noBot', 'idle'];
    for (const name of names) {
      ids[name] = await f.contact({ name, phone: `551190000002${Object.keys(ids).length}` });
    }
    await said(jid(8), 400, { text: 'waiting' });
    await age(400);
    await f.asOwner(async (tx) => {
      await tx.delete(auditLog);
      await tx.insert(auditLog).values({
        agencyId: f.id.agency,
        companyId: f.id.x,
        actorName: 'Ana',
        action: 'contact.tag_add',
        targetType: 'contact',
        targetId: ids.log as string,
      });
      const at = new Date(Date.now() - 400 * DAY);
      const set = (name: string, v: object) =>
        tx
          .update(contacts)
          .set({ ...v, updatedAt: at })
          .where(eq(contacts.id, ids[name] as string));
      await set('aiOff', { aiOff: true });
      await set('noBot', { botDisabled: true });
      await tx.update(messages).set({ status: 'pending' }).where(eq(messages.text, 'waiting'));
    });
    // an order that nobody linked, with the phone of one of them
    await f.asOwner((tx) =>
      tx.insert(storeOrders).values({
        ...of(),
        storeId: f.id.store,
        origin: 'https://store.example',
        number: 1,
        version: 1,
        status: 'paid',
        wasPaid: true,
        orderedAt: new Date(Date.now() - 400 * DAY),
        data: { customer: { name: 'Someone', whatsapp: '5511900000020', email: null } },
      }),
    );
    await on(12);
    expect(await applyRetention(f.app.db, of())).toMatchObject({ messages: 0, finished: true });
    const left = (await people()).map((c) => c.name);
    expect(left).toEqual(expect.arrayContaining(names.filter((n) => n !== 'idle')));
    expect(left).not.toContain('idle');
    expect(await kept()).toHaveLength(1);
  });

  it('leaves the groups as they are: members, and who the bot answers', async () => {
    const LID = '99900011122233@lid';
    await said(GROUP, 400, { sender: { jid: LID, altJid: jid(9), pushName: 'Quiet' } });
    await said(jid(9), 400);
    await age(400);
    await f.asOwner(async (tx) => {
      await tx.delete(auditLog);
      await tx.update(waGroups).set({ botParticipants: [LID] });
    });
    await on(12);
    expect(await applyRetention(f.app.db, of())).toMatchObject({ messages: 2, contacts: 1 });
    const [after] = await f.asOwner((tx) => tx.select().from(waGroups));
    expect(after?.botParticipants).toEqual([LID]);
    expect(await f.asOwner((tx) => tx.$count(waGroupParticipants))).toBe(1);
  });

  it('counts a company with many contacts and a long log in seconds', async () => {
    await f.asOwner(async (tx) => {
      await tx.execute(sql`insert into contacts (agency_id, company_id, name, phone, created_at, updated_at)
        select ${f.id.agency}, ${f.id.x}, 'n' || i, '55119' || (40000000 + i), now() - interval '400 days', now() - interval '400 days'
        from generate_series(1, 4000) i`);
      await tx.execute(sql`insert into audit_log (agency_id, company_id, actor_name, action, target_type, target_id)
        select ${f.id.agency}, ${f.id.x}, 'A', 'contact.import', 'contact', gen_random_uuid() from generate_series(1, 30000)`);
    });
    const start = Date.now();
    expect((await f.inX((tx) => previewRetention(tx, f.admin, f.id.x, 12))).contacts).toBe(4000);
    expect(Date.now() - start).toBeLessThan(5000);
  });

  it('goes on in the next sweep when the time is up, and stops when it is turned off', async () => {
    await said(jid(1), 200);
    await age(200);
    await on(3);
    expect(await applyRetention(f.app.db, of(), { budgetMs: 0 })).toMatchObject({
      messages: 0,
      finished: false,
    });
    expect(await companiesWithRetentionDue(f.app.db)).toEqual([of()]);
    await f.inX((tx) => saveRetention(tx, f.admin, f.id.x, null));
    expect(await applyRetention(f.app.db, of())).toMatchObject({ messages: 0, finished: false });
    expect(await kept()).toHaveLength(1);
  });

  it('asks the phone again for what was too old, once more is kept', async () => {
    await said(jid(6), 10);
    const [chat] = await f.asOwner((tx) => tx.select().from(conversations));
    const id = chat?.id as string;
    const anchor = { id: 'NEW', fromMe: false, timestampMs: Date.now() - 10 * DAY };
    await f.asOwner((tx) =>
      tx.update(conversations).set({ historyAnchor: anchor, historyState: 'requested' }),
    );
    await on(3);
    await ingestHistoryBatch(f.app.db, {
      ...of(),
      numberId: number,
      conversationId: id,
      outcome: 'received',
      oldest: { id: 'OLD', fromMe: false, timestampMs: Date.now() - 200 * DAY },
      messages: [event(jid(6), 200)],
    } as never);
    const read = async () =>
      (await f.asOwner((tx) => tx.select().from(conversations).where(eq(conversations.id, id))))[0];
    expect(await read()).toMatchObject({ historyState: 'exhausted', historyAnchor: anchor });
    await f.inX((tx) => saveRetention(tx, f.admin, f.id.x, null));
    expect(await read()).toMatchObject({ historyState: 'idle' });
  });

  it('keeps older history out', async () => {
    await on(3);
    await ingestHistoryBatch(f.app.db, {
      ...of(),
      numberId: number,
      messages: [event(jid(5), 200), event(jid(5), 10, { text: 'recent' })],
    } as never);
    expect((await kept()).map((m) => m.text)).toEqual(['recent']);
  });
});

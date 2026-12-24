// 127-remove-number S1 (AD-147) against Postgres with RLS: what goes with a number, and what stays.

import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertNumberRoom } from '../src/accounts.js';
import { setNumberBot } from '../src/bot-agents.js';
import { createWebhook } from '../src/bot-webhooks.js';
import type { Tx } from '../src/client.js';
import { applyContactNames } from '../src/contact-names.js';
import { setNumberDepartment } from '../src/departments.js';
import { applyGroupUpdate } from '../src/groups.js';
import { ingestHistoryBatch, numbersHistory } from '../src/history.js';
import {
  type Actor,
  getConversation,
  getNumber,
  ingestInbound,
  listMessages,
  listNumbers,
  postMessage,
  setNumberDesiredState,
  takeConversation,
} from '../src/inbox.js';
import {
  emptyNumber,
  failUnsent,
  finishNumberRemoval,
  numbersToRemove,
  previewNumberRemoval,
  requestNumberRemoval,
} from '../src/number-removal.js';
import {
  auditLog,
  botAgents,
  botRuns,
  botWebhooks,
  contacts,
  conversations,
  deals,
  fileDeletions,
  messages,
  storeMessages,
  stores,
  waAuthKeys,
  waContactNames,
  waGroups,
  waNumbers,
  workspaces,
} from '../src/schema.js';
import { searchConversations } from '../src/search.js';
import { startConversation } from '../src/start-conversation.js';
import { requestMessage } from '../src/store-messages.js';
import { storeToReceive } from '../src/store-orders.js';
import { updateStoreMessageRules } from '../src/stores.js';
import { typingTarget, viewingTarget } from '../src/viewing.js';
import { listWaNumbers, setDesiredState } from '../src/wa.js';
import { cipher, type Fixture, startFixture } from './store-fixture.js';

const PHONE = '5548999990000';
const JID = `${PHONE}@s.whatsapp.net`;
const OTHER = '5511911112222@s.whatsapp.net';
const G1 = '120363000000000001@g.us';
const SEEN = { label: 'Shop', phone: '5511900001234' };
const DAY = 86_400_000;

let f: Fixture;
let number = '';
let kept = '';
let agent = '';
let seq = 0;

beforeAll(async () => {
  f = await startFixture();
  const [a] = await f.asOwner((tx) =>
    tx
      .insert(botAgents)
      .values({ workspaceId: f.id.x, name: 'Greeter', flow: { version: 1, steps: [] } as never })
      .returning(),
  );
  agent = a?.id as string;
});
afterAll(() => f.stop());
beforeEach(async () => {
  await f.asOwner((tx) =>
    tx.execute(
      sql`truncate store_messages, messages, conversations, wa_numbers, file_deletions, audit_log cascade`,
    ),
  );
  await f.reset();
  const rows = await f.asOwner((tx) =>
    tx
      .insert(waNumbers)
      .values([
        {
          workspaceId: f.id.x,
          ...SEEN,
          desiredState: 'running',
          status: 'connected',
          botAgentId: agent,
        },
        { workspaceId: f.id.x, label: 'Kept', desiredState: 'running', status: 'connected' },
      ])
      .returning(),
  );
  number = rows.find((r) => r.label === 'Shop')?.id as string;
  kept = rows.find((r) => r.label === 'Kept')?.id as string;
});

type Said = Partial<Parameters<typeof ingestInbound>[1]>;
const said = (chatJid: string, over: Said = {}) => {
  seq += 1;
  return ingestInbound(f.app.db, {
    workspaceId: f.id.x,
    numberId: number,
    waMessageId: `M${seq}`,
    chatJid,
    fromMe: false,
    timestamp: Math.floor(Date.now() / 1000) - 3600,
    kind: 'text',
    text: 'hello',
    ...over,
  });
};
const of = () => ({ workspaceId: f.id.x, numberId: number });
const request = (seen = SEEN, actor: Actor = f.admin) =>
  f.inX((tx) => requestNumberRemoval(tx, actor, number, seen));
/** As the worker's sweep does it, two messages at a time. */
async function sweep(waitMs = 0) {
  let r = await emptyNumber(f.app.db, of(), { limit: 2 });
  while (!r.empty) r = await emptyNumber(f.app.db, of(), { limit: 2 });
  return finishNumberRemoval(f.app.db, of(), { waitMs });
}

/** Two people and a group on the number, one of them on the other number too, and all that uses it. */
async function everything() {
  await said(JID, { text: 'one' });
  await said(JID, { text: 'two' });
  await said(JID, {
    kind: 'image',
    text: undefined,
    media: { mediaKey: 'k', directPath: '/d', mimetype: 'image/jpeg' },
  });
  await said(OTHER);
  await said(JID, { numberId: kept, text: 'on the other number' });
  await said(G1, { sender: { jid: OTHER } });
  await applyContactNames(f.app.db, {
    type: 'wa.contact.names',
    ...of(),
    at: new Date().toISOString(),
    entries: [{ waId: JID, saved: 'Marina' }],
  });
  return f.asOwner(async (tx) => {
    await tx
      .update(messages)
      .set({
        payload: sql`jsonb_set(${messages.payload}, '{media}', ${messages.payload} -> 'media' || '{"key":"files/one"}')`,
      })
      .where(eq(messages.kind, 'image'));
    const [person] = await tx.select().from(contacts).where(eq(contacts.jid, JID));
    const [chat] = await tx
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.waNumberId, number),
          eq(conversations.contactId, person?.id as string),
        ),
      );
    const x = { workspaceId: f.id.x };
    await tx.insert(deals).values({
      ...x,
      contactId: person?.id as string,
      conversationId: chat?.id as string,
      pipelineId: f.id.pipeline,
      stageId: f.id.stage,
      title: 'D',
    });
    await tx.insert(botWebhooks).values({
      ...x,
      agentId: agent,
      waNumberId: number,
      name: 'Orders',
      secretHash: Buffer.from('x'),
      phonePath: 'phone',
    });
    await tx.insert(botRuns).values({
      ...x,
      conversationId: chat?.id as string,
      agentName: 'Greeter',
      flowVersion: 1,
      state: {} as never,
    });
    await tx
      .insert(waAuthKeys)
      .values({ ...x, numberId: number, type: 'creds', keyId: '', value: Buffer.from('x') });
    await tx.update(stores).set({ defaultNumberId: number }).where(eq(stores.id, f.id.store));
    return { person: person?.id as string, chat: chat?.id as string };
  });
}

describe('asking', () => {
  // the group nobody called starts closed
  it('says what goes and what stops, and hides the number at once (1, 4, 5)', async () => {
    const { chat, person } = await everything();
    const preview = await f.inX((tx) => previewNumberRemoval(tx, f.admin, number));
    expect(preview).toEqual({
      ...SEEN,
      counts: { conversations: 3, open: 2, messages: 5, files: 1 },
      uses: {
        bot: 'Greeter',
        department: null,
        webhooks: [{ name: 'Orders', flow: 'Greeter' }],
        store: true,
      },
    });
    await request();

    const gone = { status: 404, code: 'not_found' };
    await f.inX(async (tx) => {
      expect((await listNumbers(tx)).map(({ n }) => n.id)).toEqual([kept]);
      expect((await numbersHistory(tx)).map((n) => n.numberId)).toEqual([kept]);
      await expect(getNumber(tx, number)).rejects.toMatchObject(gone);
      await expect(setNumberDesiredState(tx, number, 'running')).rejects.toMatchObject(gone);
      expect(
        (await searchConversations(tx, { q: PHONE, limit: 20 })).items.map((c) => c.number.id),
      ).toEqual([kept]);
      await expect(listMessages(tx, chat)).rejects.toMatchObject(gone);
      await expect(getConversation(tx, chat, f.admin)).rejects.toMatchObject(gone);
      await expect(
        postMessage(tx, chat, f.admin, { text: 'late', clientMessageId: crypto.randomUUID() }),
      ).rejects.toMatchObject(gone);
      await expect(previewNumberRemoval(tx, f.admin, number)).rejects.toMatchObject(gone);
    });
    await expect(request()).rejects.toMatchObject(gone);
    // every other way in, one by one: each has a filter of its own (4)
    const off = { status: 404, code: 'not_found' };
    const ways: [string, (tx: Tx) => Promise<unknown>, object][] = [
      ['stop', (tx) => setNumberDesiredState(tx, number, 'stopped'), off],
      ['bot', (tx) => setNumberBot(tx, f.admin, number, null), off],
      ['department', (tx) => setNumberDepartment(tx, f.admin, number, null), off],
      ['start conversation', (tx) => startConversation(tx, f.admin, person, number), off],
      ['take', (tx) => takeConversation(tx, chat, f.admin), off],
      ['viewing', (tx) => viewingTarget(tx, chat, f.admin), off],
      ['typing', (tx) => typingTarget(tx, chat, f.admin), off],
      [
        'store default',
        (tx) =>
          updateStoreMessageRules(tx, f.admin, cipher, f.id.store, { defaultNumberId: number }),
        { status: 400, code: 'invalid_store', detail: { field: 'defaultNumberId' } },
      ],
      [
        'webhook',
        (tx) => createWebhook(tx, f.admin, cipher, agent, { name: 'New', numberId: number }),
        { status: 400, code: 'invalid_webhook', detail: { field: 'numberId' } },
      ],
    ];
    for (const [way, use, how] of ways) {
      await expect(f.inX(use), way).rejects.toMatchObject(how);
    }
    // its place in the limit is free
    await f.asOwner((tx) =>
      tx
        .update(workspaces)
        .set({ limits: { numbers: 2 } as never })
        .where(eq(workspaces.id, f.id.x)),
    );
    await f.inX((tx) => assertNumberRoom(tx, f.id.x));
    expect((await listWaNumbers(f.owner.db)).map((n) => n.id)).toEqual([kept]);
    expect(await setDesiredState(f.owner.db, number, 'running')).toBeNull();
    // v0.1.0 does not know the column: the database itself refuses
    await expect(
      f.asOwner((tx) =>
        tx.update(waNumbers).set({ desiredState: 'running' }).where(eq(waNumbers.id, number)),
      ),
    ).rejects.toMatchObject({ cause: { code: '23514' } });

    const now = await f.asOwner(async (tx) => ({
      webhooks: await tx.$count(botWebhooks),
      runs: await tx.$count(botRuns),
      store: (await tx.select().from(stores).where(eq(stores.id, f.id.store)))[0]?.defaultNumberId,
      log: await tx.select().from(auditLog),
    }));
    expect(now).toMatchObject({ webhooks: 0, runs: 0, store: null });
    expect(now.log).toMatchObject([
      {
        action: 'number.removed',
        targetId: number,
        detail: { label: 'Shop', last4: '1234', conversations: 3, open: 2, messages: 5, files: 1 },
      },
    ]);
  });

  it('is refused to an agent, to another workspace and when the number changed (2, 3)', async () => {
    const roles = (roleIn: Actor['roleIn']): Actor => ({ ...f.admin, roleIn });
    const as = roles(() => 'agent');
    await expect(request(SEEN, as)).rejects.toMatchObject({ status: 403 });
    await expect(f.inX((tx) => previewNumberRemoval(tx, as, number))).rejects.toMatchObject({
      status: 403,
    });
    await f.asOwner((tx) =>
      tx.update(waNumbers).set({ workspaceId: f.id.y }).where(eq(waNumbers.id, kept)),
    );
    await expect(f.inX((tx) => previewNumberRemoval(tx, f.admin, kept))).rejects.toMatchObject({
      status: 404,
    });
    for (const seen of [
      { ...SEEN, label: 'Other' },
      { ...SEEN, phone: '5511900009999' },
    ]) {
      await expect(request(seen)).rejects.toMatchObject({ status: 409, code: 'number_changed' });
    }
    expect(await numbersToRemove(f.app.db)).toEqual([]);
  });
});

describe('emptying', () => {
  it('leaves nothing of the number, and everything else as it was (6, 9, 10)', async () => {
    const { person } = await everything();
    const at = new Date(Date.now() - 3 * DAY);
    await f.asOwner(async (tx) => {
      await tx.update(conversations).set({ lastMessageAt: at });
      await tx.update(contacts).set({ updatedAt: new Date(Date.now() - 400 * DAY) });
    });
    await request();
    expect(await numbersToRemove(f.app.db)).toEqual([of()]);
    // a sweep that died after one batch
    await emptyNumber(f.app.db, of(), { limit: 2 });
    expect(await sweep()).toEqual({ state: 'gone', told: false });
    expect(await finishNumberRemoval(f.app.db, of())).toMatchObject({ state: 'gone' });
    expect(await numbersToRemove(f.app.db)).toEqual([]);

    const left = await f.asOwner(async (tx) => ({
      numbers: await tx.select({ id: waNumbers.id }).from(waNumbers),
      chats: await tx.select({ on: conversations.waNumberId }).from(conversations),
      said: await tx.select({ text: messages.text }).from(messages),
      groups: await tx.$count(waGroups),
      keys: await tx.$count(waAuthKeys),
      names: await tx.$count(waContactNames),
      files: await tx.select({ key: fileDeletions.key }).from(fileDeletions),
      deals: await tx.select().from(deals),
      people: await tx.select().from(contacts),
    }));
    expect(left).toMatchObject({
      numbers: [{ id: kept }],
      chats: [{ on: kept }],
      said: [{ text: 'on the other number' }],
      groups: 0,
      keys: 0,
      names: 0,
      files: [{ key: 'files/one' }],
      deals: [{ contactId: person, conversationId: null }],
    });
    expect(left.people).toHaveLength(2);
    // retention counts from when they last talked
    for (const p of left.people) expect(p.updatedAt).toEqual(at);

    const [again] = await f.asOwner((tx) =>
      tx
        .insert(waNumbers)
        .values({ workspaceId: f.id.x, ...SEEN, status: 'connected' })
        .returning(),
    );
    await said(JID, { numberId: again?.id as string });
    expect(await f.asOwner((tx) => tx.$count(contacts))).toBe(2);
  });

  it('stores nothing that arrives late, and the store hears its message failed (7)', async () => {
    await said(JID);
    const requestId = crypto.randomUUID();
    const asked = await f.inX(async (tx) => {
      const s = await storeToReceive(tx, cipher, f.id.store);
      if (!s) throw new Error('no store');
      return requestMessage(
        tx,
        s,
        {
          type: 'message.requested',
          askedAt: new Date(),
          data: {
            requestId,
            requestedBy: 'Bia',
            requestedById: 'user_1',
            contact: { id: null, name: 'Marina', whatsapp: PHONE },
            text: 'Hi',
            purpose: 'sale_link',
            saleId: null,
            orderNumber: null,
          },
        },
        { test: false, until: Date.now() + 5000 },
      );
    });
    if (asked.kind !== 'done' || !asked.send) throw new Error('not queued');
    await request();
    const before = await f.asOwner((tx) => tx.$count(messages));
    expect(await said(JID)).toBeNull();
    expect(await said('5511933334444@s.whatsapp.net')).toBeNull();
    await ingestHistoryBatch(f.app.db, {
      type: 'wa.history.batch',
      ...of(),
      at: new Date().toISOString(),
      messages: [
        {
          ...of(),
          waMessageId: 'H1',
          chatJid: JID,
          fromMe: false,
          timestamp: 1_760_000_000,
          kind: 'text',
          text: 'old',
        },
      ],
    } as never);
    await applyGroupUpdate(f.app.db, {
      type: 'wa.group.update',
      ...of(),
      at: new Date().toISOString(),
      jid: G1,
      event: { action: 'self-removed' },
    } as never);
    expect(await f.asOwner((tx) => tx.$count(messages))).toBe(before);
    expect(await f.asOwner((tx) => tx.$count(waGroups))).toBe(0);
    await failUnsent(f.app.db, of(), [asked.send.clientMessageId as string]);
    await sweep();
    const [told] = await f.asOwner((tx) => tx.select().from(storeMessages));
    expect(told).toMatchObject({
      requestId,
      status: 'failed',
      error: 'whatsapp_disconnected',
      version: 2,
    });
  });

  it('keeps the row when what is outside the database cannot be cleared (9)', async () => {
    await request();
    const forget = () => Promise.reject(new Error('redis is down'));
    await expect(finishNumberRemoval(f.app.db, of(), { waitMs: 0, forget })).rejects.toThrow();
    expect(await numbersToRemove(f.app.db)).toEqual([of()]);
    expect(await sweep()).toMatchObject({ state: 'gone' });
  });

  it('waits for WhatsApp, two minutes at most (8)', async () => {
    await request();
    expect(await sweep(120_000)).toEqual({ state: 'waiting', told: false });
    await f.asOwner((tx) =>
      tx
        .update(waNumbers)
        .set({ desiredState: 'stopped', status: 'logged_out' })
        .where(eq(waNumbers.id, number)),
    );
    expect(await sweep(120_000)).toEqual({ state: 'gone', told: true });
  });
});

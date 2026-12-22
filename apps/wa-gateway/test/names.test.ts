import { schema, withSystem } from '@superbaileys/db';
import type { Contact, WAMessage } from 'baileys';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { namesOf } from '../src/names.js';
import { Session } from '../src/session.js';
import { phonesOfLids, readAddressBook } from '../src/socket.js';
import { createHarness, FakeSocket, type Harness, targetOf, waitFor } from './harness.js';

// 68-contact-names: the names and phones a session publishes (AD-087).

let h: Harness;
const live: Session[] = [];
beforeAll(async () => {
  h = await createHarness();
});
afterEach(async () => {
  await Promise.all(live.splice(0).map((s) => s.stop('shutdown')));
  h.publisher.names.length = 0;
  h.publisher.history.length = 0;
});
afterAll(async () => {
  await h.close();
});

const A = '5511911110001@s.whatsapp.net';
const B = '5511911110002@s.whatsapp.net';
const LID = '99887766@lid';
const ME = '5511999998888@s.whatsapp.net';
const none = new Map<string, string>();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function session(prepare: (s: FakeSocket) => void = () => {}, overrides = {}) {
  const n = await h.addNumber('running');
  const s = new Session(targetOf(n), h.deps({ completeNamesAfterMs: 20, ...overrides }), () => {});
  live.push(s);
  await s.start();
  const sock = FakeSocket.instances.at(-1) as FakeSocket;
  prepare(sock);
  sock.open();
  return { n, sock, names: () => h.publisher.names.filter((e) => e.numberId === n.id) };
}
const lidContact = (n: { id: string; agencyId: string; companyId: string }, lid: string) =>
  withSystem(h.owner.db, async (tx) => {
    const t = { agencyId: n.agencyId, companyId: n.companyId };
    const [c] = await tx
      .insert(schema.contacts)
      .values({ ...t, lid })
      .returning();
    await tx
      .insert(schema.conversations)
      .values({ ...t, waNumberId: n.id, contactId: c?.id as string });
  });
const readAt = async (id: string) =>
  (await h.owner.db.select().from(schema.waNumbers).where(eq(schema.waNumbers.id, id)))[0]
    ?.contactsReadAt;

describe('entries (criterion 1)', () => {
  it('tells saved, own and business names apart, without device parts', () => {
    expect(
      namesOf(
        [
          { id: A, name: 'Maria', notify: 'Mari', lid: '1:3@lid' },
          { id: B, notify: 'Beto' },
          { id: LID, verifiedName: 'Loja' },
          { id: '2@lid', name: 'joao.s', username: 'joao.s' },
        ],
        none,
      ),
    ).toEqual([
      { waId: A, altId: '1@lid', saved: 'Maria', push: 'Mari' },
      { waId: B, push: 'Beto' },
      { waId: LID, push: 'Loja' },
      { waId: '2@lid', push: 'joao.s' },
    ]);
  });

  it('leaves out groups, the number itself, phones in place of names and empty entries', () => {
    const list: Contact[] = [
      { id: '120363@g.us', name: 'Grupo' },
      { id: 'status@broadcast', name: 'S' },
      { id: ME, name: 'Eu' },
      { id: A, name: '+55 11 91111-0001' },
      { id: B },
    ];
    expect(namesOf(list, none, { jid: ME, lid: '7@lid' })).toEqual([]);
  });

  it('drops a pair with the number itself and one two people claim', () => {
    expect(
      namesOf(
        [
          { id: A, name: 'A', lid: '7@lid' },
          { id: B, name: 'B', lid: '8@lid' },
          { id: '5511911110003@s.whatsapp.net', name: 'C', lid: '8@lid' },
        ],
        none,
        { jid: ME, lid: '7@lid' },
      ).map((e) => e.altId),
    ).toEqual([undefined, undefined, undefined]);
  });
});

describe('what a session publishes', () => {
  it('sends the names of a history set, and the phone Baileys kept for a LID chat', async () => {
    const { sock, names } = await session((s) => {
      s.phones = { [LID]: A };
    });
    sock.emit('messaging-history.set', {
      messages: [
        {
          key: { remoteJid: LID, id: 'L1', fromMe: true },
          messageTimestamp: Math.floor(Date.now() / 1000),
          message: { conversation: 'oi' },
        } as WAMessage,
      ],
      chats: [],
      contacts: [
        { id: LID, name: 'Maria' },
        { id: B, notify: 'Beto' },
      ],
    });
    await waitFor(() => h.publisher.history.length === 1);
    expect(h.publisher.history[0]?.messages[0]?.chatJidAlt).toBe(A);
    expect(names()).toMatchObject([
      { waId: LID, altId: A, saved: 'Maria' },
      { waId: B, push: 'Beto' },
    ]);
  });

  it('sends the address book as it changes', async () => {
    const { sock, names } = await session();
    sock.emit('contacts.upsert', [{ id: A, name: 'Maria' }]);
    await waitFor(() => names().length === 1);
    expect(h.logLines.join('')).not.toContain('Maria');
  });
});

describe('contacts already stored (criteria 6, 7, 10)', () => {
  it('reads the address book once, marks it, and completes LID contacts', async () => {
    const n = await h.addNumber('running');
    await lidContact(n, LID);
    const start = async () => {
      const s = new Session(targetOf(n), h.deps({ completeNamesAfterMs: 20 }), () => {});
      live.push(s);
      await s.start();
      const sock = FakeSocket.instances.at(-1) as FakeSocket;
      sock.phones = { [LID]: A };
      sock.addressBook = [{ id: B, name: 'Beto' }];
      sock.open();
      return { s, sock };
    };
    const first = await start();
    await waitFor(() => h.publisher.names.length === 2);
    expect(h.publisher.names).toMatchObject([
      { waId: B, saved: 'Beto' },
      { waId: LID, altId: A },
    ]);
    expect(await readAt(n.id)).toBeInstanceOf(Date);
    await first.s.stop('shutdown');
    const second = await start();
    await waitFor(() => h.publisher.names.length === 3);
    expect(second.sock.addressBookReads).toBe(0);
  });

  it('leaves the number unmarked when WhatsApp did not answer, and does not ask on a reconnect', async () => {
    const { n, sock } = await session((s) => {
      s.addressBook = null;
    });
    await waitFor(() => sock.addressBookReads === 1);
    await wait(50);
    expect(await readAt(n.id)).toBeNull();
    sock.close(428);
    sock.open();
    await wait(100);
    expect(sock.addressBookReads).toBe(1);
  });

  it('forgets names and mark when the phone unlinks the number', async () => {
    const { n, sock } = await session();
    await waitFor(async () => !!(await readAt(n.id)));
    await withSystem(h.owner.db, (tx) =>
      tx.insert(schema.waContactNames).values({
        numberId: n.id,
        agencyId: n.agencyId,
        companyId: n.companyId,
        waId: A,
        savedName: 'Maria',
      }),
    );
    sock.close(401);
    await waitFor(async () => (await readAt(n.id)) === null);
    const left = await h.owner.db
      .select()
      .from(schema.waContactNames)
      .where(eq(schema.waContactNames.numberId, n.id));
    expect(left).toHaveLength(0);
  });
});

describe('over Baileys', () => {
  it('drops the stored version under the lock before asking, and trusts only a new version', async () => {
    const steps: string[] = [];
    let version: number | undefined = 5;
    const sock = (answers: boolean) => ({
      authState: {
        keys: {
          set: vi.fn(async () => {
            steps.push('clear');
            version = undefined;
          }),
          get: vi.fn(async () => (version ? { critical_unblock_low: { version } } : {})),
        },
      },
      appStatePatchMutex: {
        mutex: async <T>(_: string, task: () => Promise<T> | T) => {
          steps.push('lock');
          const r = await task();
          steps.push('unlock');
          return r;
        },
      },
      resyncAppState: vi.fn(async () => {
        steps.push('sync');
        if (answers) version = 6;
      }),
    });
    expect(await readAddressBook(sock(true) as never)).toBe(true);
    expect(steps).toEqual(['lock', 'clear', 'unlock', 'sync']);
    expect(await readAddressBook(sock(false) as never)).toBe(false);
  });

  it('strips the device part of a stored phone', async () => {
    const getPNsForLIDs = async () => [{ lid: LID, pn: '5511911110001:0@s.whatsapp.net' }];
    const sock = { signalRepository: { lidMapping: { getPNsForLIDs } } };
    expect(await phonesOfLids(sock, [LID])).toEqual(new Map([[LID, A]]));
  });
});

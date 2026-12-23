import {
  enqueuePresence,
  enqueuePresenceWatch,
  REALTIME_CHANNEL,
  type RealtimeEvent,
  SUBSCRIBER_REDIS,
} from '@superbaileys/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Session, type SessionDeps } from '../src/session.js';
import { createHarness, FakeSocket, type Harness, targetOf, waitFor } from './harness.js';

// 43-bot-typing criterion 13: the lock holder turns `wa.presence` into one chat state and drops
// a stale one. AD-068: the number is marked `available` just before, `unavailable` on connect
// and on stop.

let h: Harness;
const live: Session[] = [];

beforeAll(async () => {
  h = await createHarness();
});
afterEach(async () => {
  await Promise.all(live.splice(0).map((s) => s.stop('shutdown')));
});
afterAll(async () => {
  await h.close();
});

async function connected(deps: Partial<SessionDeps> = {}) {
  const n = await h.addNumber('running');
  const s = new Session(targetOf(n), { ...h.deps(), ...deps }, () => {});
  live.push(s);
  expect(await s.start()).toBe(true);
  const sock = FakeSocket.instances.at(-1) as FakeSocket;
  sock.open();
  await waitFor(() => h.publisher.statusesOf(n.id).includes('connected'));
  return { n, sock };
}

type N = { id: string; agencyId: string; companyId: string };
const presence = (n: N, to: string, now?: Date) =>
  enqueuePresence(
    h.redis,
    { numberId: n.id, agencyId: n.agencyId, companyId: n.companyId, to, state: 'composing' },
    { prefix: h.prefix, ...(now ? { now } : {}) },
  );

describe('presence in the gateway', () => {
  it('marks the number offline on connect, online before composing, offline on stop (AD-068)', async () => {
    const { n, sock } = await connected();
    await waitFor(() => sock.online.length === 1);
    expect(sock.online).toEqual(['unavailable']);
    await presence(n, '5511888887777');
    await waitFor(() => sock.presences.length === 1);
    expect(sock.wire).toEqual(['unavailable', 'available', 'composing']);
    await live.splice(0).at(0)?.stop('shutdown');
    expect(sock.wire).toEqual(['unavailable', 'available', 'composing', 'unavailable']);
  });

  it('skips the typing when available fails, without retrying (AD-068)', async () => {
    const { n, sock } = await connected();
    await waitFor(() => sock.online.length === 1);
    sock.failNextOnline = true;
    await presence(n, '5511888887777');
    await presence(n, '5511888886666');
    await new Promise((r) => setTimeout(r, 400));
    expect(sock.presences).toEqual([]);
    expect(sock.online).toEqual(['unavailable']);
  });

  it('sends a one-to-one chat state to the contact LID when Baileys knows it (AD-068)', async () => {
    const { n, sock } = await connected();
    sock.lids['5511888887777@s.whatsapp.net'] = '123456789012345@lid';
    await presence(n, '5511888887777');
    await presence(n, '5511888886666');
    await waitFor(() => sock.presences.length === 2);
    expect(sock.presences).toEqual(
      expect.arrayContaining([
        { state: 'composing', jid: '123456789012345@lid' },
        { state: 'composing', jid: '5511888886666@s.whatsapp.net' },
      ]),
    );
  });

  it('never sends a chat state older than the last one taken for that chat (AD-078 review)', async () => {
    const { n, sock } = await connected();
    await waitFor(() => sock.online.length === 1);
    const now = Date.now();
    await presence(n, '5511888887777', new Date(now));
    await waitFor(() => sock.presences.length === 1);
    await presence(n, '5511888887777', new Date(now - 1_000));
    await new Promise((r) => setTimeout(r, 300));
    expect(sock.presences).toHaveLength(1);
  });

  it('sends composing to the chat and nothing else (criterion 13)', async () => {
    const { n, sock } = await connected();
    await presence(n, '5511888887777');
    await presence(n, '120363000000000000@g.us');
    await waitFor(() => sock.presences.length === 2);
    expect(sock.presences).toEqual(
      expect.arrayContaining([
        { state: 'composing', jid: '5511888887777@s.whatsapp.net' },
        { state: 'composing', jid: '120363000000000000@g.us' },
      ]),
    );
    expect(sock.online.filter((s) => s === 'available')).toHaveLength(1);
    expect(sock.sent).toHaveLength(0);
  });

  it('drops a presence older than 10 s (criterion 13)', async () => {
    const { n, sock } = await connected();
    await presence(n, '5511888887777', new Date(Date.now() - 11_000));
    await presence(n, '5511888886666');
    await waitFor(() => sock.presences.length === 1);
    await new Promise((r) => setTimeout(r, 200));
    expect(sock.presences).toEqual([{ state: 'composing', jid: '5511888886666@s.whatsapp.net' }]);
  });

  it('refuses a state other than a chat state (criterion 13)', async () => {
    await expect(
      enqueuePresence(h.redis, {
        numberId: '00000000-0000-4000-8000-000000000001',
        agencyId: '00000000-0000-4000-8000-000000000001',
        companyId: '00000000-0000-4000-8000-000000000001',
        to: '5511888887777',
        state: 'available' as 'composing',
      }),
    ).rejects.toThrow();
  });
});

// 57-inbox-replies S4: the customer typing, on a chat an attendant looks at
describe('typing watch', () => {
  const CONVERSATION = '00000000-0000-4000-8000-0000000000c1';
  const JID = '5511888887777@s.whatsapp.net';
  const LID = '123456789@lid';
  const watch = (n: N, jids = [JID, LID]) =>
    enqueuePresenceWatch(
      h.redis,
      {
        numberId: n.id,
        agencyId: n.agencyId,
        companyId: n.companyId,
        conversationId: CONVERSATION,
        jids,
      },
      { prefix: h.prefix },
    );
  const says = (sock: FakeSocket, id: string, state: string) =>
    sock.ev.emit('presence.update', { id, presences: { [id]: { lastKnownPresence: state } } });

  async function listen(numberCompany: string) {
    const events: RealtimeEvent[] = [];
    const sub = h.redis.duplicate(SUBSCRIBER_REDIS);
    await sub.subscribe(REALTIME_CHANNEL);
    sub.on('message', (_c, m: string) => {
      const e = JSON.parse(m) as RealtimeEvent;
      if (e.companyId === numberCompany && e.kind === 'typing') events.push(e);
    });
    return { events, end: () => sub.disconnect() };
  }

  it('subscribes once, goes online and tells only the watched chat (19, 22, 23)', async () => {
    const { n, sock } = await connected();
    const { events, end } = await listen(n.companyId);
    says(sock, JID, 'composing');
    await watch(n);
    await waitFor(() => sock.subscribed.length === 2);
    await watch(n);
    says(sock, '5511777776666@s.whatsapp.net', 'composing');
    says(sock, JID, 'available');
    says(sock, LID, 'composing');
    says(sock, LID, 'composing');
    says(sock, JID, 'available');
    says(sock, JID, 'recording');
    await waitFor(() => events.length >= 3);
    await new Promise((r) => setTimeout(r, 200));
    end();
    expect(events.map((e) => [e.conversationId, e.typing])).toEqual([
      [CONVERSATION, 'composing'],
      [CONVERSATION, 'paused'],
      [CONVERSATION, 'recording'],
    ]);
    expect(sock.subscribed).toEqual([JID, LID]);
    expect(sock.online).toEqual(['unavailable', 'available']);
  });

  it('watches the LID that Baileys knows when the panel has only the phone', async () => {
    const { n, sock } = await connected();
    sock.lids[JID] = LID;
    await watch(n, [JID]);
    await waitFor(() => sock.subscribed.length === 2);
    expect(sock.subscribed).toEqual([JID, LID]);
  });

  it('goes offline and quiet when the watch ends (22)', async () => {
    const { n, sock } = await connected({ typingWatchMs: 300 });
    const { events, end } = await listen(n.companyId);
    await watch(n);
    await waitFor(() => sock.online.length === 3);
    expect(sock.online).toEqual(['unavailable', 'available', 'unavailable']);
    says(sock, JID, 'composing');
    await new Promise((r) => setTimeout(r, 200));
    end();
    expect(events).toEqual([]);
  });

  it('drops the watch when the number cannot go online (24)', async () => {
    const { n, sock } = await connected();
    await waitFor(() => sock.online.length === 1);
    sock.failNextOnline = true;
    await watch(n);
    await new Promise((r) => setTimeout(r, 400));
    expect(sock.subscribed).toEqual([]);
    expect(sock.online).toEqual(['unavailable']);
  });
});

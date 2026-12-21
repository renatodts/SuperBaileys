import { enqueuePresence } from '@superbaileys/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Session } from '../src/session.js';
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

async function connected() {
  const n = await h.addNumber('running');
  const s = new Session(targetOf(n), h.deps(), () => {});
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

  it('never goes online or types while the number hides its online (AD-068)', async () => {
    const { n, sock } = await connected();
    await waitFor(() => sock.online.length === 1);
    sock.privacySettings = { last: 'contacts', online: 'match_last_seen' };
    await presence(n, '5511888887777');
    await new Promise((r) => setTimeout(r, 300));
    expect(sock.presences).toEqual([]);
    expect(sock.online).toEqual(['unavailable']);
    // no answer from WhatsApp counts as hidden too
    sock.privacySettings = null;
    await presence(n, '5511888886666');
    await new Promise((r) => setTimeout(r, 300));
    expect(sock.presences).toEqual([]);
    // the first read after connect asks WhatsApp again; Baileys' copy is used within 5 min
    expect(sock.privacyReads).toContain(true);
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

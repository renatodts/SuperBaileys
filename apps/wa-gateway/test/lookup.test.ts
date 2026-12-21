import { randomUUID } from 'node:crypto';
import { enqueueLookup } from '@superbaileys/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Session } from '../src/session.js';
import { lookupPhone } from '../src/socket.js';
import { createHarness, FakeSocket, type Harness, targetOf, waitFor } from './harness.js';

// 51-http-integrations criterion 28: the lock holder tells whether a phone is on WhatsApp, and no
// answer is a failure, never "not on WhatsApp".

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

async function started(open = true) {
  const n = await h.addNumber('running');
  const s = new Session(targetOf(n), h.deps(), () => {});
  live.push(s);
  expect(await s.start()).toBe(true);
  const sock = FakeSocket.instances.at(-1) as FakeSocket;
  if (open) {
    sock.open();
    await waitFor(() => h.publisher.statusesOf(n.id).includes('connected'));
  }
  const ask = async (phone: string, now?: Date) => {
    const callId = randomUUID();
    await enqueueLookup(
      h.redis,
      { numberId: n.id, agencyId: n.agencyId, companyId: n.companyId, callId, phone },
      { prefix: h.prefix, ...(now ? { now } : {}) },
    );
    return { callId, agencyId: n.agencyId, companyId: n.companyId };
  };
  const answered = (callId: string) => h.publisher.hooks.find((x) => x.callId === callId);
  return { sock, ask, answered };
}

describe('the Baileys calls behind it', () => {
  const sock = (answer: { jid: string; exists: boolean }[] | undefined, lid: string | null) => ({
    onWhatsApp: async () => answer,
    signalRepository: { lidMapping: { getLIDForPN: async () => lid } },
  });
  it('tells no answer from no account, and drops the device part', async () => {
    const jid = '551188887777:4@s.whatsapp.net';
    await expect(lookupPhone(sock(undefined, null), '1')).rejects.toThrow('no answer');
    expect(await lookupPhone(sock([], null), '1')).toBeNull();
    expect(await lookupPhone(sock([{ jid, exists: false }], null), '1')).toBeNull();
    expect(await lookupPhone(sock([{ jid, exists: true }], '777:4@lid'), '1')).toEqual({
      jid: '551188887777@s.whatsapp.net',
      lid: '777@lid',
    });
    expect(await lookupPhone(sock([{ jid, exists: true }], null), '1')).toMatchObject({
      lid: null,
    });
  });
});

describe('number lookup', () => {
  it('answers the ids, no account, or a failure', async () => {
    const { sock, ask, answered } = await started();
    const ids = { jid: '551188887777@s.whatsapp.net', lid: '77777777777777@lid' };
    sock.accounts = { '5511988887777': ids };
    const known = await ask('5511988887777');
    await waitFor(() => !!answered(known.callId));
    expect(answered(known.callId)).toEqual({ ...known, found: ids });

    const none = await ask('5511900000000');
    await waitFor(() => !!answered(none.callId));
    expect(answered(none.callId)).toEqual({ ...none, found: { jid: null, lid: null } });

    sock.accounts = null;
    const failed = await ask('5511988887777');
    await waitFor(() => !!answered(failed.callId));
    expect(answered(failed.callId)).toEqual({ ...failed, found: { failed: true } });
    expect(sock.sent).toHaveLength(0);
  });

  it('drops a question older than the call may be', async () => {
    const { sock, ask, answered } = await started();
    const old = await ask('5511988880001', new Date(Date.now() - 11 * 60_000));
    const next = await ask('5511988880002');
    await waitFor(() => !!answered(next.callId));
    expect(answered(old.callId)).toBeUndefined();
    expect(sock.lookups).toEqual(['5511988880002']);
  });

  it('asks nothing while the number is not connected', async () => {
    const { sock, ask, answered } = await started(false);
    const { callId } = await ask('5511988880003');
    await new Promise((r) => setTimeout(r, 400));
    expect(sock.lookups).toEqual([]);
    expect(answered(callId)).toBeUndefined();
  });
});

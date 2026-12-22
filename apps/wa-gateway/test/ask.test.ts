import { randomUUID } from 'node:crypto';
import { Boom } from '@hapi/boom';
import {
  askLookup,
  askPhoto,
  LOOKUPS_PER_DAY,
  type MediaStore,
  takeQuestion,
  waAskQueueName,
} from '@superbaileys/shared';
import { Queue } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Limiter } from '../src/media.js';
import { isWhatsAppAddress, PHOTO_MAX_BYTES, pictureType, storePhoto } from '../src/photo.js';
import { Session } from '../src/session.js';
import { createHarness, FakeSocket, type Harness, targetOf, waitFor } from './harness.js';

// 61-crm-tools door 4: the api asks, the gateway that holds the number answers in Redis.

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

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const HERE = 'https://pps.whatsapp.net/v/t61/photo.jpg?token=secret';
const ID = '5511988887777@s.whatsapp.net';

const memory = () => {
  const objects = new Map<string, { body: Buffer; type: string }>();
  const store: MediaStore = {
    put: async (k, body, type) => void objects.set(k, { body, type }),
    get: async (k) => objects.get(k)?.body ?? null,
    delete: async (k) => void objects.delete(k),
  };
  return { objects, store };
};

async function started(open = true, answer: () => Response = () => new Response(JPEG)) {
  const n = await h.addNumber('running');
  const { objects, store } = memory();
  const fetched: { url: string; redirect: string | undefined }[] = [];
  const s = new Session(
    targetOf(n),
    h.deps({
      media: { store, download: async () => JPEG, maxBytes: 1024, limiter: new Limiter(2) },
      photo: {
        fetch: (async (url: string, init?: RequestInit) => {
          fetched.push({ url, redirect: init?.redirect });
          return answer();
        }) as typeof fetch,
      },
    }),
    () => {},
  );
  live.push(s);
  expect(await s.start()).toBe(true);
  const sock = FakeSocket.instances.at(-1) as FakeSocket;
  if (open) {
    sock.open();
    await waitFor(() => h.publisher.statusesOf(n.id).includes('connected'));
  }
  const who = { numberId: n.id, agencyId: n.agencyId, companyId: n.companyId };
  const options = { prefix: h.prefix, waitMs: 3_000 };
  return {
    sock,
    n,
    objects,
    fetched,
    lookup: (phone: string) => askLookup(h.redis, { ...who, askId: randomUUID(), phone }, options),
    photo: (jid = ID) =>
      askPhoto(h.redis, { ...who, askId: randomUUID(), jid, key: 'contacts/a/b/c' }, options),
  };
}

describe('is this phone on WhatsApp (criterion 4)', () => {
  it('answers the ids, no account, or a failure', async () => {
    const { sock, lookup } = await started();
    const ids = { jid: '551188887777@s.whatsapp.net', lid: '777@lid' };
    sock.accounts = { '5511988887777': ids };
    expect(await lookup('5511988887777')).toEqual(ids);
    expect(await lookup('5511900000000')).toEqual({ jid: null, lid: null });
    sock.accounts = null;
    expect(await lookup('5511988887777')).toEqual({ failed: true });
    expect(sock.sent).toHaveLength(0);
  });

  it('fails at once when the number is not connected, and never asks', async () => {
    const { sock, lookup } = await started(false);
    expect(await lookup('5511988887777')).toEqual({ failed: true });
    expect(sock.lookups).toEqual([]);
  });

  it('gives up without a gateway, and leaves nothing for one that comes later', async () => {
    const n = await h.addNumber('running');
    const who = { numberId: n.id, agencyId: n.agencyId, companyId: n.companyId };
    const askId = randomUUID();
    const options = { prefix: h.prefix, waitMs: 300 };
    expect(await askLookup(h.redis, { ...who, askId, phone: '5511988887777' }, options)).toBeNull();
    const queue = new Queue(waAskQueueName(n.id), { connection: h.redis, prefix: h.prefix });
    expect(await queue.getJob(`ask-${askId}`)).toBeUndefined();
    await queue.close();
  });
});

describe('the photo of a contact (criteria 13, 15)', () => {
  it('stores the picture by its own bytes and answers', async () => {
    const { sock, photo, objects, fetched } = await started();
    sock.photos[ID] = HERE;
    expect(await photo()).toEqual({ photo: 'stored' });
    expect(objects.get('contacts/a/b/c')).toEqual({ body: JPEG, type: 'image/jpeg' });
    expect(fetched).toEqual([{ url: HERE, redirect: 'error' }]);
  });

  it('tells no photo, or a hidden one, from a failure', async () => {
    const { sock, photo, objects } = await started();
    expect(await photo()).toEqual({ photo: 'none' });
    sock.photos[ID] = new Boom('item-not-found', { data: 404 });
    expect(await photo()).toEqual({ photo: 'none' });
    sock.photos[ID] = new Boom('not-authorized', { data: 401 });
    expect(await photo()).toEqual({ photo: 'none' });
    sock.photos[ID] = new Boom('Timed Out', { statusCode: 408 });
    expect(await photo()).toEqual({ photo: 'failed' });
    expect(objects.size).toBe(0);
  });

  it.each<[string, () => Response]>([
    ['is not a picture', () => new Response('<html>')],
    ['is too large', () => new Response(Buffer.concat([JPEG, Buffer.alloc(PHOTO_MAX_BYTES)]))],
    ['is refused', () => new Response(JPEG, { status: 403 })],
  ])('stores nothing when the file %s', async (_name, answer) => {
    const { sock, photo, objects } = await started(true, answer);
    sock.photos[ID] = HERE;
    expect(await photo()).toEqual({ photo: 'failed' });
    expect(objects.size).toBe(0);
  });

  it.each([
    'http://pps.whatsapp.net/a',
    'https://whatsapp.net.evil.com/a',
    'https://evilwhatsapp.net/a',
    'https://pps.whatsapp.net:8443/a',
    'https://x@pps.whatsapp.net/a',
    'https://127.0.0.1/a',
    'nada',
  ])('never fetches %s', async (address) => {
    expect(isWhatsAppAddress(address)).toBe(false);
    let asked = 0;
    const fetching = async () => {
      asked += 1;
      return new Response(JPEG);
    };
    await expect(
      storePhoto(memory().store, 'k', address, { fetch: fetching as typeof fetch }),
    ).rejects.toThrow('photo_address');
    expect(asked).toBe(0);
  });

  it('knows JPEG, PNG and WebP only', () => {
    expect(pictureType(JPEG)).toBe('image/jpeg');
    expect(pictureType(Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'))).toBe('image/png');
    expect(pictureType(Buffer.from('RIFF1234WEBPVP8 '))).toBe('image/webp');
    expect(pictureType(Buffer.from('RIFF1234WAVE'))).toBeNull();
    expect(pictureType(Buffer.from('<svg xmlns'))).toBeNull();
  });
});

describe('the limit of a day (criterion 6)', () => {
  it('counts a phone once, stops at the limit and starts again the next day', async () => {
    const numberId = randomUUID();
    const now = new Date('2026-12-22T15:00:00Z');
    const take = (phone: string, at = now) =>
      takeQuestion(h.redis, 'lookup', numberId, phone, { now: at });
    for (let i = 0; i < LOOKUPS_PER_DAY; i++) expect(await take(`p${i}`)).toBe(true);
    expect(await take('p0')).toBe(true);
    expect(await take('outro')).toBe(false);
    // 23:59 in São Paulo is still the same day
    expect(await take('outro', new Date('2026-12-23T02:59:00Z'))).toBe(false);
    expect(await take('outro', new Date('2026-12-23T03:01:00Z'))).toBe(true);
    const [key] = await h.redis.keys(`wa:asked:lookup:${numberId}:*`);
    expect(await h.redis.ttl(key as string)).toBeGreaterThan(0);
    expect((await h.redis.smembers(key as string)).join()).not.toContain('p1');
  });
});

import { createAuthCipher, schema, withSystem } from '@superbaileys/db';
import { BufferJSON, initAuthCreds, proto } from 'baileys';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPaired, readCreds, usePostgresAuthState } from '../src/auth-store.js';
import { APP_SECRET, createHarness, type Harness } from './harness.js';

let h: Harness;
const cipher = createAuthCipher(APP_SECRET);

beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.close();
});

const rowsOf = (numberId: string) =>
  withSystem(h.owner.db, (tx) =>
    tx.select().from(schema.waAuthKeys).where(eq(schema.waAuthKeys.numberId, numberId)),
  );

describe('Postgres auth store (criterion 5)', () => {
  it('saves and reloads initAuthCreds() with Buffers intact', async () => {
    const n = await h.addNumber();
    const a = await usePostgresAuthState(h.app.db, cipher, n);
    await a.saveCreds();
    const b = await usePostgresAuthState(h.app.db, cipher, n);
    expect(b.state.creds).toEqual(a.state.creds);
    expect(Buffer.isBuffer(b.state.creds.noiseKey.private)).toBe(true);
    // a fresh number starts unpaired
    expect(isPaired(b.state.creds)).toBe(false);
  });

  it('round-trips every key type, app-state-sync-key as a protobuf object', async () => {
    const n = await h.addNumber();
    const a = await usePostgresAuthState(h.app.db, cipher, n);
    const creds = initAuthCreds();
    const syncKey = proto.Message.AppStateSyncKeyData.fromObject({
      keyData: Buffer.from('k'.repeat(32)),
      timestamp: 123,
    });
    await a.state.keys.set({
      'pre-key': { '1': creds.signedPreKey.keyPair },
      session: { 'a.0': Buffer.from([1, 2, 3]) },
      'sender-key': { 'g::a': Buffer.from([4]) },
      'sender-key-memory': { g: { a: true } },
      'app-state-sync-key': { AAAA: syncKey },
      'lid-mapping': { '5511': '123@lid' },
      'device-list': { '5511': ['0', '1'] },
      'identity-key': { 'a.0': Buffer.from([9]) },
      'message-secret': { m1: { secret: Buffer.alloc(32, 7), timestampS: 10 } },
    });
    const b = await usePostgresAuthState(h.app.db, cipher, n);
    expect(await b.state.keys.get('pre-key', ['1'])).toEqual({ '1': creds.signedPreKey.keyPair });
    expect(await b.state.keys.get('session', ['a.0', 'missing'])).toEqual({
      'a.0': Buffer.from([1, 2, 3]),
    });
    expect(await b.state.keys.get('sender-key-memory', ['g'])).toEqual({ g: { a: true } });
    expect(await b.state.keys.get('device-list', ['5511'])).toEqual({ '5511': ['0', '1'] });
    expect(await b.state.keys.get('message-secret', ['m1'])).toEqual({
      m1: { secret: Buffer.alloc(32, 7), timestampS: 10 },
    });
    const got = await b.state.keys.get('app-state-sync-key', ['AAAA']);
    expect(got.AAAA).toBeInstanceOf(proto.Message.AppStateSyncKeyData);
    expect(Buffer.from(got.AAAA?.keyData ?? []).toString()).toBe('k'.repeat(32));
    const ids: string[] = [];
    for await (const id of b.state.keys.listIds?.('session') ?? []) ids.push(id);
    expect(ids).toEqual(['a.0']);
  });

  it('deletes a key set to null', async () => {
    const n = await h.addNumber();
    const a = await usePostgresAuthState(h.app.db, cipher, n);
    await a.state.keys.set({ session: { x: Buffer.from([1]) } });
    await a.state.keys.set({ session: { x: null } });
    expect(await a.state.keys.get('session', ['x'])).toEqual({});
    expect((await rowsOf(n.id)).filter((r) => r.type === 'session')).toHaveLength(0);
  });

  it('applies writes of one number in the order they were made', async () => {
    const n = await h.addNumber();
    const a = await usePostgresAuthState(h.app.db, cipher, n);
    const writes: Promise<void>[] = [];
    for (const id of [31, 61, 91]) {
      a.state.creds.nextPreKeyId = id;
      writes.push(a.saveCreds());
    }
    await Promise.all(writes);
    expect((await readCreds(h.app.db, cipher, n))?.nextPreKeyId).toBe(91);
  });
});

describe('stored credentials are ciphertext (criterion 6)', () => {
  it('no row contains the JSON of its value', async () => {
    const n = await h.addNumber();
    const a = await usePostgresAuthState(h.app.db, cipher, n);
    await a.saveCreds();
    await a.state.keys.set({ 'lid-mapping': { '5511': 'plain-lid-value@lid' } });
    const rows = await rowsOf(n.id);
    expect(rows.length).toBe(2);
    const json = JSON.stringify(a.state.creds, BufferJSON.replacer);
    for (const r of rows) {
      expect(r.value.toString('utf8')).not.toContain('plain-lid-value');
      expect(r.value.toString('utf8')).not.toContain(json.slice(0, 40));
      expect(r.value.toString('utf8')).not.toContain('noiseKey');
    }
  });

  it('a value copied onto another row does not decrypt', async () => {
    const n = await h.addNumber();
    const a = await usePostgresAuthState(h.app.db, cipher, n);
    await a.state.keys.set({ session: { one: Buffer.from([1]), two: Buffer.from([2]) } });
    const rows = await rowsOf(n.id);
    const one = rows.find((r) => r.keyId === 'one');
    await withSystem(h.owner.db, (tx) =>
      tx
        .update(schema.waAuthKeys)
        .set({ value: one?.value as Buffer })
        .where(eq(schema.waAuthKeys.keyId, 'two')),
    );
    await expect(a.state.keys.get('session', ['two'])).rejects.toThrow(/cannot be decrypted/);
  });
});

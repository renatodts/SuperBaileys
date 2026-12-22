import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type ContactEvent, type StoreChange, sendContactEvent } from '../src/index.js';
import { SIM_FEED_KEY, SIM_SEND_SECRET, type SimStore, startSimStore } from '../src/sim.js';

// 72-store-contacts: telling the simulated store about contacts, and its own reading of what changed.

let sim: SimStore;
beforeAll(async () => {
  sim = await startSimStore();
});
afterAll(() => sim.close());
beforeEach(() => sim.reset());

const o = { mode: 'test' as const, simHosts: ['127.0.0.1'], timeoutMs: 1000 };
const changed = (version: number, over: object = {}): ContactEvent => ({
  type: 'contact.changed',
  data: {
    id: 'c1',
    version,
    name: 'Ana',
    whatsapp: '5548999990000',
    email: null,
    conversationUrl: null,
    ...over,
  },
});
let n = 0;
const send = (event: ContactEvent, sendSecret = SIM_SEND_SECRET) =>
  sendContactEvent({ baseUrl: sim.baseUrl, sendSecret }, `msg-${++n}`, event, o);

describe('telling about a contact', () => {
  it('applies only a greater version (20)', async () => {
    expect(await send(changed(2))).toEqual({ ok: true, applied: true });
    expect(await send(changed(2, { name: 'Late' }))).toEqual({ ok: true, applied: false });
    expect(await send(changed(1))).toEqual({ ok: true, applied: false });
    expect(sim.contacts.get('c1')).toMatchObject({ version: 2, name: 'Ana' });
    expect(await send({ type: 'contact.deleted', data: { id: 'c1', version: 3 } })).toEqual({
      ok: true,
      applied: true,
    });
    expect(sim.contacts.get('c1')).toMatchObject({ deleted: true, name: null, whatsapp: null });
  });

  it('says what the store refused, and what may be tried again', async () => {
    expect(await send(changed(1, { whatsapp: 5 }))).toEqual({
      ok: false,
      refused: true,
      code: 'invalid',
      field: 'data.whatsapp',
    });
    expect(await send(changed(1), `whsec_${Buffer.alloc(32).toString('base64')}`)).toMatchObject({
      refused: false,
      code: 'bad_signature',
      store: true,
    });
    sim.state.saleFaults = { c1: 'garbage' };
    expect(await send(changed(1))).toMatchObject({ refused: false, code: 'invalid_answer' });
  });
});

describe('its own reading of the changes (20)', () => {
  let server: Server;
  let address = '';
  const asked: (string | null)[] = [];
  const entries: StoreChange[] = [
    { ...changed(1), timestamp: '2026-12-22T12:00:00.000Z' },
    { ...changed(4, { name: 'New' }), timestamp: '2026-12-22T12:01:00.000Z' },
  ];
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.headers.authorization !== `Bearer ${SIM_FEED_KEY}`) return res.writeHead(401).end();
      const after = new URL(req.url ?? '', 'http://x').searchParams.get('after');
      asked.push(after);
      const at = Number(after ?? 0);
      const changes = entries.slice(at, at + 1);
      res.end(JSON.stringify({ changes, next: String(at + changes.length) }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/changes`;
  });
  afterAll(() => server.close());

  it('reads page after page and goes on from where it stopped', async () => {
    expect(await sim.readChanges(address, SIM_FEED_KEY)).toBe(2);
    expect(sim.contacts.get('c1')).toMatchObject({ version: 4, name: 'New' });
    expect(await sim.readChanges(address, SIM_FEED_KEY)).toBe(0);
    expect(asked).toEqual([null, '1', '2', '2']);
    await expect(sim.readChanges(address, 'other')).rejects.toThrow('401');
  });
});

import { randomBytes, randomUUID } from 'node:crypto';
import { createAiClient } from '@superbaileys/ai';
import { type FakeProvider, startFakeProvider } from '@superbaileys/ai/testing';
import {
  createDb,
  createSecretCipher,
  createWaNumber,
  type DbHandle,
  schema,
  type WaNumber,
  withSystem,
} from '@superbaileys/db';
import { allowConnections, createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import {
  type MediaStore,
  type RealtimeEvent,
  TRANSCRIBE_QUEUE,
  transcribeJobId,
} from '@superbaileys/shared';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  processTranscribe,
  retryable,
  type TranscribeOptions,
  TranscribeRetry,
} from '../src/transcribe.js';
import { processWaInbound, processWaUpdate } from '../src/wa.js';

// 27-audio-transcription in the worker: a stored audio queues a job; the job reads the file,
// calls the provider once and writes the transcript (criteria 3, 4, 7, 11, 12, 15, 22), against a
// fake provider and an in-memory store.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const cipher = createSecretCipher('z'.repeat(40), 'ai_connections/v1');
let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
let provider: FakeProvider;
let number: WaNumber;
let transcribeQ: Queue;
const events: RealtimeEvent[] = [];
const realtime = async (e: RealtimeEvent) => {
  events.push(e);
};
const files = new Map<string, Buffer>();
const store: MediaStore = {
  put: async (k, b) => {
    files.set(k, b);
  },
  get: async (k) => files.get(k) ?? null,
  delete: async (k) => {
    files.delete(k);
  },
};

const options = (): TranscribeOptions => ({
  redis,
  cipher,
  store,
  realtime,
  prefix,
  client: createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 500 }),
});

beforeAll(async () => {
  provider = await startFakeProvider();
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  const companyId = await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(schema.agencies).values({ name: 'A', slug: 'a' }).returning();
    const [c] = await tx
      .insert(schema.companies)
      .values({ agencyId: a?.id as string, name: 'X' })
      .returning();
    const connId = randomUUID();
    await tx.insert(schema.aiConnections).values({
      id: connId,
      agencyId: a?.id as string,
      name: 'Fake',
      preset: 'custom',
      baseUrl: provider.url,
      apiKey: cipher.encrypt(
        Buffer.from('sk-audio-secret-7777'),
        `ai_connections:${connId}:api_key`,
      ),
      keyHint: '7777',
    });
    await allowConnections(tx);
    await tx.insert(schema.aiTranscription).values({
      agencyId: a?.id as string,
      companyId: c?.id as string,
      enabled: true,
      connectionId: connId,
      model: 'whisper-large-v3-turbo',
    });
    return c?.id as string;
  });
  number = (await createWaNumber(owner.db, { companyId, label: 'n' })) as WaNumber;
  transcribeQ = new Queue(TRANSCRIBE_QUEUE, { connection: redis, prefix });
});

afterAll(async () => {
  await transcribeQ.obliterate({ force: true }).catch(() => undefined);
  await transcribeQ.close();
  redis.disconnect();
  await provider.close();
  await app.close();
  await owner.close();
  await tdb.drop();
});

beforeEach(() => {
  provider.reset('/audio/transcriptions');
  events.length = 0;
});

const tenant = () => ({
  numberId: number.id,
  agencyId: number.agencyId,
  companyId: number.companyId,
});
let seq = 0;

/** A customer's voice note, received, stored by the gateway and reported to the worker. */
async function storedVoiceNote(mimetype = 'audio/ogg; codecs=opus') {
  const waMessageId = `A${++seq}-${randomBytes(3).toString('hex')}`;
  await processWaInbound(
    app.db,
    {
      type: 'wa.message.inbound',
      ...tenant(),
      at: new Date().toISOString(),
      waMessageId,
      chatJid: `55118888${String(70_000 + seq)}@s.whatsapp.net`,
      fromMe: false,
      timestamp: Math.floor(Date.now() / 1000),
      kind: 'audio',
      media: {
        mimetype,
        seconds: 7,
        ptt: true,
        directPath: '/v/p',
        mediaKey: 'a2V5',
        fileLength: 100,
      },
      offline: false,
    },
    realtime,
    { connection: redis, prefix, maxMb: 1 },
  );
  const key = `media/${waMessageId}`;
  files.set(key, Buffer.from(`OggS-${waMessageId}`));
  const update = {
    type: 'wa.message.update',
    ...tenant(),
    at: new Date().toISOString(),
    waMessageId,
    change: 'media',
    media: { status: 'stored', key, size: 100 },
  };
  await processWaUpdate(app.db, update, { realtime, transcribe: { connection: redis, prefix } });
  const [m] = await withSystem(owner.db, (tx) =>
    tx.select().from(schema.messages).where(eq(schema.messages.waMessageId, waMessageId)),
  );
  if (!m) throw new Error('no message');
  const t = (m.payload as { transcript?: { attempt?: string } }).transcript;
  const job = t?.attempt
    ? await transcribeQ.getJob(transcribeJobId({ messageId: m.id, attempt: t.attempt }))
    : undefined;
  return { m, job, update };
}

const transcriptOf = async (messageId: string) => {
  const [m] = await withSystem(owner.db, (tx) =>
    tx.select().from(schema.messages).where(eq(schema.messages.id, messageId)),
  );
  return (m?.payload as { transcript?: Record<string, unknown> } | undefined)?.transcript;
};

describe('a received voice note (criteria 3, 4, 11, 22)', () => {
  it('a stored audio queues one job; a repeated report queues no second one', async () => {
    const { m, job, update } = await storedVoiceNote();
    expect(job?.data).toMatchObject({
      type: 'transcribe',
      messageId: m.id,
      companyId: number.companyId,
    });
    await processWaUpdate(app.db, update, { realtime, transcribe: { connection: redis, prefix } });
    const jobs = (await transcribeQ.getJobs(['waiting', 'delayed'])).filter(
      (j) => j.data.messageId === m.id,
    );
    expect(jobs).toHaveLength(1);
  });

  it('the job sends the file and writes the transcript once, publishing ids only', async () => {
    provider.on('/audio/transcriptions', { json: { text: 'quero agendar para amanhã' } });
    const { m, job } = await storedVoiceNote();
    const before = provider.requests.length;
    const r = await processTranscribe(app.db, job?.data, options());
    expect(r).toMatchObject({ status: 'done', seconds: 7 });
    expect(await transcriptOf(m.id)).toMatchObject({
      status: 'done',
      text: 'quero agendar para amanhã',
    });
    const sent = provider.requests.at(-1);
    expect(sent?.headers.authorization).toBe('Bearer sk-audio-secret-7777');
    expect(sent?.body).toContain('filename="audio.ogg"');
    expect(sent?.body).toContain(`OggS-${m.waMessageId}`);
    expect(events.at(-1)).toEqual({
      agencyId: number.agencyId,
      companyId: number.companyId,
      conversationId: m.conversationId,
      kind: 'message',
    });
    // the same job again: no second call (criterion 11)
    expect((await processTranscribe(app.db, job?.data, options())).status).toBe('skip');
    expect(provider.requests.length).toBe(before + 1);
    const usage = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.aiUsage).where(eq(schema.aiUsage.source, 'transcribe')),
    );
    expect(usage.some((u) => u.audioSeconds === 7 && u.outcome === 'ok')).toBe(true);
    expect(JSON.stringify(usage)).not.toContain('agendar');
  });

  it('an unsupported format fails without a call', async () => {
    const { m, job } = await storedVoiceNote('audio/amr');
    const before = provider.requests.length;
    expect(await processTranscribe(app.db, job?.data, options())).toMatchObject({
      status: 'failed',
      code: 'unsupported_format',
    });
    expect(provider.requests.length).toBe(before);
    expect(await transcriptOf(m.id)).toMatchObject({
      status: 'failed',
      reason: 'unsupported_format',
    });
  });
});

describe('a file missing from storage (review finding 4)', () => {
  it('fails without a call and without a usage row', async () => {
    const { m, job } = await storedVoiceNote();
    files.clear();
    const before = provider.requests.length;
    const usage = () =>
      withSystem(owner.db, (tx) =>
        tx.select().from(schema.aiUsage).where(eq(schema.aiUsage.source, 'transcribe')),
      );
    const rows = (await usage()).length;
    expect(await processTranscribe(app.db, job?.data, options())).toMatchObject({
      status: 'failed',
      code: 'media_not_stored',
    });
    expect(provider.requests.length).toBe(before);
    expect(await usage()).toHaveLength(rows);
    expect(await transcriptOf(m.id)).toMatchObject({
      status: 'failed',
      reason: 'media_not_stored',
    });
  });
});

describe('failures and retries (criteria 12, 15)', () => {
  it('a 5xx stays pending for a retry, then fails on the last attempt; a 404 fails at once', async () => {
    provider.on('/audio/transcriptions', { status: 503, json: {} });
    const { m, job } = await storedVoiceNote();
    expect(
      (await processTranscribe(app.db, job?.data, options(), { made: 0, max: 3 })).status,
    ).toBe('retry');
    expect(await transcriptOf(m.id)).toMatchObject({ status: 'pending' });
    expect(
      await processTranscribe(app.db, job?.data, options(), { made: 2, max: 3 }),
    ).toMatchObject({
      status: 'failed',
      code: 'ai_provider_error',
    });
    provider.on('/audio/transcriptions', { status: 404, json: {} });
    const other = await storedVoiceNote();
    expect(
      await processTranscribe(app.db, other.job?.data, options(), { made: 0, max: 3 }),
    ).toMatchObject({
      status: 'failed',
      code: 'ai_model_not_found',
    });
  });

  it('a timeout is retried once, then fails and counts its seconds', async () => {
    provider.on('/audio/transcriptions', { json: { text: 'tarde' }, delayMs: 900 });
    const { m, job } = await storedVoiceNote();
    expect(
      (await processTranscribe(app.db, job?.data, options(), { made: 0, max: 3 })).status,
    ).toBe('retry');
    expect(
      await processTranscribe(app.db, job?.data, options(), { made: 1, max: 3 }),
    ).toMatchObject({
      status: 'failed',
      code: 'ai_timeout',
    });
    expect(await transcriptOf(m.id)).toMatchObject({ status: 'failed', reason: 'ai_timeout' });
    expect(retryable('ai_timeout', undefined, 0)).toBe(true);
    expect(retryable('ai_timeout', undefined, 1)).toBe(false);
    expect(retryable('ai_provider_error', 400, 0)).toBe(false);
    expect(retryable('ai_rate_limited', 429, 2)).toBe(true);
  });

  it('a third job of one company while two are in flight is busy', async () => {
    const key = `transcribe:slots:${number.companyId}`;
    await redis.del(key);
    const now = Date.now();
    await redis.zadd(key, now + 60_000, 'a', now + 60_000, 'b');
    const { job } = await storedVoiceNote();
    expect((await processTranscribe(app.db, job?.data, options())).status).toBe('busy');
    await redis.del(key);
  });
});

describe('a Mistral connection (AD-056)', () => {
  const setPreset = (preset: string) =>
    withSystem(owner.db, (tx) => tx.update(schema.aiConnections).set({ preset }));

  it('sends the audio converted to MP3, without response_format', async () => {
    await setPreset('mistral');
    try {
      provider.on('/audio/transcriptions', { json: { text: 'bom dia', segments: [] } });
      const { m, job } = await storedVoiceNote();
      const seen: Buffer[] = [];
      const r = await processTranscribe(app.db, job?.data, {
        ...options(),
        toMp3: async (b) => {
          seen.push(b);
          return Buffer.from('ID3-fake-mp3');
        },
      });
      expect(r).toMatchObject({ status: 'done' });
      expect(seen[0]?.toString()).toBe(`OggS-${m.waMessageId}`);
      const sent = provider.requests.at(-1);
      expect(sent?.body).toContain('filename="audio.mp3"');
      expect(sent?.body).toContain('Content-Type: audio/mpeg');
      expect(sent?.body).toContain('ID3-fake-mp3');
      expect(sent?.body).not.toContain('name="response_format"');
      expect(await transcriptOf(m.id)).toMatchObject({ status: 'done', text: 'bom dia' });
    } finally {
      await setPreset('custom');
    }
  });

  it('a failed conversion fails as unsupported format without a call', async () => {
    await setPreset('mistral');
    try {
      const { m, job } = await storedVoiceNote();
      const before = provider.requests.length;
      expect(
        await processTranscribe(app.db, job?.data, {
          ...options(),
          toMp3: async () => {
            throw new Error('ffmpeg failed');
          },
        }),
      ).toMatchObject({ status: 'failed', code: 'unsupported_format' });
      expect(provider.requests.length).toBe(before);
      expect(await transcriptOf(m.id)).toMatchObject({
        status: 'failed',
        reason: 'unsupported_format',
      });
    } finally {
      await setPreset('custom');
    }
  });
});

describe('a provider refusal is logged with its status and message (AD-056)', () => {
  it('returns httpStatus and the redacted provider message, never the key', async () => {
    provider.on('/audio/transcriptions', {
      status: 422,
      json: { detail: [{ msg: 'Unsupported audio sk-audio-secret-7777', loc: ['body', 'file'] }] },
    });
    const { job } = await storedVoiceNote();
    const r = await processTranscribe(app.db, job?.data, options());
    expect(r).toMatchObject({ status: 'failed', code: 'ai_provider_error', httpStatus: 422 });
    expect(r.providerMessage).toContain('Unsupported audio');
    expect(r.providerMessage).not.toContain('sk-audio-secret-7777');
  });

  it('a retried 5xx keeps the status and message for the failed log line', async () => {
    provider.on('/audio/transcriptions', {
      status: 503,
      json: { error: { message: 'overloaded' } },
    });
    const { job } = await storedVoiceNote();
    const r = await processTranscribe(app.db, job?.data, options(), { made: 0, max: 3 });
    expect(r).toMatchObject({ status: 'retry', httpStatus: 503, providerMessage: 'overloaded' });
    const e = new TranscribeRetry(r.code ?? '', r.httpStatus, r.providerMessage);
    expect(e).toMatchObject({ httpStatus: 503, providerMessage: 'overloaded' });
  });
});

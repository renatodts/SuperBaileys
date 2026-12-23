import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AiActor } from '../src/ai.js';
import { deleteConnection, updateConnection, usageReport } from '../src/ai.js';
import { createDb, type DbHandle } from '../src/client.js';
import { applyMessageUpdate, ingestInbound, listMessages } from '../src/inbox.js';
import { applyMediaResult } from '../src/media.js';
import {
  agencies,
  aiConnections,
  aiUsage,
  auditLog,
  companies,
  contacts,
  conversations,
  messages,
  users,
  waNumbers,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import {
  applyTranscription,
  audioFileName,
  audioNotReady,
  audioSeconds,
  autoTranscription,
  getTranscriptionSetting,
  prepareTranscription,
  putTranscriptionSetting,
  queueTranscription,
  type TranscribeJobRef,
  transcriptView,
} from '../src/transcription.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 27-audio-transcription: the company setting, queueing, the job's checks and writes, the
// timeline view and the bot's wait, against Postgres with RLS. The provider call is the worker's
// (apps/worker/test/transcribe.test.ts).

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cipher = createSecretCipher('x'.repeat(40), 'ai_connections/v1');
const id = { agency: '', other: '', x: '', y: '', number: '', conn: '', otherConn: '' };
let admin: AiActor;
let agent: AiActor;

const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);
const cfgCfg = { cipher, privateHosts: [] as string[] };

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await withSystem(owner.db, async (tx) => {
    const [a, b] = await tx
      .insert(agencies)
      .values([
        { name: 'A', slug: 'a' },
        { name: 'B', slug: 'b' },
      ])
      .returning();
    if (!a || !b) throw new Error('seed');
    const [x, y] = await tx
      .insert(companies)
      .values([
        { agencyId: a.id, name: 'X' },
        { agencyId: a.id, name: 'Y' },
      ])
      .returning();
    await tx.insert(users).values({ name: 'Ana', email: 'ana@x.test', passwordHash: 'x' });
    const [n] = await tx
      .insert(waNumbers)
      .values({ agencyId: a.id, companyId: x?.id as string, label: 'Loja' })
      .returning();
    const connId = randomUUID();
    const otherConn = randomUUID();
    await tx.insert(aiConnections).values([
      {
        id: connId,
        agencyId: a.id,
        name: 'Groq',
        preset: 'groq',
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: cipher.encrypt(
          Buffer.from('gsk-test-key-1234'),
          `ai_connections:${connId}:api_key`,
        ),
        keyHint: '1234',
        monthlyAudioMinutesPerCompany: 10,
      },
      {
        id: otherConn,
        agencyId: b.id,
        name: 'Other',
        preset: 'openai',
        baseUrl: 'https://x.test/v1',
      },
    ]);
    Object.assign(id, {
      agency: a.id,
      other: b.id,
      x: x?.id,
      y: y?.id,
      number: n?.id,
      conn: connId,
      otherConn,
    });
  });
  const [u] = await withSystem(owner.db, (tx) => tx.select().from(users));
  admin = {
    id: u?.id as string,
    name: 'Ana',
    agencyId: id.agency,
    isMaster: false,
    roleIn: (c) => (c === id.x ? 'admin' : null),
  };
  agent = { ...admin, roleIn: (c) => (c === id.x ? 'agent' : null) };
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const enable = (enabled = true, model = 'whisper-large-v3-turbo') =>
  inX((tx) => putTranscriptionSetting(tx, admin, id.x, { enabled, connectionId: id.conn, model }));

let seq = 0;
/** A received audio, stored the way the worker stores a gateway's `media` result. */
async function receivedAudio(
  over: {
    mimetype?: string;
    seconds?: number;
    size?: number;
    store?: boolean;
    history?: boolean;
  } = {},
) {
  seq += 1;
  const waMessageId = `WA-${randomUUID()}`;
  await ingestInbound(app.db, {
    agencyId: id.agency,
    companyId: id.x,
    numberId: id.number,
    waMessageId,
    chatJid: `55119${String(30_000_000 + seq)}@s.whatsapp.net`,
    fromMe: false,
    pushName: 'Bia',
    timestamp: Math.floor(Date.now() / 1000),
    kind: 'audio',
    text: null,
    media: {
      mimetype: over.mimetype ?? 'audio/ogg; codecs=opus',
      seconds: over.seconds ?? 12,
      ptt: true,
      directPath: '/x',
      mediaKey: 'k',
      fileLength: over.size ?? 20_000,
    },
  } as never);
  if (over.history) {
    await withSystem(owner.db, (tx) =>
      tx
        .update(messages)
        .set({ payload: { history: true, media: { status: 'pending', mimetype: 'audio/ogg' } } })
        .where(eq(messages.waMessageId, waMessageId)),
    );
  }
  const result =
    over.store === false
      ? null
      : await applyMediaResult(app.db, {
          agencyId: id.agency,
          companyId: id.x,
          numberId: id.number,
          waMessageId,
          status: 'stored',
          key: `media/${waMessageId}`,
          size: over.size ?? 20_000,
        });
  const [m] = await withSystem(owner.db, (tx) =>
    tx.select().from(messages).where(eq(messages.waMessageId, waMessageId)),
  );
  if (!m) throw new Error('no message');
  return { m, result };
}

const reload = async (messageId: string) =>
  (
    await withSystem(owner.db, (tx) => tx.select().from(messages).where(eq(messages.id, messageId)))
  )[0];

const transcriptOf = async (messageId: string) =>
  ((await reload(messageId))?.payload as { transcript?: Record<string, unknown> } | undefined)
    ?.transcript;

const meta = { connectionId: '', model: 'whisper-large-v3-turbo', seconds: 12, durationMs: 800 };

describe('the company setting (criteria 1, 2)', () => {
  it('reads as off without a row; an admin turns it on and an audit row is written', async () => {
    const before = await inX((tx) => getTranscriptionSetting(tx, admin, id.x));
    expect(before).toMatchObject({ enabled: false, connectionId: null, limitMinutes: null });
    const saved = await enable();
    expect(saved).toMatchObject({
      enabled: true,
      connectionId: id.conn,
      model: 'whisper-large-v3-turbo',
      usedSeconds: 0,
      limitMinutes: 10,
    });
    const audits = await withSystem(owner.db, (tx) =>
      tx.select().from(auditLog).where(eq(auditLog.action, 'transcription.update')),
    );
    expect(audits.at(-1)?.detail).toEqual({ enabled: true, connection: 'Groq' });
    // saving the same again writes no second audit row
    await enable();
    const again = await withSystem(owner.db, (tx) =>
      tx.select().from(auditLog).where(eq(auditLog.action, 'transcription.update')),
    );
    expect(again).toHaveLength(audits.length);
  });

  it('refuses an empty model, no connection, another agency connection, attendants and other companies', async () => {
    await expect(
      inX((tx) =>
        putTranscriptionSetting(tx, admin, id.x, {
          enabled: true,
          connectionId: id.conn,
          model: ' ',
        }),
      ),
    ).rejects.toMatchObject({ status: 400, code: 'model_required' });
    await expect(
      inX((tx) =>
        putTranscriptionSetting(tx, admin, id.x, { enabled: true, connectionId: null, model: 'm' }),
      ),
    ).rejects.toMatchObject({ status: 400, code: 'connection_required' });
    await expect(
      inX((tx) =>
        putTranscriptionSetting(tx, admin, id.x, {
          enabled: true,
          connectionId: id.otherConn,
          model: 'm',
        }),
      ),
    ).rejects.toMatchObject({ status: 404, code: 'connection_not_found' });
    await expect(inX((tx) => getTranscriptionSetting(tx, agent, id.x))).rejects.toMatchObject({
      status: 403,
    });
    await expect(inX((tx) => getTranscriptionSetting(tx, admin, id.y))).rejects.toMatchObject({
      status: 404,
    });
  });

  it('a connection used by a company setting cannot be deleted (door 1)', async () => {
    await enable();
    const master: AiActor = { ...admin, isMaster: true, roleIn: () => 'admin' };
    await expect(
      withTenant(app.db, { agencyId: id.agency, companyIds: '*' }, (tx) =>
        deleteConnection(tx, master, id.conn),
      ),
    ).rejects.toMatchObject({ status: 409, code: 'connection_in_use' });
  });
});

describe('a contact out of the AI (93-privacy criterion 30)', () => {
  it('has no audio transcribed: not by itself, not asked, not what was queued', async () => {
    await enable();
    const { m } = await receivedAudio();
    const ref = { agencyId: id.agency, companyId: id.x, messageId: m.id };
    const queued = await autoTranscription(app.db, ref);
    const [chat] = await withSystem(owner.db, (tx) =>
      tx.select().from(conversations).where(eq(conversations.id, m.conversationId)),
    );
    await withSystem(owner.db, (tx) =>
      tx
        .update(contacts)
        .set({ aiOff: true })
        .where(eq(contacts.id, chat?.contactId as string)),
    );
    const prepared = await prepareTranscription(app.db, cipher, queued as TranscribeJobRef);
    expect(prepared.kind).not.toBe('call');
    expect(await transcriptOf(m.id)).toMatchObject({ status: 'failed', reason: 'ai_off' });
    await expect(inX((tx) => queueTranscription(tx, m.id, { manual: true }))).rejects.toMatchObject(
      {
        status: 409,
        code: 'ai_off',
      },
    );
  });
});

describe('queueing (criteria 3, 6, 8, 23)', () => {
  it('a stored received audio goes pending with one attempt; a repeated store adds none', async () => {
    await enable();
    const { m } = await receivedAudio();
    const job = await autoTranscription(app.db, {
      agencyId: id.agency,
      companyId: id.x,
      messageId: m.id,
    });
    expect(job).toMatchObject({ messageId: m.id, companyId: id.x });
    expect(await transcriptOf(m.id)).toMatchObject({ status: 'pending', attempt: job?.attempt });
    const again = await autoTranscription(app.db, {
      agencyId: id.agency,
      companyId: id.x,
      messageId: m.id,
    });
    expect(again).toBeNull();
    // the media result says the file just became stored
    const { result } = await receivedAudio();
    expect(result).toMatchObject({ stored: true });
  });

  it('nothing is queued while transcription is off, nor for history or a deleted audio', async () => {
    await enable(false);
    const off = await receivedAudio();
    expect(
      await autoTranscription(app.db, {
        agencyId: id.agency,
        companyId: id.x,
        messageId: off.m.id,
      }),
    ).toBeNull();
    expect(await transcriptOf(off.m.id)).toBeUndefined();
    await enable();
    const deleted = await receivedAudio();
    await withSystem(owner.db, (tx) =>
      tx.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, deleted.m.id)),
    );
    expect(
      await autoTranscription(app.db, {
        agencyId: id.agency,
        companyId: id.x,
        messageId: deleted.m.id,
      }),
    ).toBeNull();
  });

  it('an audio over 600 s fails as too long without a job; 600 s is queued', async () => {
    await enable();
    const long = await receivedAudio({ seconds: 601 });
    expect(
      await autoTranscription(app.db, {
        agencyId: id.agency,
        companyId: id.x,
        messageId: long.m.id,
      }),
    ).toBeNull();
    expect(await transcriptOf(long.m.id)).toMatchObject({
      status: 'failed',
      reason: 'audio_too_long',
    });
    const edge = await receivedAudio({ seconds: 600 });
    expect(
      await autoTranscription(app.db, {
        agencyId: id.agency,
        companyId: id.x,
        messageId: edge.m.id,
      }),
    ).not.toBeNull();
    const big = await receivedAudio({ seconds: 0, size: 26 * 1024 * 1024 });
    expect(
      await autoTranscription(app.db, {
        agencyId: id.agency,
        companyId: id.x,
        messageId: big.m.id,
      }),
    ).toBeNull();
  });

  it('"Transcrever" refuses busy, done, off and not stored; a failed or stale one gets a new attempt', async () => {
    await enable();
    const { m } = await receivedAudio();
    const first = await inX((tx) => queueTranscription(tx, m.id, { manual: true }));
    expect(first).not.toBeNull();
    await expect(inX((tx) => queueTranscription(tx, m.id, { manual: true }))).rejects.toMatchObject(
      {
        status: 409,
        code: 'transcript_busy',
      },
    );
    // eleven minutes later the pending attempt is stale and may be retried (break H2)
    const later = new Date(Date.now() + 11 * 60_000);
    const second = await inX((tx) => queueTranscription(tx, m.id, { manual: true, now: later }));
    expect(second?.attempt).not.toBe(first?.attempt);
    await applyTranscription(
      app.db,
      second as TranscribeJobRef,
      { error: 'ai_unreachable' },
      { ...meta, connectionId: id.conn },
    );
    const third = await inX((tx) => queueTranscription(tx, m.id, { manual: true }));
    expect(third).not.toBeNull();
    await applyTranscription(
      app.db,
      third as TranscribeJobRef,
      { text: 'oi' },
      { ...meta, connectionId: id.conn },
    );
    await expect(inX((tx) => queueTranscription(tx, m.id, { manual: true }))).rejects.toMatchObject(
      {
        code: 'transcript_done',
      },
    );
    const notStored = await receivedAudio({ store: false });
    await expect(
      inX((tx) => queueTranscription(tx, notStored.m.id, { manual: true })),
    ).rejects.toMatchObject({ status: 422, code: 'media_not_stored' });
    await enable(false);
    const { m: off } = await receivedAudio();
    await expect(
      inX((tx) => queueTranscription(tx, off.id, { manual: true })),
    ).rejects.toMatchObject({
      status: 409,
      code: 'transcription_off',
    });
  });

  it('"Transcrever" covers a history audio once its file is stored', async () => {
    await enable();
    const { m } = await receivedAudio({ history: true, store: false });
    await withSystem(owner.db, (tx) =>
      tx
        .update(messages)
        .set({
          payload: {
            history: true,
            media: { status: 'stored', key: 'k1', mimetype: 'audio/ogg', seconds: 3 },
          },
        })
        .where(eq(messages.id, m.id)),
    );
    expect(
      await autoTranscription(app.db, { agencyId: id.agency, companyId: id.x, messageId: m.id }),
    ).toBeNull();
    expect(await inX((tx) => queueTranscription(tx, m.id, { manual: true }))).not.toBeNull();
  });
});

describe('the job (criteria 4, 6, 7, 9, 11, 13, 14)', () => {
  async function queued(over: Parameters<typeof receivedAudio>[0] = {}) {
    await enable();
    const { m } = await receivedAudio(over);
    const job = await autoTranscription(app.db, {
      agencyId: id.agency,
      companyId: id.x,
      messageId: m.id,
    });
    if (!job) throw new Error('not queued');
    return { m, job };
  }

  it('prepares the call from the company setting with the decrypted key and the file name', async () => {
    const { job } = await queued();
    const p = await prepareTranscription(app.db, cipher, job);
    expect(p).toMatchObject({
      kind: 'call',
      connectionId: id.conn,
      model: 'whisper-large-v3-turbo',
      fileName: 'audio.ogg',
      mimetype: 'audio/ogg',
      seconds: 12,
      conn: { apiKey: 'gsk-test-key-1234', preset: 'groq' },
    });
  });

  it('writes done once with one usage row; an old attempt or a second run changes nothing', async () => {
    const { m, job } = await queued();
    const changed = await applyTranscription(
      app.db,
      job,
      { text: ' quero agendar ' },
      { ...meta, connectionId: id.conn },
    );
    expect(changed).toMatchObject({ companyId: id.x });
    expect(await transcriptOf(m.id)).toMatchObject({ status: 'done', text: 'quero agendar' });
    expect(
      await applyTranscription(
        app.db,
        job,
        { text: 'de novo' },
        { ...meta, connectionId: id.conn },
      ),
    ).toBeNull();
    expect(await prepareTranscription(app.db, cipher, job)).toEqual({ kind: 'skip' });
    const usage = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(aiUsage)
        .where(and(eq(aiUsage.source, 'transcribe'), eq(aiUsage.outcome, 'ok'))),
    );
    expect(
      usage.filter((u) => u.durationMs === 800 && u.audioSeconds === 12).length,
    ).toBeGreaterThan(0);
    expect(usage.every((u) => u.promptTokens === 0 && u.completionTokens === 0)).toBe(true);
    const stale = { ...job, attempt: randomUUID() };
    expect(await prepareTranscription(app.db, cipher, stale)).toEqual({ kind: 'skip' });
  });

  it('fails visibly what it refuses: off, unsupported format, empty text', async () => {
    const aac = await queued({ mimetype: 'audio/aac' });
    expect(await prepareTranscription(app.db, cipher, aac.job)).toMatchObject({
      kind: 'failed',
      reason: 'unsupported_format',
    });
    const off = await queued();
    await enable(false);
    expect(await prepareTranscription(app.db, cipher, off.job)).toMatchObject({
      kind: 'failed',
      reason: 'transcription_off',
    });
    // a cleared setting (no row, 46-aiconn-delete criterion 6) fails the same way
    const cleared = await queued();
    await inX((tx) =>
      putTranscriptionSetting(tx, admin, id.x, { enabled: false, connectionId: null, model: '' }),
    );
    expect(await prepareTranscription(app.db, cipher, cleared.job)).toMatchObject({
      kind: 'failed',
      reason: 'transcription_off',
    });
    const empty = await queued();
    await applyTranscription(app.db, empty.job, { text: '  ' }, { ...meta, connectionId: id.conn });
    expect(await transcriptOf(empty.m.id)).toMatchObject({
      status: 'failed',
      reason: 'empty_transcript',
    });
  });

  it('a message deleted for everyone is never sent and its late text is not kept', async () => {
    const { m, job } = await queued();
    await withSystem(owner.db, (tx) =>
      tx.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, m.id)),
    );
    expect(await prepareTranscription(app.db, cipher, job)).toEqual({ kind: 'skip' });
    await applyTranscription(app.db, job, { text: 'segredo' }, { ...meta, connectionId: id.conn });
    expect(JSON.stringify(await transcriptOf(m.id))).not.toContain('segredo');
  });

  it('a timeout counts its seconds against the cap; the cap refuses once reached; 0 blocks', async () => {
    const t = await queued();
    await applyTranscription(
      app.db,
      t.job,
      { error: 'ai_timeout', billed: true },
      { ...meta, connectionId: id.conn, seconds: 30 },
    );
    const [row] = await withSystem(owner.db, (tx) =>
      tx.select().from(aiUsage).where(eq(aiUsage.outcome, 'ai_timeout')),
    );
    expect(row?.audioSeconds).toBe(30);
    // fill the month up to exactly 10 minutes
    const used = await inX((tx) => getTranscriptionSetting(tx, admin, id.x));
    await withSystem(owner.db, (tx) =>
      tx.insert(aiUsage).values({
        agencyId: id.agency,
        companyId: id.x,
        connectionId: id.conn,
        source: 'transcribe',
        model: 'm',
        outcome: 'ok',
        audioSeconds: 600 - used.usedSeconds,
      }),
    );
    const capped = await queued();
    expect(await prepareTranscription(app.db, cipher, capped.job)).toMatchObject({
      kind: 'failed',
      reason: 'audio_budget_exhausted',
    });
    await expect(
      inX((tx) => queueTranscription(tx, capped.m.id, { manual: true })),
    ).rejects.toMatchObject({
      status: 429,
      code: 'audio_budget_exhausted',
    });
    const master: AiActor = { ...admin, isMaster: true, roleIn: () => 'admin' };
    const report = await withTenant(app.db, { agencyId: id.agency, companyIds: '*' }, (tx) =>
      usageReport(tx, master),
    );
    expect(report.rows.find((r) => r.connectionId === id.conn)).toMatchObject({
      audioSeconds: expect.any(Number),
      audioLimitMinutes: 10,
    });
    // a master raises the cap; 0 would block every call
    await withTenant(app.db, { agencyId: id.agency, companyIds: '*' }, (tx) =>
      updateConnection(tx, master, cfgCfg, id.conn, { monthlyAudioMinutesPerCompany: 0 }),
    );
    const blocked = await queued();
    expect(await prepareTranscription(app.db, cipher, blocked.job)).toMatchObject({
      reason: 'audio_budget_exhausted',
    });
    await expect(
      withTenant(app.db, { agencyId: id.agency, companyIds: '*' }, (tx) =>
        updateConnection(tx, master, cfgCfg, id.conn, { monthlyAudioMinutesPerCompany: 1.5 }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_audio_minutes' });
    await withTenant(app.db, { agencyId: id.agency, companyIds: '*' }, (tx) =>
      updateConnection(tx, master, cfgCfg, id.conn, { monthlyAudioMinutesPerCompany: 100_000 }),
    );
  });

  it('a call in flight counts against the cap, so two jobs never spend past it (review finding 3)', async () => {
    const master: AiActor = { ...admin, isMaster: true, roleIn: () => 'admin' };
    const setCap = (minutes: number) =>
      withTenant(app.db, { agencyId: id.agency, companyIds: '*' }, (tx) =>
        updateConnection(tx, master, cfgCfg, id.conn, { monthlyAudioMinutesPerCompany: minutes }),
      );
    // a clean month: no usage and no earlier call in flight
    await withSystem(owner.db, async (tx) => {
      await tx.delete(aiUsage).where(eq(aiUsage.source, 'transcribe'));
      await tx.update(messages).set({ payload: {} }).where(eq(messages.companyId, id.x));
      await tx.insert(aiUsage).values({
        agencyId: id.agency,
        companyId: id.x,
        connectionId: id.conn,
        source: 'transcribe',
        model: 'm',
        outcome: 'ok',
        audioSeconds: 51,
      });
    });
    await setCap(1);
    const a = await queued();
    const b = await queued();
    expect(await prepareTranscription(app.db, cipher, a.job)).toMatchObject({ kind: 'call' });
    // 51 s used + 12 s in flight reach the 60 s cap
    expect(await prepareTranscription(app.db, cipher, b.job)).toMatchObject({
      kind: 'failed',
      reason: 'audio_budget_exhausted',
    });
    // the written result ends the reservation; a retry of the same job is not counted twice
    expect(await prepareTranscription(app.db, cipher, a.job)).toMatchObject({ kind: 'call' });
    await applyTranscription(app.db, a.job, { text: 'ok' }, { ...meta, connectionId: id.conn });
    expect(Object.keys((await transcriptOf(a.m.id)) ?? {})).not.toContain('calling');
    await setCap(100_000);
  });

  it('a file missing from storage fails without a usage row (review finding 4)', async () => {
    const { m, job } = await queued();
    const before = await withSystem(owner.db, (tx) => tx.select().from(aiUsage));
    await applyTranscription(
      app.db,
      job,
      { error: 'media_not_stored', noCall: true },
      { ...meta, connectionId: id.conn },
    );
    expect(await transcriptOf(m.id)).toMatchObject({
      status: 'failed',
      reason: 'media_not_stored',
    });
    expect(await withSystem(owner.db, (tx) => tx.select().from(aiUsage))).toHaveLength(
      before.length,
    );
  });

  it('a message deleted for everyone on WhatsApp drops its transcript (review finding 2)', async () => {
    const { m, job } = await queued();
    await applyTranscription(app.db, job, { text: 'segredo' }, { ...meta, connectionId: id.conn });
    expect(await transcriptOf(m.id)).toMatchObject({ status: 'done' });
    await applyMessageUpdate(app.db, {
      agencyId: id.agency,
      companyId: id.x,
      numberId: id.number,
      change: 'deleted',
      waMessageId: m.waMessageId as string,
    } as never);
    const after = await reload(m.id);
    expect(after?.deletedAt).not.toBeNull();
    expect(JSON.stringify(after?.payload)).not.toContain('segredo');
  });
});

describe('the timeline and the bot wait (criteria 5, 6, 16, 19, 23)', () => {
  it('the timeline shows the transcript, hides it when deleted and marks a stale pending failed', () => {
    const now = new Date();
    const at = (ms: number) => new Date(now.getTime() - ms).toISOString();
    expect(transcriptView('audio', { transcript: { status: 'done', text: 'oi' } }, false)).toEqual({
      status: 'done',
      text: 'oi',
    });
    expect(
      transcriptView('audio', { transcript: { status: 'done', text: 'oi' } }, true),
    ).toBeNull();
    expect(
      transcriptView('audio', { transcript: { status: 'pending', at: at(60_000) } }, false, now),
    ).toEqual({ status: 'pending' });
    expect(
      transcriptView(
        'audio',
        { transcript: { status: 'pending', at: at(11 * 60_000) } },
        false,
        now,
      ),
    ).toEqual({ status: 'failed', reason: 'stale' });
    expect(transcriptView('text', { transcript: { status: 'done', text: 'x' } }, false)).toBeNull();
  });

  it('listMessages returns the transcript and whether "Transcrever" applies', async () => {
    await enable();
    const { m } = await receivedAudio();
    const page = await inX((tx) => listMessages(tx, m.conversationId));
    expect(page.items.at(-1)).toMatchObject({ transcript: null, canTranscribe: true });
    const job = await autoTranscription(app.db, {
      agencyId: id.agency,
      companyId: id.x,
      messageId: m.id,
    });
    await applyTranscription(
      app.db,
      job as TranscribeJobRef,
      { text: 'bom dia' },
      { ...meta, connectionId: id.conn },
    );
    const after = await inX((tx) => listMessages(tx, m.conversationId));
    expect(after.items.at(-1)).toMatchObject({
      transcript: { status: 'done', text: 'bom dia' },
      canTranscribe: false,
    });
  });

  it('a customer audio not ready makes the bot wait at most 30 s; off or done does not', async () => {
    await enable();
    const pending = await receivedAudio({ store: false });
    const wait = (now?: Date) =>
      inX((tx) => audioNotReady(tx, id.x, pending.m.conversationId, now));
    expect(await wait()).toBe(true);
    // the Business app's greeting after the audio answers nothing (67-automatic-replies criterion 5)
    const [greeting] = await withSystem(owner.db, (tx) =>
      tx
        .insert(messages)
        .values({
          agencyId: pending.m.agencyId,
          companyId: pending.m.companyId,
          conversationId: pending.m.conversationId,
          waNumberId: pending.m.waNumberId,
          direction: 'out',
          authorType: 'phone',
          kind: 'text',
          text: 'Obrigado pelo contato!',
          payload: { automatic: true },
          createdAt: new Date(pending.m.createdAt.getTime() + 1),
        })
        .returning(),
    );
    expect(await wait()).toBe(true);
    await withSystem(owner.db, (tx) =>
      tx
        .update(messages)
        .set({ payload: {} })
        .where(eq(messages.id, greeting?.id as string)),
    );
    expect(await wait()).toBe(false);
    await withSystem(owner.db, (tx) =>
      tx.delete(messages).where(eq(messages.id, greeting?.id as string)),
    );
    expect(await wait(new Date(Date.now() + 31_000))).toBe(false);
    await enable(false);
    expect(await wait()).toBe(false);
    await enable();
    const stored = await receivedAudio();
    const w2 = () => inX((tx) => audioNotReady(tx, id.x, stored.m.conversationId));
    expect(await w2()).toBe(true); // stored without a transcript yet
    const job = await autoTranscription(app.db, {
      agencyId: id.agency,
      companyId: id.x,
      messageId: stored.m.id,
    });
    expect(await w2()).toBe(true); // pending
    await applyTranscription(
      app.db,
      job as TranscribeJobRef,
      { text: 'ok' },
      { ...meta, connectionId: id.conn },
    );
    expect(await w2()).toBe(false);
  });
});

describe('pure rules (criteria 4, 7, 14)', () => {
  it('maps mimetypes to the file name the provider reads', () => {
    expect(audioFileName('audio/ogg; codecs=opus')).toBe('audio.ogg');
    expect(audioFileName('audio/mpeg')).toBe('audio.mp3');
    expect(audioFileName('audio/mp4')).toBe('audio.m4a');
    expect(audioFileName('audio/wav')).toBe('audio.wav');
    expect(audioFileName('audio/webm')).toBe('audio.webm');
    expect(audioFileName('audio/aac')).toBeNull();
    expect(audioFileName('audio/amr')).toBeNull();
  });

  it('meters WhatsApp seconds, else size at 4,000 bytes a second, at least 1', () => {
    expect(audioSeconds({ media: { seconds: 11.2 } })).toBe(12);
    expect(audioSeconds({ media: { size: 40_001 } })).toBe(11);
    expect(audioSeconds({ media: {} })).toBe(1);
  });
});

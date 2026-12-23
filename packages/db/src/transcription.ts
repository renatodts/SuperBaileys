import { randomUUID } from 'node:crypto';
import { and, eq, gte, lt, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { AiActor } from './ai.js';
import { monthRange } from './ai.js';
import { aiIsOffFor } from './ai-off.js';
import { notAutomatic } from './automatic.js';
import type { Db, Tx } from './client.js';
import { type Changed, InboxError } from './inbox.js';
import { aiConnections, aiTranscription, aiUsage, messages } from './schema.js';
import { withTenant } from './tenant.js';
import { type AuthCipher, AuthKeyUnreadableError } from './wa-crypto.js';

// Audio transcription (27-audio-transcription, AD-046). The setting is one row per company; the
// transcript lives in `messages.payload.transcript`; the provider call happens in the worker's
// `transcribe` job, outside any transaction. Every rule that decides an outcome is here.

/** Longest audio sent to a provider (PO proxy Q6). */
export const TRANSCRIBE_MAX_SECONDS = 600;
/** The providers' own file limit (OpenAI, Groq free tier). */
export const TRANSCRIBE_MAX_BYTES = 25 * 1024 * 1024;
/** A `pending` older than this reads as `failed` `stale` and may be retried (criteria 16, 23). */
export const TRANSCRIPT_STALE_MS = 10 * 60_000;
/** How long an AI turn waits for a customer's audio (PO proxy Q5, criterion 19). */
export const BOT_AUDIO_WAIT_MS = 30_000;
/** Default monthly cap per company on a connection (PO proxy Q2, door 3). */
export const DEFAULT_AUDIO_MINUTES = 300;
export const AUDIO_MINUTES_MAX = 100_000;
/** Bytes per second used when WhatsApp gave no duration (criterion 14). */
const BYTES_PER_SECOND = 4_000;
export const TRANSCRIPT_TEXT_MAX = 20_000;

export type TranscriptStatus = 'pending' | 'done' | 'failed';

/** What `payload.transcript` holds (door 4). */
export interface StoredTranscript {
  status: TranscriptStatus;
  attempt?: string;
  text?: string;
  reason?: string;
  model?: string;
  at?: string;
}

/** What the timeline may show (criteria 5, 6, 16): never the attempt or the model. */
export interface TranscriptView {
  status: TranscriptStatus;
  text?: string;
  reason?: string;
}

export function storedTranscript(payload: unknown): StoredTranscript | null {
  const t = (payload as { transcript?: unknown } | null)?.transcript;
  if (!t || typeof t !== 'object') return null;
  const s = (t as { status?: unknown }).status;
  if (s !== 'pending' && s !== 'done' && s !== 'failed') return null;
  return t as StoredTranscript;
}

const isStale = (t: StoredTranscript, now: Date) =>
  t.status === 'pending' && (!t.at || now.getTime() - Date.parse(t.at) > TRANSCRIPT_STALE_MS);

export function transcriptView(
  kind: string,
  payload: unknown,
  deleted: boolean,
  now = new Date(),
): TranscriptView | null {
  if (kind !== 'audio' || deleted) return null;
  const t = storedTranscript(payload);
  if (!t) return null;
  if (isStale(t, now)) return { status: 'failed', reason: 'stale' };
  if (t.status === 'done') return { status: 'done', text: t.text ?? '' };
  if (t.status === 'failed') return { status: 'failed', reason: t.reason ?? 'ai_provider_error' };
  return { status: 'pending' };
}

/**
 * Whether "Transcrever" / "Tentar de novo" applies (criterion 23), with transcription on: a
 * stored, live audio with no transcript, a failed one or a stale pending one.
 */
export function canTranscribe(
  kind: string,
  payload: unknown,
  deleted: boolean,
  now = new Date(),
): boolean {
  if (kind !== 'audio' || deleted) return false;
  const m = mediaOf(payload);
  if (m.status !== 'stored' || !m.key) return false;
  const t = storedTranscript(payload);
  return !t || t.status === 'failed' || isStale(t, now);
}

/** The text of a `done` transcript of a live message, for the AI context (criterion 18). */
export function transcriptText(kind: string, payload: unknown, deleted = false): string | null {
  if (kind !== 'audio' || deleted) return null;
  const t = storedTranscript(payload);
  return t?.status === 'done' && t.text ? t.text : null;
}

const FORMATS: Record<string, string> = {
  'audio/ogg': 'ogg',
  'audio/opus': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/webm': 'webm',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
};

/** The multipart file name the provider reads the format from (criteria 4, 7); null = refused. */
export function audioFileName(mimetype: string | undefined): string | null {
  const base = (mimetype ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const ext = FORMATS[base];
  return ext ? `audio.${ext}` : null;
}

interface AudioMedia {
  status?: string;
  key?: string;
  mimetype?: string;
  seconds?: number;
  size?: number;
  fileLength?: number;
}

const mediaOf = (payload: unknown) =>
  ((payload as { media?: AudioMedia } | null)?.media ?? {}) as AudioMedia;

/** Seconds metered for an audio (criterion 14): WhatsApp's duration, else its size, at least 1. */
export function audioSeconds(payload: unknown): number {
  const m = mediaOf(payload);
  if (typeof m.seconds === 'number' && m.seconds > 0) return Math.ceil(m.seconds);
  const size = typeof m.size === 'number' ? m.size : m.fileLength;
  if (typeof size === 'number' && size > 0) return Math.max(1, Math.ceil(size / BYTES_PER_SECOND));
  return 1;
}

function tooLong(payload: unknown): boolean {
  const m = mediaOf(payload);
  if (typeof m.seconds === 'number' && m.seconds > TRANSCRIBE_MAX_SECONDS) return true;
  const size = typeof m.size === 'number' ? m.size : m.fileLength;
  return typeof size === 'number' && size > TRANSCRIBE_MAX_BYTES;
}

// ------------------------------------------------------------------ setting (criteria 1, 2)

export interface TranscriptionSetting {
  companyId: string;
  enabled: boolean;
  connectionId: string | null;
  model: string;
  /** Seconds transcribed this UTC month on the chosen connection. */
  usedSeconds: number;
  /** The chosen connection's monthly cap in minutes; null without a connection. */
  limitMinutes: number | null;
}

export interface TranscriptionInput {
  enabled: boolean;
  connectionId: string | null;
  model: string;
}

function requireAdminOf(a: AiActor, companyId: string): void {
  const role = a.roleIn(companyId);
  if (!role) throw new InboxError(404, 'not_found');
  if (role !== 'admin') throw new InboxError(403, 'forbidden');
}

/** Seconds of audio a company transcribed on a connection in the current UTC month (criterion 13). */
export async function audioSecondsThisMonth(
  tx: Tx,
  companyId: string,
  connectionId: string,
  now = new Date(),
): Promise<number> {
  const { from, to } = monthRange(undefined, now);
  const [r] = await tx
    .select({ n: sql<string>`coalesce(sum(${aiUsage.audioSeconds}), 0)` })
    .from(aiUsage)
    .where(
      and(
        eq(aiUsage.companyId, companyId),
        eq(aiUsage.connectionId, connectionId),
        eq(aiUsage.source, 'transcribe'),
        gte(aiUsage.createdAt, from),
        lt(aiUsage.createdAt, to),
      ),
    );
  return Number(r?.n ?? 0);
}

async function settingRow(tx: Tx, companyId: string, lock = false) {
  const q = tx.select().from(aiTranscription).where(eq(aiTranscription.companyId, companyId));
  const [row] = lock ? await q.for('update') : await q;
  return row ?? null;
}

async function viewOf(tx: Tx, companyId: string): Promise<TranscriptionSetting> {
  const row = await settingRow(tx, companyId);
  if (!row) {
    return {
      companyId,
      enabled: false,
      connectionId: null,
      model: '',
      usedSeconds: 0,
      limitMinutes: null,
    };
  }
  const [conn] = await tx
    .select({ limit: aiConnections.monthlyAudioMinutesPerCompany })
    .from(aiConnections)
    .where(eq(aiConnections.id, row.connectionId));
  return {
    companyId,
    enabled: row.enabled,
    connectionId: row.connectionId,
    model: row.model,
    usedSeconds: await audioSecondsThisMonth(tx, companyId, row.connectionId),
    limitMinutes: conn?.limit ?? null,
  };
}

export async function getTranscriptionSetting(
  tx: Tx,
  a: AiActor,
  companyId: string,
): Promise<TranscriptionSetting> {
  requireAdminOf(a, companyId);
  return viewOf(tx, companyId);
}

/** Saves the company's setting (criteria 1, 2); writes only what changed and one audit row. */
export async function putTranscriptionSetting(
  tx: Tx,
  a: AiActor,
  companyId: string,
  input: TranscriptionInput,
): Promise<TranscriptionSetting> {
  requireAdminOf(a, companyId);
  const model = input.model.trim().replace(/\s+/g, ' ');
  if (model.length > 200) throw new InboxError(400, 'invalid_model');
  if (!input.connectionId) {
    if (input.enabled) throw new InboxError(400, 'connection_required');
    // "Nenhuma" (46-aiconn-delete criterion 7): the company's choice is cleared, so it no longer
    // holds the connection; a delete of that connection may have cleared it already
    const existing = await settingRow(tx, companyId, true);
    if (existing) {
      await tx.delete(aiTranscription).where(eq(aiTranscription.id, existing.id));
      await auditSetting(tx, a, companyId, {
        enabled: false,
        connection: null,
        cleared: true,
        ...(existing.enabled ? { wasEnabled: true } : {}),
      });
    }
    return viewOf(tx, companyId);
  }
  if (input.enabled && !model) throw new InboxError(400, 'model_required');
  // lock order: the connection, then the setting row, as `deleteConnection` (criterion 11)
  const [conn] = await tx
    .select({ id: aiConnections.id, name: aiConnections.name })
    .from(aiConnections)
    .where(and(eq(aiConnections.id, input.connectionId), eq(aiConnections.agencyId, a.agencyId)))
    .for('share');
  if (!conn) throw new InboxError(404, 'connection_not_found');
  const existing = await settingRow(tx, companyId, true);
  // a disabled row keeps its model; an empty model is stored only while off, as the last one
  const nextModel = model || existing?.model || '-';
  if (
    existing &&
    existing.enabled === input.enabled &&
    existing.connectionId === conn.id &&
    existing.model === nextModel
  ) {
    return viewOf(tx, companyId);
  }
  if (existing) {
    await tx
      .update(aiTranscription)
      .set({
        enabled: input.enabled,
        connectionId: conn.id,
        model: nextModel,
        updatedAt: new Date(),
      })
      .where(eq(aiTranscription.id, existing.id));
  } else {
    await tx.insert(aiTranscription).values({
      agencyId: a.agencyId,
      companyId,
      enabled: input.enabled,
      connectionId: conn.id,
      model: nextModel,
    });
  }
  await auditSetting(tx, a, companyId, { enabled: input.enabled, connection: conn.name });
  return viewOf(tx, companyId);
}

async function auditSetting(
  tx: Tx,
  a: AiActor,
  companyId: string,
  detail: { enabled: boolean; connection: string | null; cleared?: true; wasEnabled?: true },
): Promise<void> {
  await audit(tx, a, {
    agencyId: a.agencyId,
    companyId,
    action: 'transcription.update',
    targetType: 'company',
    targetId: companyId,
    detail,
  });
}

/** Whether a company transcribes (criterion 19, the bot's wait); false without a row. */
export async function transcriptionEnabled(tx: Tx, companyId: string): Promise<boolean> {
  const row = await settingRow(tx, companyId);
  return !!row?.enabled;
}

// ------------------------------------------------------------------ queueing (criteria 3, 6, 8, 21, 23)

export interface TranscribeJobRef {
  messageId: string;
  agencyId: string;
  companyId: string;
  attempt: string;
}

export interface QueueOptions {
  /** "Transcrever" or "Tentar de novo": refusals are errors, and a failed or stale one restarts. */
  manual?: boolean;
  now?: Date;
}

/**
 * Marks an audio message `pending` with a new attempt and returns the job to queue after the
 * commit, or null when nothing is to be done (automatic requests). A manual request that cannot
 * be served throws `InboxError` with the route's code. Runs in the caller's tenant transaction.
 */
export async function queueTranscription(
  tx: Tx,
  messageId: string,
  opts: QueueOptions = {},
): Promise<TranscribeJobRef | null> {
  const now = opts.now ?? new Date();
  const refuse = (status: ConstructorParameters<typeof InboxError>[0], code: string) => {
    if (opts.manual) throw new InboxError(status, code);
    return null;
  };
  const [m] = await tx
    .select({
      id: messages.id,
      agencyId: messages.agencyId,
      companyId: messages.companyId,
      conversationId: messages.conversationId,
      kind: messages.kind,
      direction: messages.direction,
      payload: messages.payload,
      deletedAt: messages.deletedAt,
    })
    .from(messages)
    .where(eq(messages.id, messageId))
    .for('update');
  if (!m || m.deletedAt) return refuse(404, 'not_found');
  if (m.kind !== 'audio' || m.direction === 'internal') return refuse(422, 'not_audio');
  const payload = m.payload as { history?: boolean; transcript?: unknown };
  // synced history is never transcribed on its own (PO proxy Q3, Must never)
  if (payload.history && !opts.manual) return null;
  const media = mediaOf(m.payload);
  if (media.status !== 'stored' || !media.key) return refuse(422, 'media_not_stored');
  const setting = await settingRow(tx, m.companyId);
  if (!setting?.enabled) return refuse(409, 'transcription_off');
  if (await aiIsOffFor(tx, m)) return refuse(409, 'ai_off');
  const current = storedTranscript(m.payload);
  if (current) {
    if (!opts.manual) return null; // a repeated `stored` report never starts a second attempt
    if (current.status === 'done') throw new InboxError(409, 'transcript_done');
    if (current.status === 'pending' && !isStale(current, now)) {
      throw new InboxError(409, 'transcript_busy');
    }
  }
  if (opts.manual) {
    const [conn] = await tx
      .select({ limit: aiConnections.monthlyAudioMinutesPerCompany })
      .from(aiConnections)
      .where(eq(aiConnections.id, setting.connectionId));
    const limit = conn?.limit ?? 0;
    if (
      limit <= 0 ||
      (await audioSecondsThisMonth(tx, m.companyId, setting.connectionId, now)) >= limit * 60
    ) {
      throw new InboxError(429, 'audio_budget_exhausted');
    }
  }
  const attempt = randomUUID();
  const next: StoredTranscript = tooLong(m.payload)
    ? { status: 'failed', reason: 'audio_too_long', at: now.toISOString() }
    : { status: 'pending', attempt, at: now.toISOString() };
  if (next.status === 'failed' && opts.manual) throw new InboxError(422, 'audio_too_long');
  await tx
    .update(messages)
    .set({
      payload: sql`jsonb_set(${messages.payload}, '{transcript}', ${JSON.stringify(next)}::jsonb)`,
    })
    .where(eq(messages.id, m.id));
  if (next.status === 'failed') return null;
  return { messageId: m.id, agencyId: m.agencyId, companyId: m.companyId, attempt };
}

/** The worker's entry after a file became stored (criterion 3): its own tenant transaction. */
export async function autoTranscription(
  appDb: Db,
  ref: { agencyId: string; companyId: string; messageId: string },
): Promise<TranscribeJobRef | null> {
  return withTenant(appDb, { agencyId: ref.agencyId, companyIds: [ref.companyId] }, (tx) =>
    queueTranscription(tx, ref.messageId),
  );
}

// ------------------------------------------------------------------ the job (criteria 4, 7, 9, 11-14)

export interface TranscribeCall {
  kind: 'call';
  conn: { preset: string; baseUrl: string; apiKey: string | null };
  connectionId: string;
  model: string;
  key: string;
  fileName: string;
  mimetype: string;
  seconds: number;
  conversationId: string;
}

export type PreparedTranscription =
  { kind: 'skip' } | { kind: 'failed'; reason: string; changed: Changed } | TranscribeCall;

/** Reads what a job needs and re-checks it (criteria 6, 9, 11, 13); fails visibly what it refuses. */
export async function prepareTranscription(
  appDb: Db,
  cipher: AuthCipher,
  job: TranscribeJobRef,
): Promise<PreparedTranscription> {
  return withTenant(
    appDb,
    { agencyId: job.agencyId, companyIds: [job.companyId] },
    async (tx): Promise<PreparedTranscription> => {
      const [m] = await tx
        .select({
          id: messages.id,
          conversationId: messages.conversationId,
          companyId: messages.companyId,
          payload: messages.payload,
          deletedAt: messages.deletedAt,
        })
        .from(messages)
        .where(and(eq(messages.id, job.messageId), eq(messages.companyId, job.companyId)))
        .for('update');
      if (!m) return { kind: 'skip' };
      const t = storedTranscript(m.payload);
      if (t?.status !== 'pending' || t.attempt !== job.attempt) return { kind: 'skip' };
      const changed: Changed = {
        agencyId: job.agencyId,
        companyId: job.companyId,
        conversationId: m.conversationId,
      };
      const fail = async (reason: string): Promise<PreparedTranscription> => {
        await writeTranscript(tx, m.id, job.attempt, { status: 'failed', reason });
        return { kind: 'failed', reason, changed };
      };
      // a message deleted for everyone is never sent (criterion 6): no write, no call
      if (m.deletedAt) return { kind: 'skip' };
      const setting = await settingRow(tx, job.companyId);
      if (!setting?.enabled) return fail('transcription_off');
      if (await aiIsOffFor(tx, m)) return fail('ai_off');
      const media = mediaOf(m.payload);
      if (media.status !== 'stored' || !media.key) return fail('media_not_stored');
      const fileName = audioFileName(media.mimetype);
      if (!fileName) return fail('unsupported_format');
      if (tooLong(m.payload)) return fail('audio_too_long');
      // the connection comes only from the company's own setting (Must never, criterion 9)
      const [conn] = await tx
        .select()
        .from(aiConnections)
        .where(eq(aiConnections.id, setting.connectionId));
      if (!conn) return fail('ai_unreachable');
      const limit = conn.monthlyAudioMinutesPerCompany;
      const seconds = audioSeconds(m.payload);
      // one company's budget check at a time, counting the calls in flight (review finding 3)
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`transcribe:${job.companyId}`}))`,
      );
      const used =
        (await audioSecondsThisMonth(tx, job.companyId, conn.id)) +
        (await audioSecondsInFlight(tx, job.companyId, m.id));
      if (limit <= 0 || used >= limit * 60) return fail('audio_budget_exhausted');
      let apiKey: string | null = null;
      if (conn.apiKey) {
        try {
          apiKey = cipher
            .decrypt(conn.apiKey, `ai_connections:${conn.id}:api_key`)
            .toString('utf8');
        } catch (err) {
          if (!(err instanceof AuthKeyUnreadableError)) throw err;
          return fail('ai_key_unreadable');
        }
      }
      // reserved until the result is written (writeTranscript replaces the whole transcript)
      await tx
        .update(messages)
        .set({
          payload: sql`jsonb_set(${messages.payload}, '{transcript,calling}', ${JSON.stringify({ at: new Date().toISOString(), seconds })}::jsonb)`,
        })
        .where(eq(messages.id, m.id));
      return {
        kind: 'call',
        conn: { preset: conn.preset, baseUrl: conn.baseUrl, apiKey },
        connectionId: conn.id,
        model: setting.model,
        key: media.key,
        fileName,
        mimetype: (media.mimetype ?? '').split(';')[0]?.trim() ?? '',
        seconds,
        conversationId: m.conversationId,
      };
    },
  );
}

/** How long a reservation of a call in flight counts against the budget (the call times out at 60 s). */
const IN_FLIGHT_MS = 3 * 60_000;

/** Seconds of the company's other audios whose provider call is in flight (review finding 3). */
async function audioSecondsInFlight(tx: Tx, companyId: string, exceptId: string): Promise<number> {
  const since = new Date(Date.now() - IN_FLIGHT_MS).toISOString();
  const rows = await tx.execute<{ s: number }>(sql`
    select coalesce(sum((m.payload->'transcript'->'calling'->>'seconds')::int), 0)::int as s
    from messages m
    where m.company_id = ${companyId} and m.id <> ${exceptId}
      and m.payload->'transcript'->>'status' = 'pending'
      and (m.payload->'transcript'->'calling'->>'at')::timestamptz > ${since}::timestamptz`);
  return Number(rows[0]?.s ?? 0);
}

async function writeTranscript(
  tx: Tx,
  messageId: string,
  attempt: string,
  t: Omit<StoredTranscript, 'attempt' | 'at'>,
): Promise<boolean> {
  const next: StoredTranscript = { ...t, attempt, at: new Date().toISOString() };
  const rows = await tx
    .update(messages)
    .set({
      payload: sql`jsonb_set(${messages.payload}, '{transcript}', ${JSON.stringify(next)}::jsonb)`,
    })
    .where(
      and(
        eq(messages.id, messageId),
        sql`${messages.payload}->'transcript'->>'status' = 'pending'`,
        sql`${messages.payload}->'transcript'->>'attempt' = ${attempt}`,
      ),
    )
    .returning({ id: messages.id });
  return rows.length > 0;
}

export type TranscriptionResult =
  | { text: string }
  | {
      error: string /** a timeout may have been billed: count the seconds (criterion 14) */;
      billed?: boolean;
      /** the provider was never called (file missing): no usage row (review finding 4) */
      noCall?: boolean;
    };

export interface TranscriptionMeta {
  connectionId: string;
  model: string;
  seconds: number;
  durationMs: number;
}

/**
 * Writes the job's result once (criterion 11): only while the stored transcript is `pending`
 * with this attempt; the usage row goes in the same transaction. Returns what changed, or null.
 */
export async function applyTranscription(
  appDb: Db,
  job: TranscribeJobRef,
  result: TranscriptionResult,
  meta: TranscriptionMeta,
): Promise<Changed | null> {
  return withTenant(appDb, { agencyId: job.agencyId, companyIds: [job.companyId] }, async (tx) => {
    const [m] = await tx
      .select({ conversationId: messages.conversationId, deletedAt: messages.deletedAt })
      .from(messages)
      .where(and(eq(messages.id, job.messageId), eq(messages.companyId, job.companyId)))
      .for('update');
    if (!m) return null;
    let outcome: string;
    let seconds = 0;
    let wrote: boolean;
    if ('text' in result) {
      const text = result.text.trim().slice(0, TRANSCRIPT_TEXT_MAX);
      outcome = text ? 'ok' : 'empty_transcript';
      seconds = meta.seconds;
      // deleted meanwhile: the attempt ends without keeping the text (criterion 6)
      wrote = await writeTranscript(
        tx,
        job.messageId,
        job.attempt,
        m.deletedAt
          ? { status: 'failed', reason: 'deleted' }
          : text
            ? { status: 'done', text, model: meta.model }
            : { status: 'failed', reason: 'empty_transcript' },
      );
    } else {
      outcome = result.error;
      if (result.billed) seconds = meta.seconds;
      wrote = await writeTranscript(tx, job.messageId, job.attempt, {
        status: 'failed',
        reason: result.error,
      });
    }
    if (!wrote) return null;
    if ('error' in result && result.noCall) {
      return { agencyId: job.agencyId, companyId: job.companyId, conversationId: m.conversationId };
    }
    await tx.insert(aiUsage).values({
      agencyId: job.agencyId,
      companyId: job.companyId,
      agentId: null,
      connectionId: meta.connectionId,
      source: 'transcribe',
      model: meta.model,
      promptTokens: 0,
      completionTokens: 0,
      durationMs: Math.max(0, Math.round(meta.durationMs)),
      outcome,
      audioSeconds: seconds,
    });
    return { agencyId: job.agencyId, companyId: job.companyId, conversationId: m.conversationId };
  });
}

// ------------------------------------------------------------------ the bot's wait (criterion 19)

/**
 * Whether an AI turn should wait for a customer audio of this turn: transcription on, an `in`
 * audio newer than the last `out` message and younger than 30 s whose file is still downloading
 * or whose transcript is missing or pending.
 */
export async function audioNotReady(
  tx: Tx,
  companyId: string,
  conversationId: string,
  now = new Date(),
): Promise<boolean> {
  if (!(await transcriptionEnabled(tx, companyId))) return false;
  const since = new Date(now.getTime() - BOT_AUDIO_WAIT_MS);
  const rows = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from messages m
    where m.conversation_id = ${conversationId}
      and m.direction = 'in' and m.kind = 'audio' and m.deleted_at is null
      and m.created_at > ${since.toISOString()}::timestamptz
      and coalesce((m.payload->>'history')::boolean, false) = false
      and m.created_at > coalesce((
        select max(o.created_at) from messages o
        where o.conversation_id = ${conversationId} and o.direction = 'out'
          and ${notAutomatic(sql`o.payload`)}
      ), '-infinity'::timestamptz)
      and (
        m.payload->'media'->>'status' = 'pending'
        or (m.payload->'media'->>'status' = 'stored'
            and coalesce(m.payload->'transcript'->>'status', 'pending') = 'pending')
      )`);
  return Number(rows[0]?.n ?? 0) > 0;
}

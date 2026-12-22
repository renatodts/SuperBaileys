import { and, eq, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import type { Changed, InboxTenant } from './inbox.js';
import { messages } from './schema.js';
import { withTenant } from './tenant.js';

// Rules of inbox media (04-inbox-media, AD-019, AD-020). The file's state lives in
// `messages.payload.media.status`; a media message without one (stored before this feature, or
// sent by WhatsApp without keys) reads as `unavailable`.

/** `on_demand`: a group file fetched only when an attendant asks (24-wa-groups criterion 29). */
export type StoredMediaStatus = 'pending' | 'stored' | 'failed' | 'too_large' | 'on_demand';
export type MediaStatusView = StoredMediaStatus | 'unavailable';

const FETCHED = new Set(['image', 'audio', 'video', 'document', 'sticker']);

/** Received media metadata as the gateway sends it (`wa.message.inbound` `media`). */
export interface InboundMedia {
  mimetype?: string;
  fileName?: string;
  fileLength?: number;
  seconds?: number;
  ptt?: boolean;
  directPath?: string;
  mediaKey?: string;
}

/**
 * The status a received media message starts in (criteria 1, 4): `pending` when it can be
 * fetched, `too_large` above the cap, null (unavailable) without keys or for other kinds.
 */
export function initialMediaStatus(
  kind: string,
  media: InboundMedia | undefined,
  maxBytes: number,
): 'pending' | 'too_large' | null {
  if (!FETCHED.has(kind) || !media?.mediaKey || !media.directPath) return null;
  if (media.fileLength !== undefined && media.fileLength > maxBytes) return 'too_large';
  return 'pending';
}

export const mediaMaxBytes = (mb: number) => mb * 1024 * 1024;

/**
 * Whether a person may ask WhatsApp for the file (59-inbox-media-v2 criterion 1): its keys are
 * stored and it is waiting, failed, or was received before 04-inbox-media (no status). The one rule
 * of the button and of `requestMediaFetch`.
 */
export function canFetchMedia(
  kind: string,
  media: Record<string, unknown> | undefined,
  m: { deleted: boolean; waMessageId: string | null },
): boolean {
  if (!media || m.deleted || !m.waMessageId || !FETCHED.has(kind)) return false;
  if (!media.mediaKey || !media.directPath) return false;
  if (media.status === undefined || media.status === 'on_demand') return true;
  return media.status === 'failed' && media.reason !== 'too_large';
}

/** What the timeline may show of `payload.media` (criterion 5): never keys or paths. */
export interface MediaView {
  status: MediaStatusView;
  mimetype?: string;
  fileName?: string;
  seconds?: number;
  size?: number;
  url?: string;
  /** The file can be asked for (`canFetchMedia`). */
  canFetch: boolean;
}

export function mediaView(
  messageId: string,
  kind: string,
  media: Record<string, unknown> | undefined,
  deleted: boolean,
  waMessageId: string | null = null,
): MediaView | null {
  if (!media) return null;
  const stored = (media.status as StoredMediaStatus | undefined) ?? 'unavailable';
  // a cap hit while downloading is still "too large" for the agent (PO Q2, review finding 1)
  const status = stored === 'failed' && media.reason === 'too_large' ? 'too_large' : stored;
  const size =
    typeof media.size === 'number'
      ? media.size
      : typeof media.fileLength === 'number'
        ? media.fileLength
        : undefined;
  const view: MediaView = {
    status,
    canFetch: canFetchMedia(kind, media, { deleted, waMessageId }),
  };
  if (typeof media.mimetype === 'string') view.mimetype = media.mimetype;
  if (typeof media.fileName === 'string') view.fileName = media.fileName;
  if (typeof media.seconds === 'number') view.seconds = media.seconds;
  if (size !== undefined) view.size = size;
  if (status === 'stored' && !deleted && FETCHED.has(kind)) {
    view.url = `/api/messages/${messageId}/media`;
  }
  return view;
}

export interface MediaRef extends InboxTenant {
  numberId: string;
  waMessageId: string;
}

const byWa = (r: MediaRef) =>
  and(eq(messages.waNumberId, r.numberId), eq(messages.waMessageId, r.waMessageId));

/** The stored media status and whether the message was deleted; null when no row exists. */
export async function mediaStateOf(
  appDb: Db,
  r: MediaRef,
): Promise<{ status: MediaStatusView; deleted: boolean; requestedAt: string | null } | null> {
  return withTenant(appDb, { agencyId: r.agencyId, companyIds: [r.companyId] }, async (tx) => {
    const [row] = await tx
      .select({ payload: messages.payload, deletedAt: messages.deletedAt })
      .from(messages)
      .where(byWa(r));
    if (!row) return null;
    const media = (row.payload as { media?: { status?: StoredMediaStatus; requestedAt?: string } })
      .media;
    return {
      status: media?.status ?? 'unavailable',
      deleted: !!row.deletedAt,
      requestedAt: media?.requestedAt ?? null,
    };
  });
}

export interface MediaResult extends MediaRef {
  status: 'stored' | 'failed';
  key?: string | undefined;
  size?: number | undefined;
  reason?: string | undefined;
  /**
   * When the request this failure belongs to was made (ISO). A file asked for again after it is
   * left alone (59-inbox-media-v2 criterion 5).
   */
  requestedBy?: string | undefined;
}

/**
 * Applies a gateway's `media` result (criteria 3, 6). `stored` is written once and wins over a
 * `failed` (a late success); `failed` only replaces `pending`. Returns what changed, `missing`
 * when the message is not stored yet, or null when nothing changed.
 */
export async function applyMediaResult(
  appDb: Db,
  r: MediaResult,
): Promise<(Changed & { messageId: string; stored: boolean }) | 'missing' | null> {
  return withTenant(appDb, { agencyId: r.agencyId, companyIds: [r.companyId] }, async (tx) => {
    const status = sql`${messages.payload}->'media'->>'status'`;
    const rows =
      r.status === 'stored'
        ? await tx
            .update(messages)
            .set({
              payload: sql`jsonb_set(${messages.payload}, '{media}', (coalesce(${messages.payload}->'media', '{}'::jsonb) - 'reason') || ${JSON.stringify(
                { status: 'stored', key: r.key, size: r.size },
              )}::jsonb)`,
            })
            .where(and(byWa(r), sql`${status} is distinct from 'stored'`))
            .returning({ conversationId: messages.conversationId, messageId: messages.id })
        : await tx
            .update(messages)
            .set({
              payload: sql`jsonb_set(${messages.payload}, '{media}', coalesce(${messages.payload}->'media', '{}'::jsonb) || ${JSON.stringify(
                { status: 'failed', reason: r.reason ?? 'download_error' },
              )}::jsonb)`,
            })
            .where(
              and(
                byWa(r),
                sql`${status} = 'pending'`,
                r.requestedBy
                  ? sql`coalesce((${messages.payload}->'media'->>'requestedAt')::timestamptz <= ${r.requestedBy}::timestamptz, true)`
                  : undefined,
              ),
            )
            .returning({ conversationId: messages.conversationId, messageId: messages.id });
    const row = rows[0];
    if (row)
      return {
        agencyId: r.agencyId,
        companyId: r.companyId,
        conversationId: row.conversationId,
        messageId: row.messageId,
        // the file just became stored: 27-audio-transcription criterion 3 may queue its transcript
        stored: r.status === 'stored',
      };
    const [exists] = await tx.select({ id: messages.id }).from(messages).where(byWa(r));
    return exists ? null : 'missing';
  });
}

/** A file an agent may download (criteria 9-11): stored, not deleted, visible to the caller. */
export interface DownloadableMedia {
  key: string;
  kind: string;
  mimetype: string;
  fileName: string | null;
  size: number | null;
}

/** Reads a message's stored file through the caller's tenant transaction; null when not servable. */
export function downloadableOf(row: {
  kind: string;
  payload: unknown;
  deletedAt: Date | null;
}): DownloadableMedia | null {
  if (row.deletedAt || !FETCHED.has(row.kind)) return null;
  const media = (row.payload as { media?: Record<string, unknown> }).media;
  if (media?.status !== 'stored' || typeof media.key !== 'string') return null;
  return {
    key: media.key,
    kind: row.kind,
    mimetype: typeof media.mimetype === 'string' ? media.mimetype : 'application/octet-stream',
    fileName: typeof media.fileName === 'string' ? media.fileName : null,
    size: typeof media.size === 'number' ? media.size : null,
  };
}

/** Types shown inline; everything else is a download (criterion 11, AD-020). */
const INLINE = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/3gpp',
  'video/webm',
]);

/** The headers a media response is served with (criterion 11). */
export function mediaResponseType(
  mimetype: string,
  fileName: string | null,
): { contentType: string; disposition: string } {
  const base = mimetype.split(';')[0]?.trim().toLowerCase() ?? '';
  const inline = INLINE.has(base) || /^audio\/[a-z0-9.+-]+$/.test(base);
  if (inline) return { contentType: mimetype, disposition: 'inline' };
  const name = (fileName ?? 'arquivo').replace(/[\r\n"]/g, '_').slice(0, 200) || 'arquivo';
  return {
    contentType: 'application/octet-stream',
    disposition: `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
  };
}

/** Whether a message kind has a file the gateway fetches (criterion 1). */
export const isFetchedKindName = (kind: string) => FETCHED.has(kind);

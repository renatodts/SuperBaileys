import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  type GetObjectCommandOutput,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import {
  checkMediaPost,
  downloadableOf,
  InboxError,
  listMessages,
  mediaResponseType,
  type OutgoingMedia,
  postMessage,
  queueTranscription,
  requestMediaFetch,
  schema,
  type Tx,
} from '@superbaileys/db';
import {
  enqueueMediaFetch,
  enqueueSend,
  MAX_MENTIONS,
  type RealtimeEvent,
  sentMediaKey,
  UPLOAD_MAX_BYTES,
  videoThumbKey,
} from '@superbaileys/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import {
  ConversionError,
  type Converted,
  ConverterBusyError,
  type MediaConverter,
} from './ffmpeg.js';
import type { Auth } from './session.js';
import { enqueueTranscript } from './transcription-routes.js';

/** Where files live and how audio is converted (04-inbox-media, AD-020, AD-021). */
export interface MediaDeps {
  s3: S3Client;
  bucket: string;
  converter: MediaConverter;
}

export interface MediaRouteContext {
  redis: Redis;
  queuePrefix?: string | undefined;
  media: MediaDeps;
  authed: <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, auth: Auth) => Promise<T>,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;
  scoped: <T>(auth: Auth, fn: (tx: Tx) => Promise<T>) => Promise<T>;
  idParam: (req: FastifyRequest) => string;
  publish: (e: RealtimeEvent) => Promise<unknown>;
}

const uuid = z.string().uuid();
const uploadQuery = z.object({
  kind: z.enum(['image', 'document', 'audio', 'voice', 'video', 'sticker']),
  clientMessageId: uuid,
  fileName: z.string().trim().min(1).max(200).optional(),
  caption: z.string().max(1024).optional(),
  quotedMessageId: uuid.optional(),
  /** Group only: comma-separated participant JIDs the caption mentions (24-wa-groups criterion 30). */
  mentions: z
    .string()
    .max(80 * MAX_MENTIONS)
    .optional()
    .transform((v) => (v ? v.split(',').filter(Boolean) : undefined)),
  mentionAll: z
    .enum(['1', 'true'])
    .optional()
    .transform((v) => (v ? true : undefined)),
});

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
/** Kinds that carry a caption; a text beside any other goes as its own message. */
const CAPTIONED = new Set(['image', 'document', 'video']);
/** Largest stored audio converted to mp4 on request (criterion 26). */
const MP4_MAX_BYTES = UPLOAD_MAX_BYTES;

const baseType = (t: string | undefined) => (t ?? '').split(';')[0]?.trim().toLowerCase() ?? '';

/** Which types each kind accepts (criterion 15); a document accepts any. */
export function acceptsType(kind: string, contentType: string | undefined): boolean {
  const t = baseType(contentType);
  if (kind === 'image') return IMAGE_TYPES.has(t);
  // any picture becomes a sticker, any video an mp4 (59-inbox-media-v2 criteria 7, 8)
  if (kind === 'sticker') return IMAGE_TYPES.has(t);
  if (kind === 'video') return /^video\/[a-z0-9.+-]+$/.test(t);
  if (kind === 'audio' || kind === 'voice') return /^audio\/[a-z0-9.+-]+$/.test(t);
  return true;
}

/** A single `bytes=a-b`, `bytes=a-` or `bytes=-n`; anything else is ignored (whole file). */
const RANGE = /^bytes=(\d*)-(\d*)$/;

function conversionError(err: unknown, code = 'unsupported_audio'): never {
  if (err instanceof ConverterBusyError) throw new InboxError(503, 'busy');
  if (err instanceof ConversionError) throw new InboxError(422, code);
  throw err;
}

export function registerMediaRoutes(app: FastifyInstance, ctx: MediaRouteContext): void {
  const { media, authed, scoped, idParam } = ctx;

  // ------------------------------------- group files on demand (24-wa-groups criteria 29, 38)

  app.post(
    '/messages/:id/media/fetch',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const f = await scoped(auth, (tx) => requestMediaFetch(tx, id));
      // After the commit; a lost enqueue leaves it pending until the expiry (15 min) fails it.
      const { conversationId, ...job } = f;
      await enqueueMediaFetch(
        ctx.redis,
        { type: 'wa.media.fetch', ...job, at: new Date().toISOString() },
        { attempt: randomUUID(), ...(ctx.queuePrefix ? { prefix: ctx.queuePrefix } : {}) },
      );
      await ctx.publish({
        agencyId: f.agencyId,
        companyId: f.companyId,
        conversationId,
        kind: 'message',
      });
      return reply.code(200).send({ status: 'pending' });
    }),
  );

  // --------------------------------------------------------- download (criteria 9-13, 25)

  app.get(
    '/messages/:id/media',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const row = await scoped(auth, async (tx) => {
        const [m] = await tx
          .select({
            kind: schema.messages.kind,
            payload: schema.messages.payload,
            deletedAt: schema.messages.deletedAt,
          })
          .from(schema.messages)
          .where(eq(schema.messages.id, id));
        return m;
      });
      const file = row ? downloadableOf(row) : null;
      if (!file) throw new InboxError(404, 'not_found');

      reply.header('cache-control', 'no-store');
      reply.header('x-content-type-options', 'nosniff');
      reply.header('content-security-policy', "sandbox; default-src 'none'");

      const as = (req.query as { as?: string }).as;
      if (as === 'mp4') {
        if (!/^audio\//.test(baseType(file.mimetype)) || (file.size ?? 0) > MP4_MAX_BYTES) {
          throw new InboxError(422, 'unsupported_audio');
        }
        const original = await getObject(media, file.key);
        if (!original) throw new InboxError(404, 'not_found');
        if (original.length > MP4_MAX_BYTES) throw new InboxError(422, 'unsupported_audio');
        const out = await media.converter.toMp4(original).catch((e) => conversionError(e));
        reply.header('content-type', 'audio/mp4');
        reply.header('content-disposition', 'inline');
        reply.header('content-length', String(out.data.length));
        return reply.code(200).send(out.data);
      }

      const { contentType, disposition } = mediaResponseType(file.mimetype, file.fileName);
      const range = typeof req.headers.range === 'string' ? req.headers.range : undefined;
      const valid = range && RANGE.test(range) && range !== 'bytes=-' ? range : undefined;
      let res: GetObjectCommandOutput;
      try {
        res = await media.s3.send(
          new GetObjectCommand({
            Bucket: media.bucket,
            Key: file.key,
            ...(valid ? { Range: valid } : {}),
          }),
        );
      } catch (err) {
        const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
        if (e.$metadata?.httpStatusCode === 416 || e.name === 'InvalidRange') {
          throw new InboxError(416, 'invalid_range');
        }
        if (e.name === 'NoSuchKey' || e.$metadata?.httpStatusCode === 404) {
          throw new InboxError(404, 'not_found');
        }
        throw err;
      }
      reply.header('content-type', contentType);
      reply.header('content-disposition', disposition);
      reply.header('accept-ranges', 'bytes');
      if (res.ContentLength !== undefined)
        reply.header('content-length', String(res.ContentLength));
      if (valid && res.ContentRange) {
        reply.header('content-range', res.ContentRange);
        reply.code(206);
      } else {
        reply.code(200);
      }
      return reply.send(res.Body as Readable);
    }),
  );

  // --------------------------------------------------------- upload (criteria 15-19)

  app.register(async (scope) => {
    // The body is the file itself, whatever its type (never parsed as JSON or a form).
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      '*',
      { parseAs: 'buffer', bodyLimit: UPLOAD_MAX_BYTES },
      (_req, body, done) => done(null, body),
    );

    scope.post(
      '/conversations/:id/media',
      { bodyLimit: UPLOAD_MAX_BYTES },
      authed(async (req, reply, auth) => {
        const q = uploadQuery.safeParse(req.query);
        if (!q.success) throw new InboxError(400, 'invalid_request');
        const { kind, clientMessageId } = q.data;
        if (q.data.caption && !CAPTIONED.has(kind)) {
          throw new InboxError(400, 'invalid_request');
        }
        const id = idParam(req);
        const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const contentType = req.headers['content-type'];

        const check = await scoped(auth, (tx) =>
          checkMediaPost(tx, id, auth.actor, clientMessageId),
        );
        let outgoing: OutgoingMedia | undefined;
        if (!check.existingId) {
          if (body.length === 0 || !acceptsType(kind, contentType)) {
            throw new InboxError(415, 'unsupported_type');
          }
          const conversation = await scoped(auth, async (tx) => {
            const [c] = await tx
              .select()
              .from(schema.conversations)
              .where(eq(schema.conversations.id, id));
            return c;
          });
          if (!conversation) throw new InboxError(404, 'not_found');
          let data = body;
          let mimetype = baseType(contentType) || 'application/octet-stream';
          let seconds: number | undefined;
          let thumb: Buffer | undefined;
          if (kind === 'voice') {
            const out: Converted = await media.converter
              .toVoiceNote(body)
              .catch((e) => conversionError(e));
            data = out.data;
            mimetype = 'audio/ogg; codecs=opus';
            // WhatsApp shows a voice note of 0 s as broken; a tap shorter than half a second is 1 s
            seconds = out.seconds !== undefined ? Math.max(1, Math.round(out.seconds)) : undefined;
          }
          if (kind === 'video') {
            const out = await media.converter
              .toVideo(body)
              .catch((e) => conversionError(e, 'unsupported_video'));
            if (out.data.length > UPLOAD_MAX_BYTES) throw new InboxError(422, 'unsupported_video');
            data = out.data;
            thumb = out.thumb;
            mimetype = 'video/mp4';
          }
          if (kind === 'sticker') {
            const out = await media.converter
              .toSticker(body)
              .catch((e) => conversionError(e, 'unsupported_sticker'));
            data = out.data;
            mimetype = 'image/webp';
          }
          const key = sentMediaKey(
            {
              agencyId: conversation.agencyId,
              companyId: conversation.companyId,
              numberId: conversation.waNumberId,
            },
            clientMessageId,
          );
          await media.s3.send(
            new PutObjectCommand({
              Bucket: media.bucket,
              Key: key,
              Body: data,
              ContentType: mimetype,
            }),
          );
          if (thumb) {
            await media.s3.send(
              new PutObjectCommand({
                Bucket: media.bucket,
                Key: videoThumbKey(key),
                Body: thumb,
                ContentType: 'image/jpeg',
              }),
            );
          }
          outgoing = {
            kind: kind === 'voice' ? 'audio' : kind,
            key,
            mimetype,
            size: data.length,
            ...(q.data.fileName ? { fileName: q.data.fileName } : {}),
            ...(kind === 'voice' ? { ptt: true } : {}),
            ...(seconds !== undefined ? { seconds } : {}),
          };
        }
        const sending = scoped(auth, async (tx) => {
          if (outgoing) {
            return postMessage(tx, id, auth.actor, {
              text: q.data.caption ?? '',
              clientMessageId,
              quotedMessageId: q.data.quotedMessageId,
              media: outgoing,
              mentions: q.data.mentions,
              mentionAll: q.data.mentionAll,
            });
          }
          // a repeat: the stored row decides, re-queued only while pending (criterion 18)
          const [m] = await tx
            .select({ kind: schema.messages.kind, payload: schema.messages.payload })
            .from(schema.messages)
            .where(eq(schema.messages.id, check.existingId as string));
          const stored = (m?.payload as { media?: OutgoingMedia } | undefined)?.media;
          if (!m || !stored) throw new InboxError(409, 'duplicate_client_message_id');
          return postMessage(tx, id, auth.actor, {
            text: '',
            clientMessageId,
            media: { ...stored, kind: m.kind as OutgoingMedia['kind'] },
          });
        });
        const result = await sending.catch(async (err: unknown) => {
          // the conversation went away while the file was stored, and no row knows the file
          if (outgoing && err instanceof InboxError && err.status === 404) {
            for (const Key of [outgoing.key, videoThumbKey(outgoing.key)]) {
              await media.s3
                .send(new DeleteObjectCommand({ Bucket: media.bucket, Key }))
                .catch(() => undefined);
            }
          }
          throw err;
        });
        if (result.send) {
          await enqueueSend(
            ctx.redis,
            {
              numberId: result.send.numberId,
              agencyId: result.send.agencyId,
              companyId: result.send.companyId,
              to: result.send.to,
              clientMessageId: result.send.clientMessageId,
              ...(result.send.text ? { text: result.send.text } : {}),
              ...(result.send.media ? { media: result.send.media } : {}),
              ...(result.send.quoted ? { quoted: result.send.quoted } : {}),
              ...(result.send.mentions ? { mentions: result.send.mentions } : {}),
            },
            ctx.queuePrefix ? { prefix: ctx.queuePrefix } : {},
          );
        }
        // a sent audio is transcribed like a received one (27-audio-transcription criterion 21)
        if (result.messageId && (outgoing?.kind ?? '') === 'audio') {
          const job = await scoped(auth, (tx) => queueTranscription(tx, result.messageId));
          await enqueueTranscript(ctx.redis, job, ctx.queuePrefix);
        }
        await ctx.publish({ ...result.changed, kind: 'message' });
        const page = await scoped(auth, (tx) => listMessages(tx, id));
        const message = page.items.find((m) => m.id === result.messageId) ?? {
          id: result.messageId,
        };
        return reply.code(202).send(message);
      }),
    );
  });
}

async function getObject(media: MediaDeps, key: string): Promise<Buffer | null> {
  try {
    const res = await media.s3.send(new GetObjectCommand({ Bucket: media.bucket, Key: key }));
    if (!res.Body) return null;
    return Buffer.from(await res.Body.transformToByteArray());
  } catch (err) {
    if ((err as { name?: string }).name === 'NoSuchKey') return null;
    throw err;
  }
}

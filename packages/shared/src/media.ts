import { createHash } from 'node:crypto';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListBucketsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { type ConnectionOptions, Queue } from 'bullmq';
import { z } from 'zod';
import { forOldReaders, ofWorkspace } from './legacy-names.js';

/**
 * Media of the inbox (04-inbox-media, AD-019, AD-020). The worker queues a fetch when it stores a
 * received media message; the gateway holding the number downloads it, stores it in S3 and
 * reports `wa.message.update` `change: 'media'`. A delayed expiry fails what is still pending.
 */
export const MEDIA_QUEUES = {
  expiry: 'wa-media-expiry',
} as const;

/** One fetch queue per number, consumed only by the gateway holding the number's lock. */
export const waMediaQueueName = (numberId: string) => `wa-media-${numberId}`;

/** Kinds whose file is fetched (PO proxy Q1). */
export const FETCHED_KINDS = ['image', 'audio', 'video', 'document', 'sticker'] as const;
export type FetchedKind = (typeof FETCHED_KINDS)[number];
export const isFetchedKind = (kind: string): kind is FetchedKind =>
  (FETCHED_KINDS as readonly string[]).includes(kind);

export const MEDIA_STATUSES = ['pending', 'stored', 'failed', 'too_large'] as const;
export type MediaStatus = (typeof MEDIA_STATUSES)[number];

export const MEDIA_EXPIRY_MS = 24 * 3600 * 1000;
export const DEFAULT_MEDIA_MAX_MB = 64;
/** Largest upload an agent may send (PO proxy Q3). */
export const UPLOAD_MAX_BYTES = 16 * 1024 * 1024;

/** Fetch jobs: retried 5 times from 30 s, failed kept a week (door 2). */
export const WA_MEDIA_JOB_OPTIONS = {
  removeOnComplete: true,
  removeOnFail: { age: 7 * 86_400 },
  attempts: 5,
  backoff: { type: 'exponential', delay: 30_000 },
} as const;

/**
 * A fetch a person asked for (59-inbox-media-v2 criteria 5, 6): it fails sooner, so the button to
 * try again comes back while they are still there.
 */
export const ASKED_MEDIA_JOB_OPTIONS = {
  ...WA_MEDIA_JOB_OPTIONS,
  attempts: 3,
  backoff: { type: 'exponential', delay: 10_000 },
} as const;
export const ASKED_MEDIA_EXPIRY_MS = 15 * 60_000;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Job ids derived from `(numberId, waMessageId)`: a repeat never doubles a live job. */
export const mediaJobId = (numberId: string, waMessageId: string, attempt?: string) =>
  `media-${sha256(`${numberId}:${waMessageId}`)}${attempt ? `-${attempt}` : ''}`;
export const mediaExpiryJobId = (numberId: string, waMessageId: string) =>
  `mexp-${sha256(`${numberId}:${waMessageId}`)}`;

interface KeyTenant {
  workspaceId: string;
  numberId: string;
}

/** S3 key of a received file (AD-020, door 1). */
export const receivedMediaKey = (t: KeyTenant, waMessageId: string) =>
  `media/${t.workspaceId}/${t.numberId}/in/${sha256(waMessageId)}`;

/** S3 key of a file an agent sent (AD-020, door 1). */
export const sentMediaKey = (t: KeyTenant, clientMessageId: string) =>
  `media/${t.workspaceId}/${t.numberId}/out/${clientMessageId}`;

/** S3 key of a contact's WhatsApp photo; the next one overwrites it (61-crm-tools door 1). */
export const contactPhotoKey = (t: { workspaceId: string }, contactId: string) =>
  `contacts/${t.workspaceId}/${contactId}`;

/** S3 key of the small JPEG a sent video travels with (AD-077, 59-inbox-media-v2 door 2). */
export const videoThumbKey = (sentKey: string) => `${sentKey}.thumb`;

const uuid = z.string().uuid();
const tenant = {
  numberId: uuid,
  workspaceId: uuid,
  at: z.string().datetime(),
};

export const waMediaFetchSchema = ofWorkspace(
  z.object({
    type: z.literal('wa.media.fetch'),
    ...tenant,
    waMessageId: z.string().min(1),
    chatJid: z.string().min(1),
    fromMe: z.boolean(),
    /** In a group: the author, needed to ask WhatsApp to re-upload (24-wa-groups criterion 29). */
    participant: z.string().min(1).optional(),
    kind: z.enum(FETCHED_KINDS),
    mimetype: z.string().optional(),
    fileName: z.string().optional(),
    fileLength: z.number().nonnegative().optional(),
    directPath: z.string().min(1),
    mediaKey: z.string().min(1),
  }),
);
export type WaMediaFetch = z.infer<typeof waMediaFetchSchema>;

export const waMediaExpirySchema = ofWorkspace(
  z.object({
    type: z.literal('wa.media.expire'),
    ...tenant,
    waMessageId: z.string().min(1),
    /** The person's request it belongs to (`enqueueMediaFetch` `attempt`): names its fetch job. */
    attempt: z.string().min(1).optional(),
  }),
);
export type WaMediaExpiry = z.infer<typeof waMediaExpirySchema>;

/**
 * Queues the fetch of a received file and its expiry (24 h, or 15 min when a person asked). Safe to call again: both job ids
 * come from `(numberId, waMessageId)`, so a live job is not doubled and a lost one is re-added.
 */
export async function enqueueMediaFetch(
  connection: ConnectionOptions,
  job: WaMediaFetch,
  options: {
    prefix?: string;
    now?: Date;
    /** A new attempt asked by an attendant ("Download", "Try again"): its own job ids (24-wa-groups 29, 38). */
    attempt?: string;
  } = {},
): Promise<void> {
  const fetch = waMediaFetchSchema.parse(job);
  const suffix = options.attempt ? `-${options.attempt}` : '';
  const queue = new Queue(waMediaQueueName(fetch.numberId), {
    connection,
    prefix: options.prefix,
  });
  const expiry = new Queue(MEDIA_QUEUES.expiry, { connection, prefix: options.prefix });
  try {
    await queue.add(fetch.type, await forOldReaders(fetch), {
      ...(options.attempt ? ASKED_MEDIA_JOB_OPTIONS : WA_MEDIA_JOB_OPTIONS),
      jobId: mediaJobId(fetch.numberId, fetch.waMessageId, options.attempt),
    });
    const expire: WaMediaExpiry = {
      type: 'wa.media.expire',
      numberId: fetch.numberId,
      workspaceId: fetch.workspaceId,
      at: (options.now ?? new Date()).toISOString(),
      waMessageId: fetch.waMessageId,
      ...(options.attempt ? { attempt: options.attempt } : {}),
    };
    await expiry.add(expire.type, await forOldReaders(expire), {
      removeOnComplete: true,
      removeOnFail: { age: 86_400 },
      attempts: 3,
      backoff: { type: 'exponential', delay: 5_000 },
      jobId: `${mediaExpiryJobId(fetch.numberId, fetch.waMessageId)}${suffix}`,
      delay: options.attempt ? ASKED_MEDIA_EXPIRY_MS : MEDIA_EXPIRY_MS,
    });
  } finally {
    await Promise.all([queue.close(), expiry.close()]);
  }
}

// ------------------------------------------------------------------------------ S3 (AD-004)

export interface S3Settings {
  endpoint: string;
  region: string;
  accessKey: string;
  secretKey: string;
}

/** An S3 client for any S3-compatible store (AD-004): path-style, static credentials. */
export function createS3(settings: S3Settings): S3Client {
  return new S3Client({
    endpoint: settings.endpoint,
    region: settings.region,
    forcePathStyle: true,
    credentials: { accessKeyId: settings.accessKey, secretAccessKey: settings.secretKey },
  });
}

/** Creates the bucket when it does not exist yet. */
export async function ensureBucket(s3: S3Client, bucket: string): Promise<void> {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch {
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  }
}

export async function pingS3(s3: S3Client): Promise<void> {
  await s3.send(new ListBucketsCommand({}));
}

/** The store the media code talks to; tests may pass a fake. */
export interface MediaStore {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  /** `signal` gives up on a slow read. */
  get(key: string, signal?: AbortSignal): Promise<Buffer | null>;
  /** Gone or never there, both are fine. */
  delete(key: string): Promise<void>;
}

export function s3MediaStore(s3: S3Client, bucket: string): MediaStore {
  return {
    async put(key, body, contentType) {
      await s3.send(
        new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }),
      );
    },
    async get(key, signal) {
      try {
        const res = await s3.send(
          new GetObjectCommand({ Bucket: bucket, Key: key }),
          signal ? { abortSignal: signal } : {},
        );
        if (!res.Body) return null;
        return Buffer.from(await res.Body.transformToByteArray());
      } catch (err) {
        const name = (err as { name?: string }).name;
        if (name === 'NoSuchKey' || name === 'NotFound') return null;
        throw err;
      }
    },
    async delete(key) {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
  };
}

/** Deletes every object whose key begins with `prefix`; returns how many. For the operator's commands only. */
export async function deleteFilesUnder(
  s3: S3Client,
  bucket: string,
  prefix: string,
): Promise<number> {
  // a bare folder would be everybody's
  if (!/^[a-z]+\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/$/.test(prefix)) throw new Error('invalid prefix');
  let deleted = 0;
  for (;;) {
    // from the start each time: what was listed is gone
    const page = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix }));
    const keys = (page.Contents ?? []).flatMap((o) => (o.Key ? [o.Key] : []));
    if (keys.length === 0) return deleted;
    for (let i = 0; i < keys.length; i += 20) {
      await Promise.all(
        keys
          .slice(i, i + 20)
          .map((Key) => s3.send(new DeleteObjectCommand({ Bucket: bucket, Key }))),
      );
    }
    deleted += keys.length;
  }
}

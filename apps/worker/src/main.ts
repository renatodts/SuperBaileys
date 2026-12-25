import {
  createLogger,
  loadConfig,
  runMain,
  startHealthServer,
  workerSchema,
} from '@superbaileys/config';
import {
  assertRestrictedRole,
  createDb,
  createPersonKeys,
  createSecretCipher,
  HTTP_CIPHER_INFO,
  MCP_CIPHER_INFO,
  organizationReader,
  SETTINGS_CIPHER_INFO,
  STORE_CIPHER_INFO,
  waitForDatabase,
} from '@superbaileys/db';
import {
  announceFlowReads,
  createS3,
  type MediaStore,
  s3MediaStore,
  setOldOrganizations,
} from '@superbaileys/shared';
import { parseSimHosts } from '@superbaileys/store';
import { Redis } from 'ioredis';
import { createBotAiClient, startBotAiWorker, webOptions, webTools } from './bot-ai.js';
import { startBotHooksWorker } from './bot-hooks.js';
import { startBotHttpWorker } from './bot-http.js';
import { mcpTurnOptions } from './bot-mcp.js';
import { createAudioToMp3 } from './ffmpeg.js';
import { createPhotoReader } from './images.js';
import { startInboxDistributeWorker } from './inbox-distribute.js';
import { createKbIndexClient, startKbIndexWorker } from './kb-index.js';
import { startPrivacyWorker } from './privacy.js';
import { startStoreCheckWorker } from './store-check.js';
import { startStoreSendWorker } from './store-send.js';
import { startSystemWorker } from './system.js';
import { startTagSimilarWorker } from './tag-similar.js';
import { createTranscribeClient, startTranscribeWorker, TranscribeRetry } from './transcribe.js';
import { redisRealtime, startWaWorkers } from './wa.js';

const logger = createLogger('worker');

/** The database's error code, never its message: that one carries the query's values. */
const errorCode = (err: unknown): string | undefined => {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | undefined;
  const code = e?.code ?? e?.cause?.code;
  return typeof code === 'string' ? code : undefined;
};

runMain(logger, async () => {
  const config = loadConfig(workerSchema);
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

  const db = createDb(config.DATABASE_URL);
  // The api creates the runtime role on its first boot: wait for it instead of exiting.
  await waitForDatabase(db.sql, {
    onRetry: (err, delayMs) => logger.warn({ err, delayMs }, 'database not ready, retrying'),
  });
  await assertRestrictedRole(db.sql);
  setOldOrganizations(organizationReader(db.db));

  const worker = startSystemWorker(redis);
  worker.on('completed', (job) => logger.info({ jobId: job.id, name: job.name }, 'job done'));
  worker.on('failed', (job, err) => logger.warn({ jobId: job?.id, err }, 'job failed'));
  // WhatsApp events: log ids and types only, never message content (criterion 8).
  const personKeys = createPersonKeys(config.APP_SECRET);
  const waWorkers = startWaWorkers(redis, db.db, {
    mediaMaxMb: config.WA_MEDIA_MAX_MB,
    personKeys,
  });
  for (const w of waWorkers) {
    w.on('failed', (job, err) => logger.warn({ queue: w.name, jobId: job?.id, err }, 'job failed'));
    w.on('completed', (job) => {
      const d = job.data as {
        numberId?: string;
        waMessageId?: string;
        kind?: string;
        change?: string;
        status?: string;
      };
      if (d.status === 'heartbeat') return;
      logger.info(
        {
          queue: w.name,
          numberId: d.numberId,
          waMessageId: d.waMessageId,
          kind: d.kind,
          change: d.change,
          status: d.status,
        },
        'processed',
      );
    });
  }

  // Files of the messages: photos for the AI (76-ai-vision) and audios to transcribe (27).
  const { S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY } = config;
  const stored =
    S3_ENDPOINT && S3_BUCKET && S3_ACCESS_KEY && S3_SECRET_KEY
      ? s3MediaStore(
          createS3({
            endpoint: S3_ENDPOINT,
            region: config.S3_REGION ?? 'us-east-1',
            accessKey: S3_ACCESS_KEY,
            secretKey: S3_SECRET_KEY,
          }),
          S3_BUCKET,
        )
      : null;
  const store: MediaStore = stored ?? {
    put: async () => undefined,
    get: async () => null,
    delete: async () => undefined,
  };
  if (!stored) {
    logger.warn(
      'S3 is not configured: transcriptions fail as media_not_stored, the AI sees no photo',
    );
  }

  // "AI chat" turns (16-ai-step): ids, outcome codes and token counts only (criterion 22).
  const aiWorker = startBotAiWorker(db.db, {
    redis,
    connection: redis,
    realtime: redisRealtime(redis),
    cipher: createSecretCipher(config.APP_SECRET, 'ai_connections/v1'),
    client: createBotAiClient(config.AI_PRIVATE_HOSTS, config.AI_TIMEOUT_MS),
    readPhoto: createPhotoReader(store),
    // 18-ai-tools: the CRM tools run on the db; pages and search reach out through the guard
    tools: webTools({
      redis,
      settingsCipher: createSecretCipher(config.APP_SECRET, SETTINGS_CIPHER_INFO),
      web: webOptions(config.AI_PRIVATE_HOSTS),
    }),
    // without object storage there is nowhere to put a photo, and the tool says so (AD-150)
    ...(stored
      ? {
          productPhotos: {
            store: stored,
            onFail: (workspaceId: string, code: string) =>
              logger.warn({ workspaceId, code }, 'photo of a product not sent'),
          },
        }
      : {}),
    // 119-store-product-search: store ids and codes only
    store: {
      cipher: createSecretCipher(config.APP_SECRET, STORE_CIPHER_INFO),
      client: { mode: config.STORE_MODE, simHosts: parseSimHosts(config.STORE_SIM_HOSTS) },
      onFail: (storeId, code) => logger.warn({ storeId, code }, 'store not read for an AI turn'),
    },
    // 35-mcp-servers criterion 22: server id, tool and code only
    mcp: {
      ...mcpTurnOptions({
        redis,
        cipher: createSecretCipher(config.APP_SECRET, MCP_CIPHER_INFO),
        privateHostsEnv: config.AI_PRIVATE_HOSTS,
      }),
      log: (f) => logger.warn(f, 'mcp call failed'),
    },
  });
  aiWorker.on('failed', (job, err) =>
    logger.warn({ queue: aiWorker.name, jobId: job?.id, err: err?.name }, 'job failed'),
  );
  aiWorker.on('completed', (job, r) => {
    const d = job.data as { runId?: string; turn?: number };
    logger.info({ queue: aiWorker.name, runId: d.runId, turn: d.turn, ...r }, 'processed');
  });

  // "HTTP request" turns (51-http-integrations criterion 34): ids, codes and status numbers only.
  const httpWorker = startBotHttpWorker(db.db, {
    redis,
    connection: redis,
    realtime: redisRealtime(redis),
    cipher: createSecretCipher(config.APP_SECRET, HTTP_CIPHER_INFO),
    privateHostsEnv: config.AI_PRIVATE_HOSTS,
  });
  httpWorker.on('failed', (job, err) =>
    logger.warn(
      { queue: httpWorker.name, jobId: job?.id, err: err?.name, code: errorCode(err) },
      'job failed',
    ),
  );
  httpWorker.on('completed', (job, r) => {
    const d = job.data as { runId?: string; turn?: number };
    logger.info({ queue: httpWorker.name, runId: d.runId, turn: d.turn, ...r }, 'processed');
  });

  // Webhook calls (51-http-integrations criterion 34): ids, outcomes and reasons only.
  const hooksWorker = startBotHooksWorker(db.db, {
    redis,
    connection: redis,
    realtime: redisRealtime(redis),
  });
  hooksWorker.on('failed', (job, err) =>
    logger.warn(
      { queue: hooksWorker.name, jobId: job?.id, err: err?.name, code: errorCode(err) },
      'job failed',
    ),
  );
  hooksWorker.on('completed', (job, r) => {
    const d = job.data as { callId?: string };
    logger.info({ queue: hooksWorker.name, callId: d.callId, ...r }, 'processed');
  });

  // Round-robin of the departments (58-inbox-queues): counts and workspace ids only.
  const distributeWorker = await startInboxDistributeWorker(db.db, {
    redis,
    realtime: redisRealtime(redis),
    onError: (workspaceId, err) =>
      logger.warn({ workspaceId, code: errorCode(err) }, 'distributing conversations failed'),
  });
  distributeWorker.on('failed', (job, err) =>
    logger.warn(
      { queue: distributeWorker.name, jobId: job?.id, err: err?.name, code: errorCode(err) },
      'job failed',
    ),
  );
  distributeWorker.on('completed', (_job, r) => {
    if (r.assigned || r.returned || r.bots)
      logger.info({ queue: distributeWorker.name, ...r }, 'processed');
  });

  // Won deals to the workspaces' stores (70-store-sale-link): store ids, codes and counts only.
  const storeWorker = await startStoreSendWorker(db.db, {
    redis,
    realtime: redisRealtime(redis),
    cipher: createSecretCipher(config.APP_SECRET, STORE_CIPHER_INFO),
    store: { mode: config.STORE_MODE, simHosts: parseSimHosts(config.STORE_SIM_HOSTS) },
    onHold: (storeId, code) => logger.warn({ storeId, reason: code }, 'store has to wait'),
    onError: (storeId, err) =>
      logger.warn({ storeId, code: errorCode(err) }, 'sending to a store failed'),
  });
  storeWorker.on('failed', (job, err) =>
    logger.warn(
      { queue: storeWorker.name, jobId: job?.id, err: err?.name, code: errorCode(err) },
      'job failed',
    ),
  );
  storeWorker.on('completed', (_job, r) => {
    if (r.sent || r.refused || r.failed) {
      logger.info({ queue: storeWorker.name, ...r }, 'processed');
    }
  });

  // The daily check of the stores' orders (73-store-check): store ids, codes and counts only.
  const checkWorker = await startStoreCheckWorker(db.db, {
    redis,
    personKeys,
    realtime: redisRealtime(redis),
    cipher: createSecretCipher(config.APP_SECRET, STORE_CIPHER_INFO),
    store: { mode: config.STORE_MODE, simHosts: parseSimHosts(config.STORE_SIM_HOSTS) },
    onFailed: (storeId, code) => logger.warn({ storeId, reason: code }, 'check of a store failed'),
    onError: (storeId, err) =>
      logger.warn({ storeId, code: errorCode(err) }, 'check of a store stopped'),
  });
  checkWorker.on('failed', (job, err) =>
    logger.warn(
      { queue: checkWorker.name, jobId: job?.id, err: err?.name, code: errorCode(err) },
      'job failed',
    ),
  );
  checkWorker.on('completed', (_job, r) => {
    if (r.ended || r.failed || r.corrected) {
      logger.info({ queue: checkWorker.name, ...r }, 'processed');
    }
  });

  // What workspaces no longer keep, and the files of who was erased (93-privacy): counts and workspace ids only.
  const privacyWorker = await startPrivacyWorker(db.db, {
    redis,
    store: stored,
    onError: (workspaceId, err) =>
      logger.warn(
        { workspaceId, err: err instanceof Error ? err.name : 'unknown', code: errorCode(err) },
        'deleting old data or files failed',
      ),
    onRetention: (workspaceId, done) => logger.info({ workspaceId, ...done }, 'old data deleted'),
    onRemoval: (of, done) => logger.info({ ...of, ...done }, 'number removal'),
  });
  privacyWorker.on('failed', (job, err) =>
    logger.warn(
      { queue: privacyWorker.name, jobId: job?.id, err: err?.name, code: errorCode(err) },
      'job failed',
    ),
  );
  privacyWorker.on('completed', (_job, r) => {
    if (r.deleted || r.failed) logger.info({ queue: privacyWorker.name, ...r }, 'processed');
  });

  // Tags that look alike (64-tag-suggestions): counts and workspace ids only.
  const similarWorker = await startTagSimilarWorker(db.db, {
    redis,
    realtime: redisRealtime(redis),
    onError: (workspaceId, err) =>
      logger.warn({ workspaceId, code: errorCode(err) }, 'comparing tags failed'),
  });
  similarWorker.on('failed', (job, err) =>
    logger.warn(
      { queue: similarWorker.name, jobId: job?.id, err: err?.name, code: errorCode(err) },
      'job failed',
    ),
  );
  similarWorker.on('completed', (_job, r) =>
    logger.info({ queue: similarWorker.name, ...r }, 'processed'),
  );

  // The knowledge bases, prepared for their search (132-knowledge-by-meaning): ids, codes and counts only.
  const kbIndexWorker = await startKbIndexWorker(db.db, {
    redis,
    cipher: createSecretCipher(config.APP_SECRET, 'ai_connections/v1'),
    client: createKbIndexClient(config.AI_PRIVATE_HOSTS),
    onStop: (workspaceId, code) =>
      logger.warn({ workspaceId, code }, 'preparing the knowledge base stopped'),
  });
  kbIndexWorker.on('failed', (job, err) =>
    logger.warn(
      { queue: kbIndexWorker.name, jobId: job?.id, err: err?.name, code: errorCode(err) },
      'job failed',
    ),
  );
  kbIndexWorker.on('completed', (_job, r) => {
    if (r.workspaces) logger.info({ queue: kbIndexWorker.name, ...r }, 'processed');
  });

  // Audio transcription (27-audio-transcription): ids, codes, seconds and durations only (criterion 22).
  const transcribeWorker = startTranscribeWorker(db.db, {
    redis,
    realtime: redisRealtime(redis),
    cipher: createSecretCipher(config.APP_SECRET, 'ai_connections/v1'),
    client: createTranscribeClient(config.AI_PRIVATE_HOSTS, config.AI_TIMEOUT_MS),
    toMp3: createAudioToMp3({ timeoutMs: 30_000 }),
    store,
  });
  transcribeWorker.on('failed', (job, err) => {
    const retry =
      err instanceof TranscribeRetry
        ? { code: err.code, httpStatus: err.httpStatus, providerMessage: err.providerMessage }
        : {};
    logger.warn(
      { queue: transcribeWorker.name, jobId: job?.id, err: err?.name, ...retry },
      'job failed',
    );
  });
  transcribeWorker.on('completed', (job, r) => {
    const d = job.data as { messageId?: string; workspaceId?: string };
    logger.info(
      { queue: transcribeWorker.name, messageId: d.messageId, workspaceId: d.workspaceId, ...r },
      'processed',
    );
  });

  const health = await startHealthServer(config.PORT, {
    redis: () => redis.ping(),
    postgres: () => db.sql`select 1`,
  });
  // the api saves flows with these keys only while this worker says it reads them (87-bot-deal-fields)
  const stopSaying = await announceFlowReads(redis);
  logger.info({ port: config.PORT }, 'worker running');

  const shutdown = async () => {
    health.close();
    await stopSaying();
    await worker.close();
    await Promise.all(
      [
        ...waWorkers,
        aiWorker,
        httpWorker,
        hooksWorker,
        distributeWorker,
        similarWorker,
        kbIndexWorker,
        privacyWorker,
        storeWorker,
        checkWorker,
        transcribeWorker,
      ].map((w) => w.close()),
    );
    await db.close();
    redis.disconnect();
    process.exit(0);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
});

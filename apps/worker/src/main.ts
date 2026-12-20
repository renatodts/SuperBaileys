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
  createSecretCipher,
  SETTINGS_CIPHER_INFO,
  waitForDatabase,
} from '@superbaileys/db';
import { Redis } from 'ioredis';
import { createBotAiClient, startBotAiWorker, webOptions, webTools } from './bot-ai.js';
import { startSystemWorker } from './system.js';
import { redisRealtime, startWaWorkers } from './wa.js';

const logger = createLogger('worker');

runMain(logger, async () => {
  const config = loadConfig(workerSchema);
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

  const db = createDb(config.DATABASE_URL);
  // The api creates the runtime role on its first boot: wait for it instead of exiting.
  await waitForDatabase(db.sql, {
    onRetry: (err, delayMs) => logger.warn({ err, delayMs }, 'database not ready, retrying'),
  });
  await assertRestrictedRole(db.sql);

  const worker = startSystemWorker(redis);
  worker.on('completed', (job) => logger.info({ jobId: job.id, name: job.name }, 'job done'));
  worker.on('failed', (job, err) => logger.warn({ jobId: job?.id, err }, 'job failed'));
  // WhatsApp events: log ids and types only, never message content (criterion 8).
  const waWorkers = startWaWorkers(redis, db.db, { mediaMaxMb: config.WA_MEDIA_MAX_MB });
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

  // "Chat com IA" turns (16-ai-step): ids, outcome codes and token counts only (criterion 22).
  const aiWorker = startBotAiWorker(db.db, {
    redis,
    connection: redis,
    realtime: redisRealtime(redis),
    cipher: createSecretCipher(config.APP_SECRET, 'ai_connections/v1'),
    client: createBotAiClient(config.AI_PRIVATE_HOSTS, config.AI_TIMEOUT_MS),
    // 18-ai-tools: the CRM tools run on the db; pages and search reach out through the guard
    tools: webTools({
      redis,
      settingsCipher: createSecretCipher(config.APP_SECRET, SETTINGS_CIPHER_INFO),
      web: webOptions(config.AI_PRIVATE_HOSTS),
    }),
  });
  aiWorker.on('failed', (job, err) =>
    logger.warn({ queue: aiWorker.name, jobId: job?.id, err: err?.name }, 'job failed'),
  );
  aiWorker.on('completed', (job, r) => {
    const d = job.data as { runId?: string; turn?: number };
    logger.info({ queue: aiWorker.name, runId: d.runId, turn: d.turn, ...r }, 'processed');
  });

  const health = await startHealthServer(config.PORT, {
    redis: () => redis.ping(),
    postgres: () => db.sql`select 1`,
  });
  logger.info({ port: config.PORT }, 'worker running');

  const shutdown = async () => {
    health.close();
    await worker.close();
    await Promise.all([...waWorkers, aiWorker].map((w) => w.close()));
    await db.close();
    redis.disconnect();
    process.exit(0);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
});

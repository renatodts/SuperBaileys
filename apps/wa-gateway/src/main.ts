import { hostname } from 'node:os';
import {
  createLogger,
  gatewaySchema,
  loadConfig,
  runMain,
  startHealthServer,
} from '@superbaileys/config';
import {
  assertRestrictedRole,
  createAuthCipher,
  createDb,
  organizationReader,
  waitForDatabase,
} from '@superbaileys/db';
import {
  createS3,
  ensureBucket,
  SUBSCRIBER_REDIS,
  s3MediaStore,
  setOldOrganizations,
  WA_KEYS,
} from '@superbaileys/shared';
import { Redis } from 'ioredis';
import { redisReady } from './lock.js';
import { GatewayManager } from './manager.js';
import { baileysDownloader, Limiter } from './media.js';
import { Publisher } from './publisher.js';
import { baileysSocketFactory } from './socket.js';

const logger = createLogger('wa-gateway');

runMain(logger, async () => {
  const config = loadConfig(gatewaySchema);
  const gatewayId = config.GATEWAY_ID ?? hostname();
  const db = createDb(config.DATABASE_URL);
  // The api creates the runtime role on its first boot: wait for it instead of exiting.
  await waitForDatabase(db.sql, {
    onRetry: (err, delayMs) => logger.warn({ err, delayMs }, 'database not ready, retrying'),
  });
  await assertRestrictedRole(db.sql);
  setOldOrganizations(organizationReader(db.db));

  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  // The lock connection fails fast instead of queueing, so a stalled Redis ends sessions (AD-009).
  const lockRedis = new Redis(config.REDIS_URL, {
    commandTimeout: 2000,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
  });
  lockRedis.on('error', (err) => logger.warn({ err }, 'lock redis error'));
  await redisReady(lockRedis);
  const subscriber = new Redis(config.REDIS_URL, SUBSCRIBER_REDIS);
  const publisher = new Publisher(redis);
  const s3 = createS3({
    endpoint: config.S3_ENDPOINT,
    region: config.S3_REGION,
    accessKey: config.S3_ACCESS_KEY,
    secretKey: config.S3_SECRET_KEY,
  });
  await ensureBucket(s3, config.S3_BUCKET);

  const manager = new GatewayManager(
    {
      db: db.db,
      cipher: createAuthCipher(config.APP_SECRET),
      redis,
      lockRedis,
      queueConnection: redis,
      publisher,
      socketFactory: baileysSocketFactory,
      gatewayId,
      logger,
      sendPerMinute: config.WA_SEND_PER_MINUTE,
      history: {
        perChat: config.WA_HISTORY_PER_CHAT,
        intervalMs: config.WA_HISTORY_INTERVAL_S * 1000,
        perHour: config.WA_HISTORY_PER_HOUR,
        timeoutMs: config.WA_HISTORY_TIMEOUT_S * 1000,
      },
      media: {
        store: s3MediaStore(s3, config.S3_BUCKET),
        download: baileysDownloader,
        maxBytes: config.WA_MEDIA_MAX_MB * 1024 * 1024,
        limiter: new Limiter(config.WA_MEDIA_CONCURRENCY),
      },
    },
    { reconcileMs: config.WA_RECONCILE_MS, subscriber },
  );

  const health = await startHealthServer(
    config.PORT,
    { redis: () => redis.ping(), postgres: () => db.sql`select 1` },
    () => ({ sessions: manager.counts() }),
  );
  await manager.start();
  logger.info({ port: config.PORT, gatewayId }, 'wa-gateway running');

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    try {
      await manager.shutdown();
      // The locks are free now: nudge the other gateways (during a deploy, the new container that
      // is already running) to take the numbers at once instead of at their next reconcile.
      // Bounded: with Redis down the publish would wait in the offline queue until the force exit.
      await Promise.race([
        redis.publish(WA_KEYS.control, '{}').catch(() => undefined),
        new Promise((r) => setTimeout(r, 1000).unref()),
      ]);
      await publisher.close();
    } finally {
      health.close();
      subscriber.disconnect();
      lockRedis.disconnect();
      redis.disconnect();
      await db.close();
      process.exit(0);
    }
  };
  process.once('SIGTERM', () => void shutdown());
  process.once('SIGINT', () => void shutdown());
});

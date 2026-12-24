import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createAiClient, parsePrivateHosts } from '@superbaileys/ai';
import { apiSchema, createLogger, loadConfig, runMain } from '@superbaileys/config';
import {
  assertRestrictedRole,
  bootstrapSuperAdmin,
  createDb,
  createPersonKeys,
  createSecretCipher,
  defaultMigrationsDir,
  ensureAppRole,
  ensureSearchIndex,
  HTTP_CIPHER_INFO,
  MCP_CIPHER_INFO,
  organizationReader,
  runMigrations,
  SETTINGS_CIPHER_INFO,
  STORE_CIPHER_INFO,
  WEBHOOK_CIPHER_INFO,
} from '@superbaileys/db';
import {
  createS3,
  ensureBucket,
  pingS3,
  QUEUES,
  SUBSCRIBER_REDIS,
  type SystemPing,
  setOldOrganizations,
} from '@superbaileys/shared';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { buildApp } from './app.js';
import { separateLogos } from './branding-routes.js';
import { createFfmpeg } from './ffmpeg.js';
import { RealtimeHub } from './realtime.js';
import { keepSearchIndex } from './search-index.js';
import { prepareSetup } from './setup.js';

const logger = createLogger('api');

/** Bundled builds ship migrations beside main.js; dev and tests use the db package's folder. */
function migrationsDir(configured: string | undefined): string {
  if (configured) return configured;
  const bundled = fileURLToPath(new URL('./migrations', import.meta.url));
  return existsSync(bundled) ? bundled : defaultMigrationsDir;
}

runMain(logger, async () => {
  const config = loadConfig(apiSchema);

  await runMigrations(config.DATABASE_OWNER_URL, migrationsDir(config.MIGRATIONS_DIR));
  logger.info('migrations applied');
  await ensureAppRole(config.DATABASE_OWNER_URL, config.APP_DB_PASSWORD);

  // Boot work plus the instance-level account routes (05-accounts, AD-003).
  const owner = createDb(config.DATABASE_OWNER_URL, { max: 4 });
  const result = await bootstrapSuperAdmin(owner.db, {
    email: config.SUPERADMIN_EMAIL,
    password: config.SUPERADMIN_PASSWORD,
  });
  if (result === 'created') logger.info('super-admin created');
  // 'skipped': no super-admin yet; the first-install line below says how to create one
  // (29-accounts-security criterion 18).

  const runtime = createDb(config.DATABASE_URL);
  await assertRestrictedRole(runtime.sql);
  setOldOrganizations(organizationReader(runtime.db));

  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  // First install (05-accounts criterion 1): the code is printed once, here, and nowhere else.
  const setupCode = await prepareSetup(runtime.db, redis);
  if (setupCode) {
    logger.warn(`first-install: open /setup and enter the setup code ${setupCode}`);
  }
  const s3 = createS3({
    endpoint: config.S3_ENDPOINT,
    region: config.S3_REGION,
    accessKey: config.S3_ACCESS_KEY,
    secretKey: config.S3_SECRET_KEY,
  });
  await ensureBucket(s3, config.S3_BUCKET);
  await separateLogos(owner.db, { s3, bucket: config.S3_BUCKET }, logger);

  const systemQueue = new Queue<SystemPing>(QUEUES.system, { connection: redis });
  const ping: SystemPing = {
    type: 'system.ping',
    id: crypto.randomUUID(),
    sentAt: new Date().toISOString(),
    from: 'api',
  };
  await systemQueue.add('system.ping', ping, { removeOnComplete: 100, removeOnFail: 100 });

  const subscriber = new Redis(config.REDIS_URL, SUBSCRIBER_REDIS);
  const hub = new RealtimeHub(subscriber);
  await hub.start();

  const app = buildApp({
    inbox: {
      db: runtime.db,
      ownerDb: owner.db,
      redis,
      hub,
      domains: { targetHost: config.CUSTOM_DOMAIN_TARGET },
      personKeys: createPersonKeys(config.APP_SECRET),
      store: {
        cipher: createSecretCipher(config.APP_SECRET, STORE_CIPHER_INFO),
        mode: config.STORE_MODE,
        simHosts: parsePrivateHosts(config.STORE_SIM_HOSTS),
      },
      ai: {
        cfg: {
          cipher: createSecretCipher(config.APP_SECRET, 'ai_connections/v1'),
          privateHosts: parsePrivateHosts(config.AI_PRIVATE_HOSTS),
        },
        client: createAiClient({
          privateHosts: parsePrivateHosts(config.AI_PRIVATE_HOSTS),
          timeoutMs: config.AI_TIMEOUT_MS,
        }),
        timeoutMs: config.AI_TIMEOUT_MS,
        settingsCipher: createSecretCipher(config.APP_SECRET, SETTINGS_CIPHER_INFO),
        mcpCipher: createSecretCipher(config.APP_SECRET, MCP_CIPHER_INFO),
        httpCipher: createSecretCipher(config.APP_SECRET, HTTP_CIPHER_INFO),
        webhookCipher: createSecretCipher(config.APP_SECRET, WEBHOOK_CIPHER_INFO),
      },
      media: {
        s3,
        bucket: config.S3_BUCKET,
        converter: createFfmpeg({
          timeoutMs: config.FFMPEG_TIMEOUT_MS,
          concurrency: config.FFMPEG_CONCURRENCY,
        }),
      },
    },
    checks: {
      postgres: () => runtime.sql`select 1`,
      redis: () => redis.ping(),
      s3: () => pingS3(s3),
    },
  });
  await app.listen({ port: config.PORT, host: '0.0.0.0' });
  logger.info({ port: config.PORT }, 'api listening');
  // not awaited: the panel works while it is built (123-inbox-search criterion 23)
  const stop = new AbortController();
  void keepSearchIndex(() => ensureSearchIndex(config.DATABASE_OWNER_URL), logger, stop.signal);

  // On SIGTERM (a deploy replacing this container, or a stop): end the live SSE streams first, so
  // browsers reconnect to the new instance and app.close() is not held open by them, then let
  // in-flight requests finish. A hung close still exits before the container's stop grace period.
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    stop.abort();
    const force = setTimeout(() => process.exit(1), 20_000);
    force.unref();
    hub.closeAll();
    await app.close();
    await systemQueue.close();
    subscriber.disconnect();
    redis.disconnect();
    await runtime.close();
    await owner.close();
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown());
  process.once('SIGINT', () => void shutdown());
});

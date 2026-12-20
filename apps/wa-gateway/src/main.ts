import {
  createLogger,
  gatewaySchema,
  loadConfig,
  runMain,
  startHealthServer,
} from '@superbaileys/config';
import { Redis } from 'ioredis';

const logger = createLogger('wa-gateway');

// Baileys sessions land in the Baileys gateway milestone. For now the process validates its
// config, holds its Redis connection and reports health.
runMain(logger, async () => {
  const config = loadConfig(gatewaySchema);
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  const health = await startHealthServer(config.PORT, { redis: () => redis.ping() });
  logger.info({ port: config.PORT }, 'wa-gateway running');

  const shutdown = () => {
    health.close();
    redis.disconnect();
    process.exit(0);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
});

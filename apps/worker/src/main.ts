import {
  createLogger,
  loadConfig,
  runMain,
  startHealthServer,
  workerSchema,
} from '@superbaileys/config';
import { Redis } from 'ioredis';
import { startSystemWorker } from './system.js';

const logger = createLogger('worker');

runMain(logger, async () => {
  const config = loadConfig(workerSchema);
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

  const worker = startSystemWorker(redis);
  worker.on('completed', (job) => logger.info({ jobId: job.id, name: job.name }, 'job done'));
  worker.on('failed', (job, err) => logger.warn({ jobId: job?.id, err }, 'job failed'));

  const health = await startHealthServer(config.PORT, { redis: () => redis.ping() });
  logger.info({ port: config.PORT }, 'worker running');

  const shutdown = async () => {
    health.close();
    await worker.close();
    redis.disconnect();
    process.exit(0);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
});

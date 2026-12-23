// Only the queues of the stores, for the browser tests (70-store-sale-link): `e2e/run.mjs` starts it
// instead of the whole worker, whose other queues would change what the other specs look at.
import { createDb, createSecretCipher, STORE_CIPHER_INFO } from '@superbaileys/db';
import { announceFlowReads } from '@superbaileys/shared';
import { parseSimHosts } from '@superbaileys/store';
import { Redis } from 'ioredis';
import { startStoreCheckWorker } from '../src/store-check.js';
import { startStoreSendWorker } from '../src/store-send.js';
import { redisRealtime } from '../src/wa.js';

const need = (name: string) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is missing`);
  return v;
};
const redis = new Redis(need('REDIS_URL'), { maxRetriesPerRequest: null });
const db = createDb(need('DATABASE_URL'));
const options = {
  redis,
  realtime: redisRealtime(redis),
  cipher: createSecretCipher(need('APP_SECRET'), STORE_CIPHER_INFO),
  store: { mode: 'test' as const, simHosts: parseSimHosts(need('STORE_SIM_HOSTS')) },
  onError: (storeId: string, err: unknown) => console.error(storeId, err),
};
const workers = [
  await startStoreSendWorker(db.db, options),
  await startStoreCheckWorker(db.db, options),
];
// the api stores a deal step with an owner, a date or fields only while a worker reads them
const stopSaying = await announceFlowReads(redis);
process.once('SIGTERM', async () => {
  await stopSaying();
  await Promise.all(workers.map((w) => w.close()));
  await db.sql.end();
  redis.disconnect();
  process.exit(0);
});

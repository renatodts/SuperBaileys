// Only the queue of won deals, for the browser tests (70-store-sale-link): `e2e/run.mjs` starts it
// instead of the whole worker, whose other queues would change what the other specs look at.
import { createDb, createSecretCipher, STORE_CIPHER_INFO } from '@superbaileys/db';
import { parseSimHosts } from '@superbaileys/store';
import { Redis } from 'ioredis';
import { startStoreSendWorker } from '../src/store-send.js';
import { redisRealtime } from '../src/wa.js';

const need = (name: string) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is missing`);
  return v;
};
const redis = new Redis(need('REDIS_URL'), { maxRetriesPerRequest: null });
const db = createDb(need('DATABASE_URL'));
const worker = await startStoreSendWorker(db.db, {
  redis,
  realtime: redisRealtime(redis),
  cipher: createSecretCipher(need('APP_SECRET'), STORE_CIPHER_INFO),
  store: { mode: 'test', simHosts: parseSimHosts(need('STORE_SIM_HOSTS')) },
  onError: (storeId, err) => console.error(storeId, err),
});
process.once('SIGTERM', async () => {
  await worker.close();
  await db.sql.end();
  redis.disconnect();
  process.exit(0);
});

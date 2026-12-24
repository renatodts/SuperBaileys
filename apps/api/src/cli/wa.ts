import { loadConfig, redactSecrets, waCliSchema } from '@superbaileys/config';
import { createAuthCipher, createDb, organizationReader } from '@superbaileys/db';
import { setOldOrganizations } from '@superbaileys/shared';
import { Redis } from 'ioredis';
import { runWaCli } from './wa-commands.js';

// Operator CLI for WhatsApp numbers (02-baileys-gateway). Talks only to Postgres and Redis.
async function main(): Promise<number> {
  const config = loadConfig(waCliSchema);
  const db = createDb(config.DATABASE_OWNER_URL, { max: 2 });
  setOldOrganizations(organizationReader(db.db));
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  try {
    return await runWaCli(process.argv.slice(2), {
      ownerDb: db.db,
      redis,
      cipher: createAuthCipher(config.APP_SECRET),
      out: (line) => process.stdout.write(`${line}\n`),
      production: config.NODE_ENV === 'production',
    });
  } finally {
    redis.disconnect();
    await db.close();
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(`${redactSecrets(err instanceof Error ? err.message : String(err))}\n`);
    process.exit(1);
  },
);

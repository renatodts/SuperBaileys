// Completes the data of the old install, with the code of that version (AD-147): started by update.mjs with tsx, in
// the folder `e2e` of a checkout of it, after its own seed.ts. Links the seeded numbers, so its gateway and the new one
// have a session to take, and prints as one JSON line the seed's password, the tables that this version's code uses and
// the search path that finds them.
// Env: DATABASE_OWNER_URL, APP_SECRET. `account` below is made up: no number is on WhatsApp.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const old = join(process.cwd(), '..');
const from = (path) => import(pathToFileURL(join(old, path)).href);
const { getTableConfig, PgTable } = createRequire(join(old, 'packages/db/package.json'))(
  'drizzle-orm/pg-core',
);
const { is } = createRequire(join(old, 'packages/db/package.json'))('drizzle-orm');
const { createAuthCipher, createDb, schema } = await from('packages/db/src/index.ts');
const { usePostgresAuthState } = await from('apps/wa-gateway/src/auth-store.ts');
// v0.1.0 has none: it reads the default path of its database user
const { SEARCH_PATH: searchPath = null } = await from('packages/db/src/client.ts');
const { E2E_PASSWORD } = await from('e2e/fixtures.ts');

const owner = createDb(process.env.DATABASE_OWNER_URL, { max: 1 });
try {
  const cipher = createAuthCipher(process.env.APP_SECRET);
  const numbers = await owner.db.select().from(schema.waNumbers);
  for (const [i, number] of numbers.entries()) {
    const auth = await usePostgresAuthState(owner.db, cipher, number);
    const { creds } = auth.state;
    creds.me = { id: `554830000${100 + i}:1@s.whatsapp.net`, name: 'Update test' };
    creds.registered = true;
    creds.account = {
      details: Buffer.from('test'),
      accountSignatureKey: Buffer.alloc(32, 1),
      accountSignature: Buffer.alloc(64, 1),
      deviceSignature: Buffer.alloc(64, 1),
    };
    await auth.saveCreds();
  }
  const tables = {};
  for (const table of Object.values(schema)) {
    if (!is(table, PgTable)) continue;
    const { name, columns, primaryKeys } = getTableConfig(table);
    const key = [...columns.filter((c) => c.primary), ...primaryKeys.flatMap((k) => k.columns)];
    tables[name] = {
      key: key.map((c) => c.name),
      columns: columns.map((c) => c.name),
      words: Object.fromEntries(
        columns.filter((c) => c.enumValues).map((c) => [c.name, c.enumValues]),
      ),
    };
  }
  process.stdout.write(`${JSON.stringify({ password: E2E_PASSWORD, searchPath, tables })}\n`);
} finally {
  await owner.close();
}

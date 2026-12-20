import { loadConfig, redactSecrets, waCliSchema } from '@superbaileys/config';
import { createDb } from '@superbaileys/db';
import { runAccountsCli } from './accounts-commands.js';

// Operator CLI for agencies, companies and users (03-inbox S6). Owner connection only.
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<number> {
  const config = loadConfig(waCliSchema);
  const db = createDb(config.DATABASE_OWNER_URL, { max: 2 });
  try {
    return await runAccountsCli(process.argv.slice(2), {
      ownerDb: db.db,
      out: (line) => process.stdout.write(`${line}\n`),
      readStdin,
    });
  } finally {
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

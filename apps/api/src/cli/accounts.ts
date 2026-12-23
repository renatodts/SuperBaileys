import { accountsCliSchema, loadConfig, redactSecrets, s3Schema } from '@superbaileys/config';
import { createDb } from '@superbaileys/db';
import { createS3, deleteFilesUnder } from '@superbaileys/shared';
import { runAccountsCli } from './accounts-commands.js';

// Operator CLI for agencies, companies and users (03-inbox S6). Owner connection only.
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<number> {
  const config = loadConfig(accountsCliSchema);
  const storage = s3Schema.safeParse(config);
  const s3 = storage.success
    ? createS3({
        endpoint: storage.data.S3_ENDPOINT,
        region: storage.data.S3_REGION,
        accessKey: storage.data.S3_ACCESS_KEY,
        secretKey: storage.data.S3_SECRET_KEY,
      })
    : null;
  const db = createDb(config.DATABASE_OWNER_URL, { max: 2 });
  try {
    return await runAccountsCli(process.argv.slice(2), {
      ownerDb: db.db,
      out: (line) => process.stdout.write(`${line}\n`),
      readStdin,
      deleteFiles:
        s3 && storage.success
          ? (prefix) => deleteFilesUnder(s3, storage.data.S3_BUCKET, prefix)
          : undefined,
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

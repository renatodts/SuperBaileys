import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const OWNER_URL =
  process.env.TEST_DATABASE_OWNER_URL ??
  'postgres://superbaileys:examplepgpassword@127.0.0.1:5432/superbaileys';
const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const APP_PASSWORD = 'testAppPassword1';
const dbName = `sb_boot_${randomBytes(5).toString('hex')}`;
const apiDir = fileURLToPath(new URL('..', import.meta.url));

function urlFor(user?: string, password?: string): string {
  const u = new URL(OWNER_URL);
  u.pathname = `/${dbName}`;
  if (user) u.username = user;
  if (password) u.password = password;
  return u.toString();
}

function baseEnv(): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '',
    NODE_ENV: 'development',
    LOG_LEVEL: 'info',
    APP_SECRET: 'boot-test-secret-boot-test-secret-xx',
    DATABASE_OWNER_URL: urlFor(),
    DATABASE_URL: urlFor('superbaileys_app', APP_PASSWORD),
    APP_DB_PASSWORD: APP_PASSWORD,
    REDIS_URL,
    S3_ENDPOINT: process.env.TEST_S3_ENDPOINT ?? 'http://127.0.0.1:8333',
    S3_BUCKET: 'superbaileys-boot-test',
    S3_ACCESS_KEY: process.env.TEST_S3_ACCESS_KEY ?? 'examples3accesskey',
    S3_SECRET_KEY: process.env.TEST_S3_SECRET_KEY ?? 'examples3secretkey',
    PORT: String(31000 + Math.floor(Math.random() * 1000)),
  };
}

/** Boots the api; resolves with the exit code, or 'listening' (then kills it), and the output. */
function boot(
  env: Record<string, string>,
): Promise<{ outcome: number | 'listening'; out: string }> {
  return new Promise((resolve) => {
    const child = spawn('pnpm', ['exec', 'tsx', 'src/main.ts'], { cwd: apiDir, env });
    let out = '';
    let done = false;
    const onData = (chunk: Buffer) => {
      out += chunk.toString();
      if (!done && out.includes('api listening')) {
        done = true;
        child.kill('SIGTERM');
        resolve({ outcome: 'listening', out });
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => {
      if (!done) {
        done = true;
        resolve({ outcome: code ?? -1, out });
      }
    });
  });
}

beforeAll(async () => {
  const sql = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
  await sql.unsafe(`CREATE DATABASE ${dbName}`);
  await sql.end();
});

afterAll(async () => {
  const sql = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
  await sql.unsafe(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await sql.end();
});

describe('api boot', () => {
  it('with no super-admin it keeps running and points only at /setup (01 criterion 16, 29-accounts-security criterion 18)', async () => {
    const { outcome, out } = await boot(baseEnv());
    expect(outcome).toBe('listening');
    expect(out).toContain('first-install: open /setup');
    expect(out).not.toContain('SUPERADMIN_EMAIL');
  }, 60_000);

  it('exits 1 when SUPERADMIN_PASSWORD is shorter than 12 characters (criterion 16)', async () => {
    const { outcome, out } = await boot({
      ...baseEnv(),
      SUPERADMIN_EMAIL: 'root@example.com',
      SUPERADMIN_PASSWORD: 'short-pw-11',
    });
    expect(outcome).toBe(1);
    expect(out).toContain('at least 12');
    expect(out).not.toContain('short-pw-11');
  }, 60_000);

  it('creates the super-admin and never logs its password (criteria 13, 14)', async () => {
    const { outcome, out } = await boot({
      ...baseEnv(),
      SUPERADMIN_EMAIL: 'Root@Example.com',
      SUPERADMIN_PASSWORD: 'a-very-long-password',
    });
    expect(outcome).toBe('listening');
    expect(out).toContain('super-admin created');
    expect(out).not.toContain('a-very-long-password');
  }, 60_000);

  it('exits 1 when DATABASE_URL uses a role that bypasses RLS (criterion 20)', async () => {
    const { outcome, out } = await boot({ ...baseEnv(), DATABASE_URL: urlFor() });
    expect(outcome).toBe(1);
    expect(out).toContain('row level security');
  }, 60_000);

  it('redacts connection passwords from boot errors (criterion 23)', async () => {
    const env = baseEnv();
    const badOwner = new URL(env.DATABASE_OWNER_URL ?? '');
    badOwner.password = 'wrongOwnerPw42';
    const { outcome, out } = await boot({ ...env, DATABASE_OWNER_URL: badOwner.toString() });
    expect(outcome).toBe(1);
    expect(out).not.toContain('wrongOwnerPw42');
    expect(out).not.toContain(APP_PASSWORD);
  }, 60_000);

  it('exits 1 on an invalid config and names the variable, not its value (criteria 6, 7)', async () => {
    const { outcome, out } = await boot({
      ...baseEnv(),
      NODE_ENV: 'production',
      APP_SECRET: 'too-short-secret',
    });
    expect(outcome).toBe(1);
    expect(out).toContain('APP_SECRET');
    expect(out).not.toContain('too-short-secret');
  }, 60_000);
});

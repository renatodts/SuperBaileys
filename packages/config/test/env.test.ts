import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  apiSchema,
  ConfigError,
  EXAMPLE_SECRETS,
  gatewaySchema,
  loadConfig,
  workerSchema,
} from '../src/index.js';

const exampleEnv = Object.fromEntries(
  readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => line && !line.startsWith('#') && line.includes('='))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
) as Record<string, string>;

const strong = 'a'.repeat(16) + 'B'.repeat(16); // 32 chars
const prodEnv = {
  ...exampleEnv,
  NODE_ENV: 'production',
  APP_SECRET: strong,
  APP_DB_PASSWORD: 'prodAppDbPassword1',
  S3_SECRET_KEY: 'prodS3Secret1',
  REDIS_URL: 'redis://:prodRedisPw1@redis:6379',
  POSTGRES_PASSWORD: 'prodPgPw1',
  DATABASE_OWNER_URL: 'postgres://superbaileys:prodPgPw1@postgres:5432/superbaileys',
};

function configErrorOf(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (err) {
    if (err instanceof ConfigError) return err;
    throw err;
  }
  throw new Error('expected ConfigError');
}

describe('.env.example', () => {
  it('holds exactly the example secrets the production guard refuses', () => {
    for (const [key, value] of Object.entries(EXAMPLE_SECRETS)) {
      expect(exampleEnv[key], key).toBe(value);
    }
    expect(exampleEnv.REDIS_URL).toContain(EXAMPLE_SECRETS.REDIS_PASSWORD);
    expect(exampleEnv.DATABASE_URL).toContain(EXAMPLE_SECRETS.APP_DB_PASSWORD);
  });

  it('is a valid development config for the api', () => {
    expect(() => loadConfig(apiSchema, exampleEnv)).not.toThrow();
  });
});

describe('loadConfig in production (criterion 6)', () => {
  it('accepts strong, non-example secrets', () => {
    expect(() => loadConfig(apiSchema, prodEnv)).not.toThrow();
  });

  it('rejects an APP_SECRET of 31 chars and accepts 32', () => {
    expect(
      configErrorOf(() => loadConfig(apiSchema, { ...prodEnv, APP_SECRET: 'x'.repeat(31) }))
        .variables,
    ).toEqual(['APP_SECRET']);
    expect(() => loadConfig(apiSchema, { ...prodEnv, APP_SECRET: 'x'.repeat(32) })).not.toThrow();
  });

  it('rejects every example secret and names each one', () => {
    const err = configErrorOf(() =>
      loadConfig(apiSchema, { ...exampleEnv, NODE_ENV: 'production' }),
    );
    expect(err.variables).toEqual([
      'APP_DB_PASSWORD',
      'APP_SECRET',
      'DATABASE_OWNER_URL',
      'POSTGRES_PASSWORD',
      'REDIS_URL',
      'S3_SECRET_KEY',
    ]);
  });

  it('rejects the example Postgres owner password, in the URL or on its own', () => {
    const viaUrl = configErrorOf(() =>
      loadConfig(apiSchema, {
        ...prodEnv,
        DATABASE_OWNER_URL: 'postgres://superbaileys:examplepgpassword@postgres:5432/superbaileys',
      }),
    );
    expect(viaUrl.variables).toEqual(['DATABASE_OWNER_URL']);
    const plain = configErrorOf(() =>
      loadConfig(apiSchema, { ...prodEnv, POSTGRES_PASSWORD: 'examplepgpassword' }),
    );
    expect(plain.variables).toEqual(['POSTGRES_PASSWORD']);
  });

  it('takes simulated stores only in a test install (69-store-products criterion 11)', () => {
    const sims = { ...prodEnv, STORE_SIM_HOSTS: '127.0.0.1' };
    expect(configErrorOf(() => loadConfig(apiSchema, sims)).variables).toEqual(['STORE_SIM_HOSTS']);
    expect(loadConfig(apiSchema, { ...sims, STORE_MODE: 'test' }).STORE_SIM_HOSTS).toBe(
      '127.0.0.1',
    );
    expect(loadConfig(apiSchema, prodEnv).STORE_MODE).toBe('production');
    // the worker sends the won deals: the same rule (70-store-sale-link)
    expect(loadConfig(workerSchema, prodEnv).STORE_MODE).toBe('production');
    expect(configErrorOf(() => loadConfig(workerSchema, sims)).variables).toEqual([
      'STORE_SIM_HOSTS',
    ]);
  });

  it('rejects a Redis URL with no password', () => {
    const err = configErrorOf(() =>
      loadConfig(apiSchema, { ...prodEnv, REDIS_URL: 'redis://redis:6379' }),
    );
    expect(err.variables).toEqual(['REDIS_URL']);
  });

  it('checks only the secrets a schema uses', () => {
    // the gateway stores media in S3 since 04-inbox-media; the worker reads audios from S3 since
    // 27-audio-transcription (AD-046) but still boots without them; neither uses APP_DB_PASSWORD
    const env = { ...prodEnv, APP_DB_PASSWORD: undefined };
    expect(() => loadConfig(workerSchema, env)).not.toThrow();
    expect(() =>
      loadConfig(workerSchema, {
        ...env,
        S3_ENDPOINT: undefined,
        S3_BUCKET: undefined,
        S3_ACCESS_KEY: undefined,
        S3_SECRET_KEY: undefined,
      }),
    ).not.toThrow();
    // given, the S3 secret still may not be the example one
    expect(
      configErrorOf(() => loadConfig(workerSchema, { ...env, S3_SECRET_KEY: 'examples3secretkey' }))
        .variables,
    ).toEqual(['S3_SECRET_KEY']);
    expect(() =>
      loadConfig(gatewaySchema, { ...prodEnv, APP_DB_PASSWORD: undefined }),
    ).not.toThrow();
  });

  it('accepts example secrets in development', () => {
    expect(() => loadConfig(apiSchema, { ...exampleEnv, NODE_ENV: 'development' })).not.toThrow();
  });
});

describe('loadConfig validation (criterion 7)', () => {
  it('lists every missing or malformed variable by name, never by value', () => {
    const env = { ...exampleEnv, DATABASE_URL: 'mysql://u:topsecret@h/db', REDIS_URL: undefined };
    const err = configErrorOf(() => loadConfig(apiSchema, env));
    expect(err.variables).toEqual(['DATABASE_URL', 'REDIS_URL']);
    expect(err.message).not.toContain('topsecret');
    expect(err.message).not.toContain('mysql');
  });
});

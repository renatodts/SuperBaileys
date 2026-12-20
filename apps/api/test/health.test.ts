import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { createS3, ensureBucket } from '@superbaileys/shared';
import { Redis } from 'ioredis';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

const PG_URL =
  process.env.TEST_DATABASE_OWNER_URL ??
  'postgres://superbaileys:examplepgpassword@127.0.0.1:5432/superbaileys';
const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const S3_ENDPOINT = process.env.TEST_S3_ENDPOINT ?? 'http://127.0.0.1:8333';

const sql = postgres(PG_URL, { max: 1, onnotice: () => {} });
const redis = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 0 });
// Nothing listens on port 1: connection refused.
const deadRedis = new Redis('redis://127.0.0.1:1', {
  lazyConnect: true,
  maxRetriesPerRequest: 0,
  retryStrategy: () => null,
});

afterAll(async () => {
  await sql.end();
  redis.disconnect();
  deadRedis.disconnect();
});

describe('GET /health (criteria 2, 3)', () => {
  it('answers 200 with every check ok against real Postgres and Redis', async () => {
    const app = buildApp({
      checks: { postgres: () => sql`select 1`, redis: () => redis.ping() },
    });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: 'ok',
      checks: { postgres: 'ok', redis: 'ok' },
    });
    expect(typeof res.json().version).toBe('string');
  });

  it('answers 503 degraded with redis error when Redis is down', async () => {
    const app = buildApp({
      checks: { postgres: () => sql`select 1`, redis: () => deadRedis.ping() },
    });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({
      status: 'degraded',
      checks: { postgres: 'ok', redis: 'error' },
    });
  });

  it('answers 503 when a check hangs past 2 seconds', async () => {
    const app = buildApp({
      checks: { postgres: () => new Promise(() => {}), redis: () => redis.ping() },
    });
    const started = Date.now();
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(res.statusCode).toBe(503);
    expect(res.json().checks).toEqual({ postgres: 'error', redis: 'ok' });
  });
});

describe('object storage (criterion 1)', () => {
  it('puts an object through the S3 API and reads it back', async () => {
    const s3 = createS3({
      endpoint: S3_ENDPOINT,
      region: 'us-east-1',
      accessKey: process.env.TEST_S3_ACCESS_KEY ?? 'examples3accesskey',
      secretKey: process.env.TEST_S3_SECRET_KEY ?? 'examples3secretkey',
    });
    const bucket = 'superbaileys-test';
    await ensureBucket(s3, bucket);
    await ensureBucket(s3, bucket); // idempotent
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: 'hello.txt', Body: 'olá' }));
    const got = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: 'hello.txt' }));
    expect(await got.Body?.transformToString()).toBe('olá');
  });
});

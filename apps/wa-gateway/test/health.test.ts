import type { AddressInfo } from 'node:net';
import { startHealthServer } from '@superbaileys/config';
import { Redis } from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const redis = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 0 });

afterAll(() => redis.disconnect());

describe('gateway health server', () => {
  it('answers GET /health with 200 when Redis answers', async () => {
    const server = await startHealthServer(0, { redis: () => redis.ping() });
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ status: 'ok', checks: { redis: 'ok' } });
      expect((await fetch(`http://127.0.0.1:${port}/other`)).status).toBe(404);
    } finally {
      server.close();
    }
  });

  it('answers 503 when a check fails', async () => {
    const server = await startHealthServer(0, { redis: () => Promise.reject(new Error('down')) });
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ status: 'degraded', checks: { redis: 'error' } });
    } finally {
      server.close();
    }
  });
});

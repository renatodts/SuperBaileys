import { randomBytes } from 'node:crypto';
import { createAiClient } from '@superbaileys/ai';
import { type FakeProvider, startFakeProvider } from '@superbaileys/ai/testing';
import {
  type AiActor,
  createDb,
  createDocument,
  createSecretCipher,
  type DbHandle,
  putKnowledgeSearch,
  schema,
  withSystem,
} from '@superbaileys/db';
import { allowConnections, createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { processKbIndex } from '../src/kb-index.js';

// 132-knowledge-by-meaning criteria 8, 12 in the worker, against a fake provider.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const cipher = createSecretCipher('z'.repeat(40), 'ai_connections/v1');
let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
let good: FakeProvider;
let bad: FakeProvider;

beforeAll(async () => {
  [good, bad] = await Promise.all([startFakeProvider(), startFakeProvider()]);
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 6 });
});

afterAll(async () => {
  redis.disconnect();
  await Promise.all([good.close(), bad.close()]);
  await app.close();
  await owner.close();
  await tdb.drop();
});

it('prepares every workspace, one whose provider fails holding only itself', async () => {
  good.on('/embeddings', (r) => ({
    json: {
      data: (JSON.parse(r.body).input as string[]).map((_, index) => ({
        index,
        embedding: [1, 2],
      })),
    },
  }));
  bad.on('/embeddings', { status: 500, json: { error: { message: 'secret words of a text' } } });
  await withSystem(owner.db, async (tx) => {
    const [user] = await tx
      .insert(schema.users)
      .values({ name: 'Ana', email: 'ana@x.test', passwordHash: 'x' })
      .returning();
    const a: AiActor = { id: user?.id as string, name: 'Ana', roleIn: () => 'admin' };
    const spaces = await tx
      .insert(schema.workspaces)
      .values([{ name: 'Bad' }, { name: 'Good' }])
      .returning();
    const conns = await tx
      .insert(schema.aiConnections)
      .values([bad, good].map((p, i) => ({ name: `C${i}`, preset: 'custom', baseUrl: p.url })))
      .returning();
    await allowConnections(tx);
    for (const [i, w] of spaces.entries()) {
      const content = Array.from(
        { length: 45 },
        (_, n) => `# Tema ${n}\n${'fala disso. '.repeat(20)}`,
      );
      await createDocument(tx, a, {
        workspaceId: w.id,
        source: 'text',
        title: 'Tudo',
        content: content.join('\n\n'),
      });
      await putKnowledgeSearch(tx, a, w.id, {
        connectionId: conns[i]?.id as string,
        model: 'm',
      });
    }
  });
  const stopped: string[] = [];
  const total = await processKbIndex(
    app.db,
    { type: 'kb.index' },
    {
      redis,
      cipher,
      prefix,
      client: createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 1000 }),
      onStop: (_id, code) => stopped.push(code),
    },
  );
  expect(total).toEqual({ workspaces: 2, split: 0, sent: 45, refused: 0 });
  expect(good.requests).toHaveLength(3);
  expect(bad.requests).toHaveLength(1);
  expect(stopped).toEqual(['ai_provider_error']);
});

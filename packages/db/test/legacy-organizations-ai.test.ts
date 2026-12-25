import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createWorkspaceConnection } from '../src/ai.js';
import { createDb, type DbHandle } from '../src/client.js';
import { workspaces } from '../src/schema.js';
import { withSystem } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { agencies, createTestDatabase, type TestDatabase } from './helpers.js';

// With one organization of v0.1.0 its trigger gives new connections to it (0085), but never the ones a
// workspace added, which that version would let every other workspace use (AD-151).

let tdb: TestDatabase;
let owner: DbHandle;
beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 1 });
});
afterAll(async () => {
  await owner.close();
  await tdb.drop();
});

it("leaves a workspace's own AI connection out of the organization", async () => {
  const cfg = {
    cipher: createSecretCipher('k'.repeat(40), 'ai_connections/v1'),
    privateHosts: [],
  };
  const [row] = await withSystem(owner.db, async (tx) => {
    await tx.insert(agencies).values({ name: 'Antiga', slug: 'antiga' } as never);
    const [w] = await tx.insert(workspaces).values({ name: 'Loja X' }).returning();
    const admin = { id: null as never, name: 'Bruno', roleIn: () => 'admin' as const };
    const c = await createWorkspaceConnection(tx, admin, cfg, w?.id ?? '', {
      name: 'OpenAI',
      preset: 'openai',
    });
    return tx.execute<{ agency_id: string | null }>(
      sql`select agency_id from ai_connections where id = ${c.id}`,
    );
  });
  expect(row).toEqual({ agency_id: null });
});

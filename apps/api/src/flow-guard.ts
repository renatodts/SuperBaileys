import { usesDealData } from '@superbaileys/bot-engine';
import { InboxError, schema, type Tx } from '@superbaileys/db';
import { workerReadsDealData } from '@superbaileys/shared';
import { inArray } from 'drizzle-orm';
import type { Redis } from 'ioredis';

/**
 * Refuses the flows a transaction has just stored when the running worker would refuse them whole
 * (86-bot-deal-fields criterion 17). Read after the write, so every path that stores one is the same.
 */
export async function assertWorkerReads(tx: Tx, redis: Redis, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const { botAgents } = schema;
  const rows = await tx
    .select({ flow: botAgents.flow })
    .from(botAgents)
    .where(inArray(botAgents.id, ids));
  const uses = rows.some((r) => usesDealData(r.flow as Parameters<typeof usesDealData>[0]));
  if (uses && !(await workerReadsDealData(redis))) throw new InboxError(503, 'updating');
}

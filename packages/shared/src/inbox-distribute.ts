import { type ConnectionOptions, Queue } from 'bullmq';
import { z } from 'zod';
import { oldOrganization } from './legacy-names.js';

// The round-robin of the inbox queues (58-inbox-queues door 2) and who is using the panel.

export const INBOX_DISTRIBUTE_QUEUE = 'inbox-distribute';
export const INBOX_DISTRIBUTE_EVERY_MS = 10_000;

export const inboxDistributeSchema = z.object({ type: z.literal('inbox.distribute') }).strict();

/** One sweep every 10 s, however many workers start: the scheduler has one id. */
export async function scheduleInboxDistribute(
  connection: ConnectionOptions,
  options: { prefix?: string | undefined; everyMs?: number } = {},
): Promise<void> {
  const queue = new Queue(INBOX_DISTRIBUTE_QUEUE, {
    connection,
    ...(options.prefix ? { prefix: options.prefix } : {}),
  });
  try {
    await queue.upsertJobScheduler(
      'sweep',
      { every: options.everyMs ?? INBOX_DISTRIBUTE_EVERY_MS },
      {
        name: 'inbox.distribute',
        data: { type: 'inbox.distribute' },
        // the next sweep is the retry
        opts: { attempts: 1, removeOnComplete: true, removeOnFail: 100 },
      },
    );
  } finally {
    await queue.close();
  }
}

/** The panel says somebody is using it every 25 s; without it for this long, they are away. */
export const PANEL_ONLINE_MS = 60_000;
/** The sorted-set commands of an ioredis client. */
export interface OnlineSet {
  zadd: (key: string, score: number, member: string) => Promise<unknown>;
  zremrangebyscore: (key: string, min: string, max: number) => Promise<unknown>;
  zrangebyscore: (key: string, min: string, max: string) => Promise<string[]>;
  pexpire: (key: string, ms: number) => Promise<unknown>;
}
const ONLINE_KEY = 'inbox:online';

/** Ours, and those of v0.1.0, which has one for each organization. */
async function onlineKeys(workspaceIds: readonly string[]): Promise<string[]> {
  const old = await Promise.all(workspaceIds.map(oldOrganization));
  return [ONLINE_KEY, ...new Set(old.map((id) => `${ONLINE_KEY}:${id}`))];
}

/** Somebody is using the panel, in these workspaces (58-inbox-queues criterion 10). */
export async function markPanelOnline(
  redis: OnlineSet,
  workspaceIds: readonly string[],
  userId: string,
  now = Date.now(),
): Promise<void> {
  for (const key of await onlineKeys(workspaceIds)) {
    await redis.zadd(key, now, userId);
    await redis.zremrangebyscore(key, '-inf', now - PANEL_ONLINE_MS);
    await redis.pexpire(key, PANEL_ONLINE_MS);
  }
}

/** Who is; in which workspaces each one works is asked elsewhere. */
export async function panelOnline(
  redis: OnlineSet,
  workspaceIds: readonly string[],
  now = Date.now(),
): Promise<string[]> {
  const from = `(${now - PANEL_ONLINE_MS}`;
  const keys = await onlineKeys(workspaceIds);
  const seen = await Promise.all(keys.map((key) => redis.zrangebyscore(key, from, '+inf')));
  return [...new Set(seen.flat())];
}

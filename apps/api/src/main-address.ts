import { type Db, pinnedPanel, registeredHost } from '@superbaileys/db';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { isHttps, requestHost } from './session.js';

// Where the platform opens (123-settings-order, AD-144). A workspace's domain gives nobody power over it
// (AD-100), so there the super-admin is told where to go.

const KEY = 'panel:main-address';

/** Redis queues commands while it is down, with no error: `/me` never waits for it longer than this. */
const WAIT_MS = 500;
const soon = <T>(work: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('redis is late')), WAIT_MS);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

/**
 * Keeps the address on which the super-admin is using the platform now: only over https, and never a
 * domain that a workspace has or registered, whatever became of the registration. The request goes on
 * whatever happens here.
 */
export async function rememberMainAddress(
  c: { ownerDb: Db; redis: Redis },
  req: FastifyRequest,
): Promise<void> {
  const host = requestHost(req);
  const origin = `https://${host}`;
  if (!isHttps(req) || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || /^[\d.]+$/.test(host)) return;
  try {
    if ((await soon(c.redis.get(KEY))) === origin) return;
    if (await registeredHost(c.ownerDb, host)) return;
    await soon(c.redis.set(KEY, origin));
  } catch {
    // the next request tries again
  }
}

/** The address kept, unless it became a workspace's since; null when none is known. */
export async function mainAddress(c: { db: Db; redis: Redis }): Promise<string | null> {
  try {
    const origin = await soon(c.redis.get(KEY));
    if (!origin || (await pinnedPanel(c.db, new URL(origin).hostname))) return null;
    return origin;
  } catch {
    return null;
  }
}

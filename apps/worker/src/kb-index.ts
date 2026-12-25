import { type AiClient, createAiClient, parsePrivateHosts } from '@superbaileys/ai';
import { type AuthCipher, type Db, indexWorkspace, workspacesToIndex } from '@superbaileys/db';
import { KB_INDEX_QUEUE, kbIndexSchema, scheduleKbIndex, takeSlot } from '@superbaileys/shared';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';

// Prepares the knowledge bases in the background (132-knowledge-by-meaning, AD-152): splits documents of older
// rules again and asks the vectors of new passages. The rules are in `knowledge-search.ts` of
// `@superbaileys/db`. Logs ids, codes and counts only.

/** One batch of passages never waits longer than this for a provider. */
export const KB_EMBED_TIMEOUT_MS = 15_000;
/** Workspaces at the same time: one with a slow provider holds only its own turn. */
const AT_ONCE = 3;
/** A sweep ends about here and the next one goes on, so what is saved meanwhile is seen. */
const SWEEP_MS = 50_000;
// longer than one turn at its worst: a refused batch goes one passage at a time for some 30 s
const SLOT_LIFETIME_MS = 3 * 60_000;
const slotKey = (workspaceId: string) => `kb-index:slots:${workspaceId}`;

export const createKbIndexClient = (privateHostsEnv: string): AiClient =>
  createAiClient({
    privateHosts: parsePrivateHosts(privateHostsEnv),
    timeoutMs: KB_EMBED_TIMEOUT_MS,
  });

export interface KbIndexOptions {
  redis: Redis;
  client: Pick<AiClient, 'embed'>;
  cipher: AuthCipher;
  prefix?: string | undefined;
  everyMs?: number;
  sweepMs?: number;
  /** A workspace whose turn stopped or broke: the others go on, and a later sweep tries it again. */
  onStop?: ((workspaceId: string, code: string) => void) | undefined;
}

export interface KbIndexTotal {
  workspaces: number;
  split: number;
  sent: number;
  refused: number;
}

export async function processKbIndex(
  db: Db,
  data: unknown,
  options: KbIndexOptions,
): Promise<KbIndexTotal> {
  if (!kbIndexSchema.safeParse(data).success) {
    throw new UnrecoverableError('invalid kb.index payload');
  }
  const until = Date.now() + (options.sweepMs ?? SWEEP_MS);
  const total: KbIndexTotal = { workspaces: 0, split: 0, sent: 0, refused: 0 };
  // in turns: who still has work goes to the end of the line
  const line = await workspacesToIndex(db);
  total.workspaces = line.length;
  const deps = {
    cipher: options.cipher,
    embed: options.client.embed.bind(options.client),
    timeoutMs: KB_EMBED_TIMEOUT_MS,
  };
  const work = async () => {
    for (let id = line.shift(); id && Date.now() < until; id = line.shift()) {
      const release = await takeSlot(options.redis, slotKey(id), 1, SLOT_LIFETIME_MS);
      // another worker is on it
      if (!release) continue;
      try {
        const turn = await indexWorkspace(db, deps, id);
        total.split += turn.split;
        total.sent += turn.sent;
        total.refused += turn.refused;
        if (turn.status === 'more') line.push(id);
        if (turn.status === 'stopped') options.onStop?.(id, turn.code ?? 'ai_unreachable');
      } catch (err) {
        options.onStop?.(id, (err as { code?: string } | null)?.code ?? 'failed');
      } finally {
        await release();
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return total;
}

export async function startKbIndexWorker(db: Db, options: KbIndexOptions): Promise<Worker> {
  await scheduleKbIndex(options.redis, options);
  return new Worker(KB_INDEX_QUEUE, (job: Job) => processKbIndex(db, job.data, options), {
    connection: options.redis.duplicate(),
    prefix: options.prefix,
    concurrency: 1,
  });
}

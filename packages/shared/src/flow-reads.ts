// The step keys of a flow the running worker reads (86-bot-deal-fields criterion 17). A new api runs
// for some minutes beside the old worker, which refuses a whole flow with a key it does not know: the
// api saves such a flow only while the worker says it reads it.

/** The Redis commands used here (ioredis' `Redis` fits). */
interface ReadsRedis {
  set(key: string, value: string, ex: 'EX', seconds: number): Promise<unknown>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<unknown>;
}

/** Owner, expected close date and deal fields of the "Negócio" step. */
const DEAL_DATA_KEY = 'flow:reads:deal-data';
const ALIVE_S = 90;
const EVERY_MS = 30_000;
const ANSWER_MS = 1_000;

/** Says so now and every 30 seconds; the answer stops it and takes it back. */
export async function announceFlowReads(redis: ReadsRedis): Promise<() => Promise<void>> {
  const say = () =>
    redis.set(DEAL_DATA_KEY, '1', 'EX', ALIVE_S).then(
      () => undefined,
      () => undefined,
    );
  await say();
  const timer = setInterval(say, EVERY_MS);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await redis.del(DEAL_DATA_KEY).catch(() => undefined);
  };
}

/** Whether the running worker reads it; no answer from Redis is a no. */
export async function workerReadsDealData(redis: ReadsRedis): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(resolve, ANSWER_MS, null);
  });
  try {
    return (await Promise.race([redis.get(DEAL_DATA_KEY), late])) !== null;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

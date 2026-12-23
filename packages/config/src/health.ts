import { createServer, type Server } from 'node:http';

export type CheckResult = 'ok' | 'error';
export type Checks = Record<string, () => Promise<unknown>>;

export interface HealthReport {
  status: 'ok' | 'degraded';
  checks: Record<string, CheckResult>;
  version: string;
}

export const VERSION = process.env.APP_VERSION || '0.0.0';

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Runs every check with a timeout (default 2s); any failure or timeout is `error`. */
export async function runChecks(checks: Checks, timeoutMs = 2000): Promise<HealthReport> {
  const entries = await Promise.all(
    Object.entries(checks).map(async ([name, check]) => {
      try {
        await withTimeout(check(), timeoutMs);
        return [name, 'ok'] as const;
      } catch {
        return [name, 'error'] as const;
      }
    }),
  );
  const results = Object.fromEntries(entries) as Record<string, CheckResult>;
  const ok = Object.values(results).every((r) => r === 'ok');
  return { status: ok ? 'ok' : 'degraded', checks: results, version: VERSION };
}

/** A minimal `GET /health` server for processes that have no HTTP API of their own. */
export function startHealthServer(
  port: number,
  checks: Checks,
  extra?: () => Record<string, unknown>,
): Promise<Server> {
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/health') {
      res.writeHead(404).end();
      return;
    }
    runChecks(checks).then((report) => {
      res
        .writeHead(report.status === 'ok' ? 200 : 503, { 'content-type': 'application/json' })
        .end(JSON.stringify(extra ? { ...report, ...extra() } : report));
    });
  });
  return new Promise((resolve) => server.listen(port, '0.0.0.0', () => resolve(server)));
}

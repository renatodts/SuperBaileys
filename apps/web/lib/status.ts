export type ServiceState = 'ok' | 'error';

export interface ServiceRow {
  name: string;
  state: ServiceState;
}

/**
 * Asks the api for its health and turns it into one row per service. The api row is `error`
 * when the api does not answer within the timeout; its dependencies are then shown as `error`
 * too, since nothing is known about them.
 */
export async function fetchStatus(
  apiUrl: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 2500,
): Promise<ServiceRow[]> {
  const deps = ['postgres', 'redis', 's3'];
  try {
    const res = await fetchImpl(`${apiUrl.replace(/\/$/, '')}/health`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = (await res.json()) as { checks?: Record<string, string> };
    const checks = body.checks ?? {};
    return [
      { name: 'api', state: 'ok' },
      ...deps.map((name) => ({
        name,
        state: (checks[name] === 'ok' ? 'ok' : 'error') as ServiceState,
      })),
    ];
  } catch {
    return [
      { name: 'api', state: 'error' },
      ...deps.map((name) => ({ name, state: 'error' as const })),
    ];
  }
}

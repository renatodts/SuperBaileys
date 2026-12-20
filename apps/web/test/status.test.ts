import { describe, expect, it } from 'vitest';
import { fetchStatus } from '../lib/status';

const json = (body: unknown, status = 200) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('fetchStatus (criterion 4)', () => {
  it('shows every service ok when the api reports ok', async () => {
    const rows = await fetchStatus(
      'http://api',
      json({ status: 'ok', checks: { postgres: 'ok', redis: 'ok', s3: 'ok' } }),
    );
    expect(rows).toEqual([
      { name: 'api', state: 'ok' },
      { name: 'postgres', state: 'ok' },
      { name: 'redis', state: 'ok' },
      { name: 's3', state: 'ok' },
    ]);
  });

  it('shows the failing dependency when the api is degraded', async () => {
    const rows = await fetchStatus(
      'http://api',
      json({ status: 'degraded', checks: { postgres: 'ok', redis: 'error', s3: 'ok' } }, 503),
    );
    expect(rows.find((r) => r.name === 'redis')?.state).toBe('error');
    expect(rows.find((r) => r.name === 'api')?.state).toBe('ok');
  });

  it('shows api: error when the api is unreachable', async () => {
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const rows = await fetchStatus('http://api', down);
    expect(rows[0]).toEqual({ name: 'api', state: 'error' });
    expect(rows.every((r) => r.state === 'error')).toBe(true);
  });
});

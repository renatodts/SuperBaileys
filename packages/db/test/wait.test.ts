import postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import { waitForDatabase } from '../src/client.js';
import { OWNER_URL } from './helpers.js';

describe('waitForDatabase (03-inbox criterion 40)', () => {
  it('returns at once when the database answers', async () => {
    const sql = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
    await waitForDatabase(sql, { sleep: async () => {} });
    await sql.end();
  });

  it('retries with growing delays, then gives up with the last error', async () => {
    const url = new URL(OWNER_URL);
    url.username = 'role_that_does_not_exist';
    const sql = postgres(url.toString(), { max: 1, onnotice: () => {} });
    const delays: number[] = [];
    await expect(
      waitForDatabase(sql, {
        maxMs: 20_000,
        sleep: async () => {},
        onRetry: (_e, d) => delays.push(d),
      }),
    ).rejects.toThrow();
    expect(delays).toEqual([1000, 2000, 4000, 8000]);
    await sql.end();
  });
});

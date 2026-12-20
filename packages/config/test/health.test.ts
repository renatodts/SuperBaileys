import { describe, expect, it } from 'vitest';
import { runChecks } from '../src/index.js';

describe('runChecks', () => {
  it('reports ok when every check resolves', async () => {
    const report = await runChecks({ a: async () => 1, b: async () => 2 });
    expect(report).toMatchObject({ status: 'ok', checks: { a: 'ok', b: 'ok' } });
  });

  it('marks a rejecting check as error and the status degraded', async () => {
    const report = await runChecks({ a: async () => 1, b: () => Promise.reject(new Error('x')) });
    expect(report).toMatchObject({ status: 'degraded', checks: { a: 'ok', b: 'error' } });
  });

  it('marks a check that does not answer within the timeout as error', async () => {
    const report = await runChecks({ slow: () => new Promise(() => {}) }, 50);
    expect(report).toMatchObject({ status: 'degraded', checks: { slow: 'error' } });
  });
});

import { describe, expect, it } from 'vitest';
import { backoffMs, decideOnClose } from '../src/policy.js';

const paired = (statusCode: number | undefined, attempt = 1) =>
  decideOnClose({ statusCode, attempt, paired: true, closedByUs: false });

describe('reconnect policy (criteria 9, 17, 18)', () => {
  it('backs off 1, 2, 4, 8, 16 then 30 seconds', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map(backoffMs)).toEqual([
      1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000,
    ]);
  });

  it.each([408, 428, 500, 503, undefined])('reconnects a paired session after %s', (code) => {
    expect(paired(code, 3)).toEqual({ kind: 'reconnect', delayMs: 4000 });
  });

  it('reconnects at once after 515 (restart required after pairing)', () => {
    expect(paired(515)).toEqual({ kind: 'reconnect', delayMs: 0 });
    expect(
      decideOnClose({ statusCode: 515, attempt: 1, paired: false, closedByUs: false }),
    ).toEqual({ kind: 'reconnect', delayMs: 0 });
  });

  it('stops for good on 401, 411, 403 and 440', () => {
    expect(paired(401)).toEqual({ kind: 'logged_out', reason: '401' });
    expect(paired(411)).toEqual({ kind: 'logged_out', reason: '411' });
    expect(paired(403)).toEqual({ kind: 'forbidden', reason: '403' });
    expect(paired(440)).toEqual({ kind: 'replaced', reason: 'replaced' });
  });

  it('never reconnects an unpaired session', () => {
    for (const code of [408, 428, 500, undefined]) {
      expect(
        decideOnClose({ statusCode: code, attempt: 1, paired: false, closedByUs: false }).kind,
      ).toBe('qr_expired');
    }
  });

  it('leaves a close it caused to the code that caused it', () => {
    expect(decideOnClose({ statusCode: 401, attempt: 1, paired: true, closedByUs: true })).toEqual({
      kind: 'local',
    });
  });
});

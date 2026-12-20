import { describe, expect, it } from 'vitest';
import { systemPingSchema } from '../src/index.js';

describe('systemPingSchema', () => {
  it('accepts a well-formed ping', () => {
    const ping = {
      type: 'system.ping',
      id: '0b9e9a2e-9f43-4b7e-8d64-2f8b1f0c9a11',
      sentAt: new Date().toISOString(),
      from: 'api',
    };
    expect(systemPingSchema.parse(ping)).toEqual(ping);
  });

  it('rejects a ping with a bad id or unknown sender', () => {
    expect(() =>
      systemPingSchema.parse({ type: 'system.ping', id: 'x', sentAt: 'now', from: 'api' }),
    ).toThrow();
    expect(() =>
      systemPingSchema.parse({
        type: 'system.ping',
        id: '0b9e9a2e-9f43-4b7e-8d64-2f8b1f0c9a11',
        sentAt: new Date().toISOString(),
        from: 'mallory',
      }),
    ).toThrow();
  });
});

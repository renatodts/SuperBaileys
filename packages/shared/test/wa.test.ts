import { describe, expect, it } from 'vitest';
import { waInboundSchema } from '../src/wa.js';

const base = {
  type: 'wa.message.inbound',
  numberId: '0b9e9a2e-9f43-4b7e-8d64-2f8b1f0c9a11',
  agencyId: '1b9e9a2e-9f43-4b7e-8d64-2f8b1f0c9a11',
  companyId: '2b9e9a2e-9f43-4b7e-8d64-2f8b1f0c9a11',
  at: '2026-12-20T12:00:00.000Z',
  waMessageId: 'M1',
  chatJid: '5511888887777@s.whatsapp.net',
  fromMe: false,
  timestamp: 1_800_000_000,
  kind: 'text',
  text: 'oi',
  offline: false,
};

describe('waInboundSchema forwardingScore (14-forwarded criterion 3)', () => {
  it('keeps a positive integer score', () => {
    expect(waInboundSchema.parse({ ...base, forwardingScore: 5 }).forwardingScore).toBe(5);
  });
  it('a bad score parses as absent and never fails the message', () => {
    for (const bad of [-1, 0, 1.5, 'x', null]) {
      const r = waInboundSchema.safeParse({ ...base, forwardingScore: bad });
      expect(r.success).toBe(true);
      expect(r.success && r.data.forwardingScore).toBeUndefined();
    }
  });
});

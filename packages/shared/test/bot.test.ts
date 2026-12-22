import { describe, expect, it } from 'vitest';
import { botEnterSchema, botJobId } from '../src/bot.js';

// 75-queue-bot: one job per entry in a queue, however many sweeps see it.
const job = {
  type: 'bot.enter' as const,
  agencyId: '00000000-0000-4000-8000-000000000001',
  companyId: '00000000-0000-4000-8000-000000000002',
  conversationId: '00000000-0000-4000-8000-000000000003',
  enteredAt: '2026-12-22T10:00:00.123Z',
  at: '2026-12-22T10:00:10.000Z',
};

describe('bot.enter', () => {
  it('has one id per entry, whenever it is asked for', () => {
    const later = { ...job, at: '2026-12-22T10:00:20.000Z' };
    expect(botJobId(later)).toBe(botJobId(job));
    expect(botJobId({ ...job, enteredAt: '2026-12-22T10:00:00.124Z' })).not.toBe(botJobId(job));
  });
  it('carries ids only', () => {
    expect(botEnterSchema.safeParse(job).success).toBe(true);
    expect(botEnterSchema.safeParse({ ...job, text: 'oi' }).success).toBe(false);
  });
});

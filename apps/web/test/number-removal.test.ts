import { describe, expect, it } from 'vitest';
import { removedLines, stoppedLines } from '../lib/number-removal';
import { en, pt } from './tr';

// 128-remove-number criterion 14: what the dialog says goes, and what stops.

describe('removing a number', () => {
  it('counts what goes and leaves out what there is none of', () => {
    const counts = { conversations: 1284, open: 37, messages: 48210, files: 1 };
    expect(removedLines(pt, counts)).toEqual([
      '1.284 conversas (37 em aberto)',
      '48.210 mensagens',
      '1 arquivo',
    ]);
    expect(removedLines(en, { conversations: 1, open: 0, messages: 2, files: 0 })).toEqual([
      '1 conversation',
      '2 messages',
    ]);
    expect(removedLines(en, { conversations: 0, open: 0, messages: 0, files: 0 })).toEqual([]);
  });

  it('names what stops', () => {
    const none = { bot: null, department: null, webhooks: [], store: false };
    expect(stoppedLines(en, none)).toEqual([]);
    expect(
      stoppedLines(en, {
        bot: 'Greeter',
        department: 'Sales',
        webhooks: [{ name: 'Paid', flow: 'After sale' }],
        store: true,
      }),
    ).toEqual([
      'The bot Greeter on this number',
      'Conversations from this number reaching the department Sales',
      'The webhook Paid, of the flow After sale',
      'Store messages, until you choose another WhatsApp number',
    ]);
  });
});

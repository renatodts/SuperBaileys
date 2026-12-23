import { expect, test } from 'vitest';
import { botAreas } from '../lib/bot-areas';
import { pt } from './tr';

test('a category of Bots leads to its first tab', () => {
  expect(Object.fromEntries(botAreas(pt).map((a) => [a.id, a.href]))).toEqual({
    flows: '/bots',
    ai: '/bots/ai',
    integrations: '/bots/mcp',
    reports: '/bots/reports',
  });
});

import { expect, test } from 'vitest';
import { botAreas } from '../lib/bot-areas';
import { pt } from './tr';

test('a category of Bots leads to the first tab the person may open', () => {
  const places = (isMaster: boolean) =>
    Object.fromEntries(botAreas(pt, { isMaster }).map((a) => [a.id, a.href]));
  expect(places(true)).toEqual({
    flows: '/bots',
    ai: '/bots/ai',
    integrations: '/bots/connections',
    reports: '/bots/reports',
  });
  // the AI connections belong to the agency
  expect(places(false).integrations).toBe('/bots/mcp');
  const tabs = (isMaster: boolean) =>
    botAreas(pt, { isMaster }).flatMap((a) => a.tabs.map((t) => t.id));
  expect(tabs(true)).toContain('connections');
  expect(tabs(false)).not.toContain('connections');
  expect(tabs(false)).toContain('tools');
});

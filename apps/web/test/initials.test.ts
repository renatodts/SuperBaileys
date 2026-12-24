import { expect, test } from 'vitest';
import { initials } from '../lib/initials';

test.each([
  ['Sofia Marshall', 'SM'],
  ['Ana', 'AN'],
  ['Spring market 🌿', 'SM'],
  ['🇧🇷 Ana', '🇧🇷A'],
  ['', ''],
])('%s', (name, letters) => {
  expect(initials(name)).toBe(letters);
});

import { expect, it } from 'vitest';
import { lineParts, UNKNOWN_VERSION } from '../lib/version';

// 107-version-notice criteria 8, 10 to 12: what the line at the end of Platform says.

const v = { ...UNKNOWN_VERSION, current: 'v1.1.0', checked: true };
const latest = { tag: 'v1.1.0', url: 'https://example.com' };

it('says only what is known, and that it could not check', () => {
  expect(lineParts({ ...v, latest, upToDate: true })).toEqual(['installed', 'upToDate', 'notes']);
  expect(lineParts({ ...v, current: 'dev-1a2b3c4', latest })).toEqual(['installed', 'latest']);
  expect(lineParts({ ...v, current: null, latest })).toEqual(['latest']);
  expect(lineParts(v)).toEqual(['installed']);
  // a failed lookup keeps the version it knew (review finding 1)
  expect(lineParts({ ...v, latest, checked: false })).toEqual(['installed', 'latest', 'failed']);
  expect(lineParts({ ...v, latest, update: true })).toEqual([]);
});

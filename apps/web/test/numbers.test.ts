import { describe, expect, it } from 'vitest';
import { numbersOf } from '../lib/numbers';
import type { NumberItem } from '../lib/types';

const number = (id: string, workspace: string) =>
  ({ id, workspace: { id: workspace, name: workspace } }) as NumberItem;

describe('Devices, one workspace at a time (130-devices-workspace)', () => {
  const a = number('1', 'a');
  const b = number('2', 'b');

  it('parts the numbers of the workspace from those of the others', () => {
    expect(numbersOf([a, b], 'b')).toEqual({ here: [b], elsewhere: [a] });
    expect(numbersOf([a], 'b')).toEqual({ here: [], elsewhere: [a] });
  });

  it('is loading, never empty, until both the list and the workspace are known', () => {
    expect(numbersOf(null, 'a').here).toBeNull();
    expect(numbersOf([a], '')).toEqual({ here: null, elsewhere: [] });
  });
});

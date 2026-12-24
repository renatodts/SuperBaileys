import { describe, expect, it } from 'vitest';
import { pickWorkspace, readChoice, workspaceKey, writeChoice } from '../lib/workspace-choice';

// 48-screen-layout criteria 11, 12.

const other = { id: 'outra' };
const roma = { id: 'roma' };
const romaDefault = { id: 'roma', isDefault: true };

describe('pickWorkspace (criterion 11)', () => {
  it('takes the remembered workspace when it is in the list', () => {
    expect(pickWorkspace([other, roma], { remembered: 'roma' })).toBe('roma');
  });
  it('takes the link before the remembered one', () => {
    expect(pickWorkspace([other, roma], { wanted: 'outra', remembered: 'roma' })).toBe('outra');
  });
  it('ignores a link or a remembered id that is not in the list', () => {
    expect(pickWorkspace([other, romaDefault], { wanted: 'gone', remembered: 'gone' })).toBe(
      'roma',
    );
  });
  it('falls back to the default workspace, then to the first', () => {
    expect(pickWorkspace([other, romaDefault])).toBe('roma');
    expect(pickWorkspace([other, roma])).toBe('outra');
    expect(pickWorkspace([])).toBe('');
  });
});

describe('readChoice / writeChoice (criterion 12)', () => {
  it('keeps one choice per user', () => {
    const m = new Map<string, string>();
    const store = {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
    };
    writeChoice(store, 'u1', 'roma');
    expect(m.get(workspaceKey('u1'))).toBe('roma');
    expect(readChoice(store, 'u1')).toBe('roma');
    expect(readChoice(store, 'u2')).toBeNull();
  });
  it('falls back without an error when storage throws', () => {
    const store = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(readChoice(store, 'u1')).toBeNull();
    expect(() => writeChoice(store, 'u1', 'roma')).not.toThrow();
    expect(readChoice(null, 'u1')).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { parseBudget, parseMaxTokens, parseTemperature } from '../lib/ai';
import { pt } from './tr';

// 13-ai-agents review fix: typed fields are never silently turned into another value.
describe('AI form fields (criteria 18, 33)', () => {
  it('reads a temperature, blank as none, and refuses text', () => {
    expect(parseTemperature(pt, '')).toEqual({ ok: true, value: null });
    expect(parseTemperature(pt, ' 0,07 ')).toEqual({ ok: true, value: 0.07 });
    expect(parseTemperature(pt, '1.1')).toEqual({ ok: true, value: 1.1 });
    expect(parseTemperature(pt, 'abc')).toEqual({ ok: false });
    expect(parseTemperature(pt, '1,2,3')).toEqual({ ok: false });
  });

  it('refuses a blank or non-numeric maximum of tokens', () => {
    expect(parseMaxTokens(pt, '2000')).toBe(2000);
    expect(parseMaxTokens(pt, '2.000')).toBe(2000);
    expect(parseMaxTokens(pt, '')).toBeUndefined();
    expect(parseMaxTokens(pt, 'mil')).toBeUndefined();
  });

  it('never turns a cleared or odd budget into 0 or another number', () => {
    expect(parseBudget(pt, '2.000.000')).toBe(2_000_000);
    expect(parseBudget(pt, '0')).toBe(0);
    expect(parseBudget(pt, '')).toBeUndefined();
    expect(parseBudget(pt, '-5')).toBeUndefined();
    expect(parseBudget(pt, '1,5')).toBeUndefined();
  });
});

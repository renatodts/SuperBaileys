import { describe, expect, it } from 'vitest';
import { parseBudget, parseMaxTokens, parseTemperature } from '../lib/ai';

// 13-ai-agents review fix: typed fields are never silently turned into another value.
describe('AI form fields (criteria 18, 33)', () => {
  it('reads a temperature, blank as none, and refuses text', () => {
    expect(parseTemperature('')).toEqual({ ok: true, value: null });
    expect(parseTemperature(' 0,07 ')).toEqual({ ok: true, value: 0.07 });
    expect(parseTemperature('1.1')).toEqual({ ok: true, value: 1.1 });
    expect(parseTemperature('abc')).toEqual({ ok: false });
    expect(parseTemperature('1,2,3')).toEqual({ ok: false });
  });

  it('refuses a blank or non-numeric maximum of tokens', () => {
    expect(parseMaxTokens('2000')).toBe(2000);
    expect(parseMaxTokens('2.000')).toBe(2000);
    expect(parseMaxTokens('')).toBeUndefined();
    expect(parseMaxTokens('mil')).toBeUndefined();
  });

  it('never turns a cleared or odd budget into 0 or another number', () => {
    expect(parseBudget('2.000.000')).toBe(2_000_000);
    expect(parseBudget('0')).toBe(0);
    expect(parseBudget('')).toBeUndefined();
    expect(parseBudget('-5')).toBeUndefined();
    expect(parseBudget('1,5')).toBeUndefined();
  });
});

import { describe, expect, it } from 'vitest';
import {
  connectionActive,
  connectionUse,
  forceTool,
  keyProblem,
  parseBudget,
  parseMaxTokens,
  parseTemperature,
  toolState,
  type UsageRow,
  usageShown,
} from '../lib/ai';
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

describe('a connection on its card (121-ai-connections-layout)', () => {
  it('is active when a workspace that works may use it, or when Personal has none to give it to', () => {
    const x = [{ id: 'x', name: 'X' }];
    expect(connectionActive({ workspaceIds: ['x'] }, x, true)).toBe(true);
    // only an archived workspace has it
    expect(connectionActive({ workspaceIds: ['old'] }, x, true)).toBe(false);
    expect(connectionActive({ workspaceIds: [] }, [], true)).toBe(true);
    expect(connectionActive({ workspaceIds: [] }, [], false)).toBe(false);
  });

  it('shows in Personal the use of its workspace alone, and none while it is archived', () => {
    const rows = [{ workspaceId: 'x' }, { workspaceId: 'old' }] as UsageRow[];
    expect(usageShown(rows, true, undefined)).toHaveLength(2);
    expect(usageShown(rows, false, 'x')).toEqual([rows[0]]);
    expect(usageShown(rows, false, undefined)).toEqual([]);
  });

  it('says who uses it, and complains of a missing key only where one is needed', () => {
    expect(connectionUse(pt, { agents: 0, transcriptions: 0 })).toBe('Ainda sem uso');
    expect(connectionUse(pt, { agents: 0, transcriptions: 1 })).toBe(
      'Usada na transcrição de áudio',
    );
    expect(connectionUse(pt, { agents: 2, transcriptions: 1 })).toBe(
      'Usada por 2 agentes e na transcrição de áudio',
    );
    expect(keyProblem(pt, { preset: 'openai', keyState: 'none' })).toBe('Sem chave');
    expect(keyProblem(pt, { preset: 'litellm', keyState: 'none' })).toBeNull();
    expect(keyProblem(pt, { preset: 'litellm', keyState: 'unreadable' })).not.toBeNull();
  });
});

describe('a tool of the agent and the global default (96-global-tool-defaults criterion 7)', () => {
  it('follows it, is forced with the same or another value, and goes back', () => {
    const tool = { id: 'calculator', globalOn: true };
    const none = { tools: [], toolsOff: [] };
    expect(toolState(none, tool)).toEqual({ on: true, follows: true });
    const on = forceTool(none, 'calculator', true);
    expect(toolState(on, { ...tool, globalOn: false })).toEqual({ on: true, follows: false });
    const off = forceTool(on, 'calculator', false);
    expect(off).toEqual({ tools: [], toolsOff: ['calculator'] });
    expect(toolState(off, tool)).toEqual({ on: false, follows: false });
    expect(forceTool(off, 'calculator', null)).toEqual(none);
  });
});

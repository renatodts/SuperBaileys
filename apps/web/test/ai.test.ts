import { describe, expect, it } from 'vitest';
import {
  aiErrorText,
  connectionActive,
  connectionUse,
  forceTool,
  keyProblem,
  limitReached,
  parseBudget,
  parseMaxTokens,
  parseTemperature,
  presetAddress,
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
    expect(connectionUse(pt, { agents: 0, transcriptions: 0, searches: 0 })).toBe(
      'Nenhum agente usa ainda',
    );
    expect(connectionUse(pt, { agents: 0, transcriptions: 1, searches: 0 })).toBe(
      'Usada na transcrição de áudio',
    );
    expect(connectionUse(pt, { agents: 2, transcriptions: 1, searches: 0 })).toBe(
      'Usada por 2 agentes e na transcrição de áudio',
    );
    expect(keyProblem(pt, { preset: 'openai', keyState: 'none' })).toBe('Sem chave');
    expect(keyProblem(pt, { preset: 'litellm', keyState: 'none' })).toBeNull();
    expect(keyProblem(pt, { preset: 'litellm', keyState: 'unreadable' })).not.toBeNull();
  });
});

describe('a connection of a workspace (131-workspace-ai-connections)', () => {
  it('starts with no internal address, and is told to use a public one (criterion 16)', () => {
    const litellm = { id: 'litellm', label: 'LiteLLM', baseUrl: 'http://litellm:4000/v1' };
    const groq = { id: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1' };
    expect(presetAddress(litellm, true)).toBe('');
    expect(presetAddress(litellm, false)).toBe(litellm.baseUrl);
    expect(presetAddress(groq, true)).toBe(groq.baseUrl);
    expect(aiErrorText(pt, 'blocked_url', {}, 'own')).toContain('endereço público');
    expect(aiErrorText(pt, 'blocked_url', {}, 'connection')).not.toContain('endereço público');
    expect(aiErrorText(pt, 'limit_reached', { max: 20 }, 'own')).toContain('20');
  });

  it('stops when the tokens or the audio of the month are used up (criterion 18)', () => {
    const row = {
      connectionId: 'c',
      promptTokens: 60,
      completionTokens: 40,
      budget: 100,
      audioSeconds: 0,
      audioLimitMinutes: 0,
    } as UsageRow;
    expect(limitReached([row], 'c')).toBe(true);
    expect(limitReached([row], 'other')).toBe(false);
    expect(limitReached([{ ...row, budget: 101 }], 'c')).toBe(false);
    expect(
      limitReached([{ ...row, budget: null, audioSeconds: 60, audioLimitMinutes: 1 }], 'c'),
    ).toBe(true);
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

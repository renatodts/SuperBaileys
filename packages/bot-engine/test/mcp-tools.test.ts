import { describe, expect, it } from 'vitest';
import {
  ERR_MCP_MAYBE_DONE,
  ERR_MCP_UNREACHABLE,
  mcpArgs,
  mcpCallKey,
  mcpFailureText,
  mcpLabel,
  mcpModelName,
  mcpRepeatText,
  mcpResultText,
  mcpSpec,
} from '../src/mcp-tools.js';
import { createToolExecutor, ERR_ARGS, ERR_UNAVAILABLE } from '../src/tools.js';

// 35-mcp-servers door 3 and criteria 13-16c: model names, specs, labels and texts.

const ID = '1a2b3c4d-0000-4000-8000-000000000000';

describe('MCP model names (door 3)', () => {
  it('prefixes the server key and keeps only safe characters', () => {
    expect(mcpModelName(ID, false, 'consultar estoque.v2')).toBe('mcp_1a2b3c_consultar_estoque_v2');
    expect(mcpModelName(ID, true, 'x')).toBe('mcp_g1a2b3c_x');
  });
  it('refuses a name over 64 characters (11)', () => {
    expect(mcpModelName(ID, false, 'a'.repeat(53))).toBe(`mcp_1a2b3c_${'a'.repeat(53)}`);
    expect(mcpModelName(ID, false, 'a'.repeat(54))).toBeNull();
  });
});

describe('MCP specs and labels (13, 19)', () => {
  it('drops a top-level $schema and names the server', () => {
    const spec = mcpSpec('mcp_1a2b3c_x', 'Estoque', {
      name: 'x',
      title: null,
      description: 'Consulta.',
      inputSchema: { $schema: 'https://json-schema.org', type: 'object', properties: {} },
      readOnly: true,
    });
    expect(spec).toEqual({
      name: 'mcp_1a2b3c_x',
      description: '[MCP Estoque] Consulta.',
      parameters: { type: 'object', properties: {} },
    });
  });
  it('labels with the title, cut to 60', () => {
    expect(mcpLabel('Estoque', { name: 'x', title: 'Consultar' })).toBe('MCP Estoque: Consultar');
    expect(mcpLabel('E'.repeat(80), { name: 'x', title: null }).length).toBeLessThanOrEqual(60);
  });
});

describe('MCP call texts (15, 16b, 16c)', () => {
  it('keys the same arguments in any order the same', () => {
    expect(mcpCallKey(ID, 'r', { a: 1, b: { c: 2, d: 3 } })).toBe(
      mcpCallKey(ID, 'r', { b: { d: 3, c: 2 }, a: 1 }),
    );
    expect(mcpCallKey(ID, 'r', { a: 1 })).not.toBe(mcpCallKey(ID, 'r', { a: 2 }));
  });
  it('answers a repeat with the saved result or "I don\'t know if it finished"', () => {
    expect(mcpRepeatText({ status: 'ok', result: 'reservado' })).toBe(
      'erro: esta chamada já foi feita nesta conversa; resultado: reservado',
    );
    expect(mcpRepeatText({ status: 'started' })).toContain('não sei se terminou');
  });
  it('maps results and failures', () => {
    expect(mcpResultText({ text: 'ok', isError: false })).toBe('ok');
    expect(mcpResultText({ text: 'sem ERP', isError: true })).toBe('erro: sem ERP');
    expect(mcpFailureText('mcp_rpc', 'x'.repeat(400), true)).toBe(
      `erro: o servidor MCP respondeu: ${'x'.repeat(299)}…`,
    );
    expect(mcpFailureText('mcp_timeout', undefined, true)).toBe(ERR_MCP_MAYBE_DONE);
    expect(mcpFailureText('mcp_timeout', undefined, false)).toBe(ERR_MCP_UNREACHABLE);
    expect(mcpFailureText('blocked_url', undefined, true)).toBe(ERR_MCP_UNREACHABLE);
  });
  it('takes only a JSON object as arguments', () => {
    expect(mcpArgs('{"a":[1]}')).toEqual({ a: [1] });
    expect(mcpArgs('[1]')).toBeNull();
    expect(mcpArgs('nope')).toBeNull();
  });
});

describe('the executor and MCP names (14, 15)', () => {
  const base = {
    skills: [],
    timeZone: 'America/Sao_Paulo',
    now: () => new Date(),
    crm: async () => ({ content: '', ok: true }),
    readPage: async () => ({ content: '', ok: true }),
    search: async () => ({ content: '', ok: true }),
  };
  const call = (name: string, args: string) => ({
    id: 'c',
    type: 'function' as const,
    function: { name, arguments: args },
  });
  it('refuses a name not offered, bad arguments, and passes JSON through', async () => {
    const seen: unknown[] = [];
    const exec = createToolExecutor({
      ...base,
      offered: new Set(['mcp_1a2b3c_x']),
      mcp: async (_n, args) => {
        seen.push(args);
        return { content: 'feito', ok: true };
      },
    });
    expect((await exec(call('mcp_ffffff_x', '{}'))).content).toBe(ERR_UNAVAILABLE);
    expect((await exec(call('mcp_1a2b3c_x', '"s"'))).content).toBe(ERR_ARGS);
    expect((await exec(call('mcp_1a2b3c_x', '{"n":2,"l":[1]}'))).content).toBe('feito');
    expect(seen).toEqual([{ n: 2, l: [1] }]);
  });
});

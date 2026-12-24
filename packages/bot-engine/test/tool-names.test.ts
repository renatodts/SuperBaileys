import { describe, expect, it } from 'vitest';
import {
  type AiStep,
  builderDraftSchema,
  currentArgs,
  currentCall,
  currentToolId,
  currentToolIds,
  isToolId,
  readAiAnswer,
  routeTools,
  storedToolId,
  TOOL_IDS,
} from '../src/index.js';

// 95-english-terms: the names tools had before are still read, and still kept at rest.

const call = (name: string, args: unknown) => ({
  id: '1',
  function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
});
const read = (c: ReturnType<typeof call>) => ({
  name: c.function.name,
  args: JSON.parse(c.function.arguments) as unknown,
});

describe('tool names (criteria 2-8)', () => {
  it('every stored tool comes back as itself, those of before AD-115 by another name at rest', () => {
    const old = TOOL_IDS.map(storedToolId);
    expect(new Set(old).size).toBe(TOOL_IDS.length);
    // made after it, so no version knows another name of it
    expect(old.filter(isToolId)).toEqual(['search_products']);
    expect(old.map(currentToolId)).toEqual([...TOOL_IDS]);
    expect(TOOL_IDS.map(currentToolId)).toEqual([...TOOL_IDS]);
  });

  it('a list with both names of a tool has it once; what is no tool stays', () => {
    expect(currentToolIds(['ler_pagina', 'calculator', 'read_page', 'toString', 'x'])).toEqual([
      'calculator',
      'read_page',
      'toString',
      'x',
    ]);
    // a list that repeats a tool by one name is still refused where lists are validated
    expect(currentToolIds(['ler_pagina', 'ler_pagina'])).toEqual(['read_page', 'read_page']);
  });

  it('an old call runs as the new tool; a name given twice keeps the new one', () => {
    expect(read(currentCall(call('salvar_campo', { campo: 'CPF', valor: '1' })))).toEqual({
      name: 'save_field',
      args: { field: 'CPF', value: '1' },
    });
    expect(read(currentCall(call('route_atendente', { resumo: 'quer trocar' })))).toEqual({
      name: 'hand_off',
      args: { Summary: 'quer trocar' },
    });
    // the tool by its new name, the arguments as the agent's instructions cite them
    expect(read(currentCall(call('hand_off', { resumo: 'quer trocar' })))).toEqual({
      name: 'hand_off',
      args: { Summary: 'quer trocar' },
    });
    expect(read(currentCall(call('carregar_skill', { nome: 'Frete' })))).toEqual({
      name: 'load_skill',
      args: { name: 'Frete' },
    });
    expect(currentCall(call('registrar_negocio', {})).function.name).toBe('register_deal');
    expect(currentArgs({ titulo: 'a', title: 'b', campo_cep: '1' })).toEqual({
      title: 'b',
      field_cep: '1',
    });
    expect(currentCall(call('ler_contato', 'not json')).function.arguments).toBe('not json');
  });

  it('the arguments of a route and of an MCP tool are never touched', () => {
    for (const name of ['route_pedido', 'mcp_a1b2c3_criar']) {
      const c = call(name, { resumo: 'a', valor: 'b', campo_x: 'c' });
      expect(currentCall(c)).toBe(c);
    }
  });

  it('a route keeps its own fields named summary and resumo beside the summary', () => {
    const step: AiStep = {
      type: 'ai',
      agentId: '00000000-0000-4000-8000-000000000001',
      goal: 'x',
      routes: [
        {
          name: 'attendant',
          when: 'x',
          fields: [{ name: 'summary' }, { name: 'resumo' }],
          next: 'end',
        },
      ],
    };
    expect(routeTools(step).map((t) => t.name)).toEqual(['route_attendant', 'hand_off']);
    const answer = call('route_attendant', { summary: 'a', resumo: 'b', Summary: 'c' });
    expect(readAiAnswer(step, { text: '', toolCalls: [currentCall(answer)] })).toMatchObject({
      vars: { summary: 'a', resumo: 'b' },
      summary: 'c',
    });
  });

  it('a draft a panel held from before is read by the names of now', () => {
    const draft = builderDraftSchema.parse({
      v: 1,
      items: [
        {
          kind: 'agent',
          alias: 'novo:lia',
          id: '00000000-0000-4000-8000-000000000001',
          isNew: true,
          base: null,
          patch: { name: 'Lia', tools: ['calculadora', 'read_page'] },
        },
      ],
      summary: '',
      missing: [],
    });
    expect(draft.items[0]).toMatchObject({
      alias: 'new:lia',
      patch: { tools: ['calculator', 'read_page'] },
    });
  });
});

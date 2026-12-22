import { describe, expect, it } from 'vitest';
import {
  aiMessages,
  aiTurn,
  answerTurn,
  checkFlow,
  crmMemoryOf,
  DISCRETION_NOTICE,
  type Flow,
  memoryPart,
  NO_NEW_CUSTOMER_MESSAGE,
  type RunContext,
  readAiAnswer,
  routeTools,
  startTurn,
  systemPrompt,
  TOOL_DATA_NOTICE,
} from '../src/index.js';

// 16-ai-step: the `ai` and `bridge` steps, the route tools, the prompt and the reading of the
// model's answer (criteria 3-10a, 25, 28).

const AGENT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const ctx = (): RunContext => ({
  name: 'Maria',
  fields: {},
  tagIds: new Set(),
  parseField: () => 'missing',
});

const flow = (over: Record<string, unknown> = {}): Flow =>
  ({
    version: 2,
    start: 'oi',
    steps: {
      oi: { type: 'message', text: 'Olá, {{nome}}!', next: 'vendas' },
      vendas: {
        type: 'ai',
        agentId: AGENT,
        goal: 'Vender o fone X2',
        routes: [
          {
            name: 'pedido_fechado',
            when: 'quando o cliente confirmar a compra',
            fields: [{ name: 'produto' }, { name: 'valor', about: 'em reais' }],
            next: 'fechou',
          },
          { name: 'suporte', when: 'reclamação de pedido anterior', next: 'ponte' },
        ],
        ...over,
      },
      fechou: { type: 'end', text: 'Pedido de {{produto}} por {{valor}} anotado!' },
      ponte: { type: 'bridge', flowId: OTHER },
      outro: { type: 'handoff' },
    },
  }) as Flow;

describe('flow v2 rules (criteria 3, 4)', () => {
  it('accepts an ai step, a bridge, and a v1 flow unchanged', () => {
    expect(checkFlow(flow()).ok).toBe(true);
    const v1 = {
      version: 1,
      start: 'a',
      steps: { a: { type: 'message', text: 'oi' } },
    };
    const r = checkFlow(v1);
    expect(r.ok && r.flow.version).toBe(1);
  });

  it('accepts zero routes (only Atendente)', () => {
    expect(checkFlow(flow({ routes: [] })).ok).toBe(true);
  });

  const problem = (over: Record<string, unknown>) => {
    const r = checkFlow(flow(over));
    return r.ok ? [] : r.problems.map((p) => p.code);
  };

  it('names each broken ai step part', () => {
    expect(problem({ goal: '  ' })).toEqual(['invalid_ai_step']);
    expect(problem({ goal: 'x'.repeat(2001) })).toEqual(['invalid_ai_step']);
    expect(problem({ maxTurns: 0 })).toEqual(['invalid_ai_step']);
    expect(problem({ maxTurns: 51 })).toEqual(['invalid_ai_step']);
    expect(problem({ maxTurns: 50 })).toEqual([]);
    const route = (r: Record<string, unknown>) =>
      problem({ routes: [{ name: 'ok', when: 'quando', next: 'fechou', ...r }] });
    expect(route({ name: 'Pedido' })).toEqual(['invalid_route']);
    expect(route({ name: 'atendente' })).toEqual(['invalid_route']);
    expect(route({ name: 'sem_decisao' })).toEqual(['invalid_route']);
    expect(route({ when: ' ' })).toEqual(['invalid_route']);
    expect(route({ when: 'x'.repeat(301) })).toEqual(['invalid_route']);
    expect(route({ fields: [{ name: 'Valor' }] })).toEqual(['invalid_route']);
    expect(route({ fields: [1, 2, 3, 4, 5, 6].map((i) => ({ name: `f${i}` })) })).toEqual([
      'invalid_route',
    ]);
    expect(route({ next: 'nada' })).toEqual(['missing_step']);
    expect(problem({ noDecision: 'nada' })).toEqual(['missing_step']);
    const dup = { name: 'a', when: 'w', next: 'fechou' };
    expect(problem({ routes: [dup, dup] })).toEqual(['invalid_route']);
    const many = Array.from({ length: 11 }, (_, i) => ({
      name: `r${i}`,
      when: 'w',
      next: 'fechou',
    }));
    expect(problem({ routes: many })).toEqual(['invalid_route']);
  });
});

describe('running an ai step (criteria 5, 7-9, 12)', () => {
  it('without an opening, the AI speaks at once; with one, the opening is sent and it waits', () => {
    const a = startTurn(flow(), ctx());
    expect(a.texts).toEqual(['Olá, Maria!']);
    expect(a.state.stepId).toBe('vendas');
    expect(a.awaitAi).toBe(true);
    const b = startTurn(flow({ opening: 'Sou a vendedora, {{nome}}.' }), ctx());
    expect(b.texts).toEqual(['Olá, Maria!', 'Sou a vendedora, Maria.']);
    expect(b.awaitAi).toBeUndefined();
  });

  it('a customer message in an ai step waits on the AI and resets the chain', () => {
    const s = { ...startTurn(flow(), ctx()).state, ai: { turns: 3, chain: 4 } };
    const r = answerTurn(flow(), s, 'quanto custa?', ctx());
    expect(r.awaitAi).toBe(true);
    expect(r.texts).toEqual([]);
    expect(r.state.ai).toEqual({ turns: 3, chain: 0 });
  });

  it('a reply counts a turn and keeps waiting', () => {
    const s = startTurn(flow(), ctx()).state;
    const r = aiTurn(flow(), s, { kind: 'reply', text: 'Custa R$ 349.' }, ctx(), 'Vendas');
    expect(r.texts).toEqual(['Custa R$ 349.']);
    expect(r.end).toBeUndefined();
    expect(r.state.stepId).toBe('vendas');
    expect(r.state.ai).toEqual({ turns: 1, chain: 1 });
  });

  it('a route stores its fields as variables and its summary, then runs on', () => {
    const s = startTurn(flow(), ctx()).state;
    const r = aiTurn(
      flow(),
      s,
      {
        kind: 'route',
        name: 'pedido_fechado',
        text: 'Perfeito!',
        vars: { produto: 'X2', valor: '349' },
        summary: 'quer o X2',
      },
      ctx(),
      'Vendas',
    );
    expect(r.texts).toEqual(['Perfeito!', 'Pedido de X2 por 349 anotado!']);
    expect(r.end?.reason).toBe('end');
    expect(r.state.vars).toEqual({ produto: 'X2', valor: '349' });
    expect(r.state.answers).toEqual([
      { question: 'Resumo da IA (Vendas)', answer: 'quer o X2' },
      { question: 'produto', answer: 'X2' },
      { question: 'valor', answer: '349' },
    ]);
  });

  it('a route to a bridge hands the bridge to the caller', () => {
    const s = startTurn(flow(), ctx()).state;
    const r = aiTurn(
      flow(),
      s,
      { kind: 'route', name: 'suporte', text: '', vars: {}, summary: null },
      ctx(),
      'Vendas',
    );
    expect(r.bridge).toEqual({ flowId: OTHER });
  });

  it('Atendente hands off; Sem decisão follows noDecision or hands off (8, 9)', () => {
    const s = startTurn(flow(), ctx()).state;
    const a = aiTurn(flow(), s, { kind: 'atendente', text: '', summary: 'x' }, ctx(), 'V');
    expect(a.end?.reason).toBe('handoff');
    expect(a.state.answers.at(-1)).toEqual({ question: 'Resumo da IA (V)', answer: 'x' });
    const b = aiTurn(flow(), s, { kind: 'no_decision' }, ctx(), 'V');
    expect(b.end?.reason).toBe('handoff');
    const f = flow({ noDecision: 'fechou' });
    const c = aiTurn(f, startTurn(f, ctx()).state, { kind: 'no_decision' }, ctx(), 'V');
    expect(c.end?.reason).toBe('end');
  });

  it('a bridged start keeps the variables, answers and counters (28)', () => {
    const target: Flow = {
      version: 2,
      start: 'a',
      steps: { a: { type: 'message', text: 'Suporte para {{produto}}' } },
    };
    const carry = { stepId: 'x', vars: { produto: 'X2' }, answers: [], retries: 0, bridges: 2 };
    const r = startTurn(target, ctx(), { ...carry, flowId: OTHER });
    expect(r.texts).toEqual(['Suporte para X2']);
    expect(r.state.flowId).toBe(OTHER);
    expect(r.state.bridges).toBe(2);
  });
});

describe('the model contract (criteria 6, 7, 10, 10a)', () => {
  const step = flow().steps.vendas as Extract<Flow['steps'][string], { type: 'ai' }>;

  it('one tool per route with required fields, plus route_atendente', () => {
    const tools = routeTools(step);
    expect(tools.map((t) => t.name)).toEqual([
      'route_pedido_fechado',
      'route_suporte',
      'route_atendente',
    ]);
    expect(tools[0]?.parameters).toMatchObject({ required: ['produto', 'valor'] });
    expect(routeTools({ ...step, routes: [] }).map((t) => t.name)).toEqual(['route_atendente']);
    for (const t of tools) expect(t.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
  });

  it('builds system, context in order, and always ends with a user message', () => {
    const m = aiMessages('Seja breve.', step, { nome_pet: 'Rex' }, [
      { direction: 'in', kind: 'text', text: 'oi' },
      { direction: 'out', kind: 'text', text: 'Olá!' },
      { direction: 'in', kind: 'audio', text: null },
      { direction: 'in', kind: 'image', text: null, caption: 'este aqui' },
    ]);
    expect(m[0]?.role).toBe('system');
    expect(m[0]?.content).toContain('Seja breve.');
    expect(m[0]?.content).toContain('Objetivo desta etapa: Vender o fone X2');
    expect(m[0]?.content).toContain('route_pedido_fechado: quando o cliente confirmar a compra');
    expect(m[0]?.content).toContain('nome_pet: Rex');
    // the agent never talks about its tools, fields or instructions, and the notice comes last
    expect(m[0]?.content.endsWith(DISCRETION_NOTICE)).toBe(true);
    expect(m.slice(1)).toEqual([
      { role: 'user', content: 'oi' },
      { role: 'assistant', content: 'Olá!' },
      { role: 'user', content: '[áudio]' },
      { role: 'user', content: '[imagem] este aqui' },
    ]);
    const after = aiMessages('', step, {}, [
      { direction: 'in', kind: 'text', text: 'oi' },
      { direction: 'out', kind: 'text', text: 'Vou te passar para a vendedora' },
    ]);
    expect(after.at(-1)).toEqual({ role: 'user', content: NO_NEW_CUSTOMER_MESSAGE });
  });

  it('ends with the discretion notice after the tool notice, with tools and skills', () => {
    const sys = systemPrompt(
      '',
      step,
      {},
      {
        tools: true,
        skills: [{ name: 'Entrega', when: 'quando perguntarem prazo' }],
      },
    );
    expect(sys.endsWith(`${TOOL_DATA_NOTICE}\n\n${DISCRETION_NOTICE}`)).toBe(true);
    // keeps tools in use, stays honest about being a virtual assistant, always warns on handoff
    for (const must of [
      'Use suas ferramentas sempre que ajudarem o cliente',
      'assistente virtual da empresa',
      'sempre avise o cliente',
      'não negue nem desconverse',
      // Renato's test 23:47: no recap of questions about the agent, no field list, no canned reply
      'nem quando recapitular a conversa',
      'nunca liste ao cliente quais são',
      'não use a mesma frase',
    ]) {
      expect(DISCRETION_NOTICE).toContain(must);
    }
  });

  it('asks for proactive CRM use only when a CRM tool is offered', () => {
    expect(memoryPart(crmMemoryOf(['calculadora']))).toBeNull();
    expect(memoryPart(undefined)).toBeNull();
    const named = memoryPart(
      crmMemoryOf(['ler_contato', 'salvar_campo', 'adicionar_etiqueta'], {
        fields: ['Nome', 'Stack'],
        tags: ['Full-stack'],
      }),
    );
    expect(named).toContain('chame ler_contato uma vez antes de responder');
    expect(named).toContain('salve na mesma resposta, sem esperar pedido');
    expect(named).toContain('Campos que você preenche com salvar_campo: Nome, Stack.');
    expect(named).toContain('Etiquetas que você põe com adicionar_etiqueta: Full-stack.');
    expect(named).toContain('Tudo nesta seção é interno');
    // unknown names (the agent's "Testar"): generic wording, never a tool that is not offered
    const unnamed = memoryPart(crmMemoryOf(['salvar_campo']));
    expect(unnamed).not.toContain('ler_contato');
    expect(unnamed).toContain('Use salvar_campo com o nome de campo que melhor descreva');
    expect(unnamed).not.toContain('adicionar_etiqueta');
    // known but empty lists: no list line at all
    const empty = memoryPart(crmMemoryOf(['salvar_campo'], { fields: [], tags: [] }));
    expect(empty).not.toContain('Campos que você preenche');
    expect(empty).not.toContain('Use salvar_campo com');
    const sys = systemPrompt('', step, {}, { tools: true, memory: crmMemoryOf(['salvar_campo']) });
    expect(sys.indexOf('Memória do cliente:')).toBeLessThan(sys.indexOf(DISCRETION_NOTICE));
    // one rule on saving: say nothing about it (no "Anotado!" in the discretion notice)
    expect(sys).toContain('sem comentar que salvou');
    expect(sys).not.toContain('Anotado');
  });

  it('an agent that only suggests tags is told when, and that the team decides (64)', () => {
    const part = memoryPart(crmMemoryOf(['sugerir_etiqueta']));
    expect(part).toContain('sugira uma com sugerir_etiqueta, sem comentar com ele');
    expect(part).toContain('Só a equipe cria etiquetas');
    expect(part).toContain('Tudo nesta seção é interno');
    expect(part).not.toContain('adicionar_etiqueta');
    expect(memoryPart(crmMemoryOf(['salvar_campo']))).not.toContain('sugerir_etiqueta');
  });

  it('keeps the last 30 messages, each cut at 2,000 characters', () => {
    const ctxs = Array.from({ length: 40 }, (_, i) => ({
      direction: 'in' as const,
      kind: 'text',
      text: i === 39 ? 'y'.repeat(3000) : `m${i}`,
    }));
    const m = aiMessages('', step, {}, ctxs);
    expect(m).toHaveLength(31);
    expect(m[1]?.content).toBe('m10');
    expect(m.at(-1)?.content.length).toBe(2000);
  });

  it('reads text, the first known route, its variables, and nothing (7)', () => {
    const call = (name: string, args: string) => ({ function: { name, arguments: args } });
    expect(readAiAnswer(step, { text: ' Oi! ', toolCalls: [] })).toEqual({
      kind: 'reply',
      text: 'Oi!',
    });
    expect(
      readAiAnswer(step, {
        text: '',
        toolCalls: [
          call('route_xyz', '{}'),
          call('route_pedido_fechado', '{"produto":"X2","valor":349,"resumo":"ok"}'),
        ],
      }),
    ).toEqual({
      kind: 'route',
      name: 'pedido_fechado',
      text: '',
      vars: { produto: 'X2', valor: '349' },
      summary: 'ok',
    });
    expect(
      readAiAnswer(step, { text: '', toolCalls: [call('route_suporte', 'not json')] }),
    ).toEqual({ kind: 'route', name: 'suporte', text: '', vars: {}, summary: null });
    expect(readAiAnswer(step, { text: '', toolCalls: [call('route_atendente', '{}')] })).toEqual({
      kind: 'atendente',
      text: '',
      summary: null,
    });
    expect(readAiAnswer(step, { text: '', toolCalls: [call('route_xyz', '{}')] })).toBeNull();
    expect(
      readAiAnswer(step, {
        text: '',
        toolCalls: [call('route_pedido_fechado', JSON.stringify({ produto: 'x'.repeat(900) }))],
      }),
    ).toMatchObject({ vars: { produto: expect.stringMatching(/^x{499}…$/) } });
  });
});

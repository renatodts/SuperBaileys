import {
  type CrmTool,
  createToolExecutor,
  FIELD_ARG,
  resultPreview,
  type SkillRef,
  type ToolOutcome,
  toolLabel,
} from '@superbaileys/bot-engine';

// The executor of "Testar" (18-ai-tools criteria 12, 19, 34, 40, 43): the same tools as a real
// turn, but the CRM tools only describe what they would do. Nothing here writes to the CRM.

const SAMPLE_CONTACT = [
  'Nome: Cliente de teste',
  'Telefone: +55 11 90000-0000',
  'Etiquetas: (nenhuma)',
  'Campos: (nenhum)',
  'Negócios abertos: (nenhum)',
].join('\n');

/** What a CRM tool would do, without doing it (criterion 19). */
export function simulatedCrm(tool: CrmTool, args: Record<string, string>): ToolOutcome {
  if (tool === 'ler_contato') {
    return { content: SAMPLE_CONTACT, ok: true, simulated: true, args: {} };
  }
  const data = [
    ...(args.responsavel ? [`responsável ${args.responsavel}`] : []),
    ...(args.previsao ? [`previsão ${args.previsao}`] : []),
    ...Object.entries(args).flatMap(([k, v]) =>
      k.startsWith(FIELD_ARG) ? [`${k.slice(FIELD_ARG.length)} ${v}`] : [],
    ),
  ].join(', ');
  const deal = args.negocio ? ` ${args.negocio}` : '';
  const moves = args.etapa
    ? `moveria o negócio${deal} para a etapa ${args.etapa}${args.funil ? ` do funil ${args.funil}` : ''}`
    : `atualizaria o negócio${deal}`;
  const filled = data ? `, com ${data}` : '';
  const would: Record<Exclude<CrmTool, 'ler_contato'>, string> = {
    salvar_campo: `salvaria o campo ${args.campo ?? ''} = ${args.valor ?? ''}`,
    adicionar_etiqueta: `adicionaria a etiqueta ${args.etiqueta ?? ''}`,
    remover_etiqueta: `removeria a etiqueta ${args.etiqueta ?? ''}`,
    criar_negocio: `criaria o negócio ${args.titulo ?? ''}${args.valor ? ` (R$ ${args.valor})` : ''}${args.funil ? ` no funil ${args.funil}` : ''}${filled}`,
    mover_negocio: `${moves}${filled}`,
    sugerir_etiqueta: `sugeriria à equipe a etiqueta ${args.etiqueta ?? ''}`,
    nota_interna: `escreveria a nota interna "${args.texto ?? ''}"`,
  };
  return {
    content: `teste: nada foi salvo (numa conversa real: ${would[tool]})`,
    ok: true,
    simulated: true,
    args,
  };
}

export interface TestToolIo {
  readPage: (url: string) => Promise<ToolOutcome>;
  search: (query: string) => Promise<ToolOutcome & { urls?: string[] }>;
}

export function testExecutor(input: {
  offered: string[];
  skills: SkillRef[];
  timeZone: string;
  io: TestToolIo;
  /** 36-knowledge-base criterion 11: the real search, read only. */
  knowledge?: (query: string) => Promise<ToolOutcome>;
  /** 35-mcp-servers criterion 20: real read-only company tools, the rest simulated. */
  mcp?: (name: string, args: Record<string, unknown>) => Promise<ToolOutcome>;
}) {
  return createToolExecutor({
    offered: new Set(input.offered),
    skills: input.skills,
    timeZone: input.timeZone,
    now: () => new Date(),
    crm: async (tool, args) => simulatedCrm(tool, args),
    readPage: input.io.readPage,
    search: input.io.search,
    ...(input.knowledge ? { knowledge: input.knowledge } : {}),
    ...(input.mcp ? { mcp: input.mcp } : {}),
  });
}

/** The tools of a test turn as the testers show them (criterion 12). */
export function toolLines(
  tools: {
    name: string;
    ok: boolean;
    simulated: boolean;
    content: string;
    args?: Record<string, string>;
  }[],
  /** MCP model names to "MCP <server>: <tool>" (35-mcp-servers criterion 19). */
  mcpLabels: ReadonlyMap<string, string> = new Map(),
) {
  return tools.map((t) => ({
    name: t.name,
    label: mcpLabels.get(t.name) ?? toolLabel(t.name),
    ok: t.ok,
    simulated: t.simulated,
    ...(t.args ? { args: t.args } : {}),
    result: resultPreview(t.content),
  }));
}

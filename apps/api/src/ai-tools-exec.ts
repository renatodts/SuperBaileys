import {
  type CrmTool,
  type Currency,
  createToolExecutor,
  currencySymbol,
  FIELD_ARG,
  resultPreview,
  type SkillRef,
  type ToolOutcome,
  toolLabel,
  withoutCurrency,
} from '@superbaileys/bot-engine';

// The executor of "Test" (18-ai-tools criteria 12, 19, 34, 40, 43): the same tools as a real
// turn, but the CRM tools only describe what they would do. Nothing here writes to the CRM.

const SAMPLE_CONTACT = [
  'Nome: Cliente de teste',
  'Telefone: +55 11 90000-0000',
  'Etiquetas: (nenhuma)',
  'Campos: (nenhum)',
  'Negócios abertos: (nenhum)',
].join('\n');

/** What a CRM tool would do, without doing it (criterion 19). */
export function simulatedCrm(
  tool: CrmTool,
  args: Record<string, string>,
  currency: Currency,
): ToolOutcome {
  if (tool === 'read_contact') {
    return { content: SAMPLE_CONTACT, ok: true, simulated: true, args: {} };
  }
  const data = [
    ...(args.owner ? [`responsável ${args.owner}`] : []),
    ...(args.close_on ? [`previsão ${args.close_on}`] : []),
    ...Object.entries(args).flatMap(([k, v]) =>
      k.startsWith(FIELD_ARG) ? [`${k.slice(FIELD_ARG.length)} ${v}`] : [],
    ),
  ].join(', ');
  const deal = args.deal ? ` ${args.deal}` : '';
  const moves = args.stage
    ? `moveria o negócio${deal} para a etapa ${args.stage}${args.pipeline ? ` do funil ${args.pipeline}` : ''}`
    : `atualizaria o negócio${deal}`;
  const filled = data ? `, com ${data}` : '';
  const would: Record<Exclude<CrmTool, 'read_contact'>, string> = {
    save_field: `salvaria o campo ${args.field ?? ''} = ${args.value ?? ''}`,
    add_tag: `adicionaria a etiqueta ${args.tag ?? ''}`,
    remove_tag: `removeria a etiqueta ${args.tag ?? ''}`,
    create_deal: `criaria o negócio ${args.title ?? ''}${args.value ? ` (${currencySymbol(currency)} ${withoutCurrency(args.value, currency)})` : ''}${args.pipeline ? ` no funil ${args.pipeline}` : ''}${filled}`,
    move_deal: `${moves}${filled}`,
    suggest_tag: `sugeriria à equipe a etiqueta ${args.tag ?? ''}`,
    internal_note: `escreveria a nota interna "${args.text ?? ''}"`,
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
  currency: Currency;
  io: TestToolIo;
  /** 36-knowledge-base criterion 11: the real search, read only. */
  knowledge?: (query: string) => Promise<ToolOutcome>;
  /** The real store, read only (119-store-product-search criterion 7). */
  products?: (args: Record<string, string>) => Promise<ToolOutcome>;
  /** Says which photo would go (130-send-product-photo criterion 9). */
  photo?: (args: Record<string, string>) => Promise<ToolOutcome>;
  /** 35-mcp-servers criterion 20: real read-only workspace tools, the rest simulated. */
  mcp?: (name: string, args: Record<string, unknown>) => Promise<ToolOutcome>;
}) {
  return createToolExecutor({
    offered: new Set(input.offered),
    skills: input.skills,
    timeZone: input.timeZone,
    now: () => new Date(),
    crm: async (tool, args) => simulatedCrm(tool, args, input.currency),
    readPage: input.io.readPage,
    search: input.io.search,
    ...(input.knowledge ? { knowledge: input.knowledge } : {}),
    ...(input.products ? { products: input.products } : {}),
    ...(input.photo ? { photo: input.photo } : {}),
    ...(input.mcp ? { mcp: input.mcp } : {}),
  });
}

/** Tools whose result says why the AI answered so, and is nobody's private text (116 criterion 4). */
const DETAILED = new Set(['search_knowledge', 'search_products', 'read_page', 'search_web']);
const DETAIL_MAX = 2000;

/** What those tools returned, longer than their line; by the order of the calls. */
export const withDetails = <T extends { name: string; result: string }>(
  lines: T[],
  tools: { content: string }[],
): (T & { detail?: string })[] =>
  lines.map((l, i) => {
    const detail = tools[i]?.content.trim().slice(0, DETAIL_MAX) ?? '';
    return DETAILED.has(l.name) && detail && detail !== l.result ? { ...l, detail } : l;
  });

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

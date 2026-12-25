import type { AiToolSpec } from './ai.js';
import { type Currency, currencyName } from './currency.js';
import { argText, type DealDataSpec, dealDataProps, FIELD_ARG } from './deal-data.js';
import { isMcpName, mcpArgs } from './mcp-tools.js';
import { clip } from './text.js';

// Tools of an AI agent (18-ai-tools door 2, AD-038): the catalog the model sees, the pure tools
// (date and time, calculator) and the executor every caller builds with its own IO, so the
// worker's real turn and the api's "Test" run the same rules. Pure: IO arrives as functions.

export const CRM_TOOLS = [
  'read_contact',
  'save_field',
  'add_tag',
  'remove_tag',
  'create_deal',
  'move_deal',
  'internal_note',
  'suggest_tag',
] as const;
export const DEFAULT_TOOLS = [
  'date_time',
  'calculator',
  'read_page',
  'search_web',
  'search_knowledge',
  'search_products',
] as const;
/** The knowledge base search (36-knowledge-base door 2, AD-053): id and argument are stable. */
export const KNOWLEDGE_TOOL = 'search_knowledge';
/** The search in the workspace's online store (119-store-product-search, AD-140). */
export const PRODUCTS_TOOL = 'search_products';
/** Sends the photo of a product as an image; comes with the search, never on its own (AD-150). */
export const PHOTO_TOOL = 'send_product_photo';
export const TOOL_IDS = [...CRM_TOOLS, ...DEFAULT_TOOLS] as const;
export type CrmTool = (typeof CRM_TOOLS)[number];
export type DefaultTool = (typeof DEFAULT_TOOLS)[number];
export type ToolId = (typeof TOOL_IDS)[number];
/** Offered when the agent has a skill; never stored on the agent (door 2). */
export const SKILL_TOOL = 'load_skill';
export const WRITE_TOOLS: readonly CrmTool[] = [
  'save_field',
  'add_tag',
  'remove_tag',
  'create_deal',
  'move_deal',
  'internal_note',
  'suggest_tag',
];
/**
 * The tools that fill the contact's record: a contact or workspace with auto-fill off never gets
 * them offered (34-ai-extra-tools criterion 7, AD-051).
 */
export const AUTOFILL_TOOLS: readonly CrmTool[] = [
  'save_field',
  'add_tag',
  'remove_tag',
  'suggest_tag',
];
/** Internal notes one run's AI may write, one per turn (34-ai-extra-tools criteria 3, 3a). */
export const AI_NOTES_PER_RUN = 3;
export const AI_NOTE_MAX = 1000;

/** A tool result given to the model (criterion 8); a skill's content may be longer (H2). */
export const TOOL_RESULT_MAX = 8000;
export const SKILL_RESULT_MAX = 20_000;
export const SKILLS_PER_AGENT = 20;
/** Committed write actions remembered by the run (criterion 17a). */
export const ACTIONS_KEPT = 20;
/** URLs a run's searches returned, readable by `read_page` (criterion 26a). */
export const URLS_KEPT = 50;
export const EXPRESSION_MAX = 200;

export const isToolId = (v: string): v is ToolId => (TOOL_IDS as readonly string[]).includes(v);
export const isCrmTool = (v: string): v is CrmTool => (CRM_TOOLS as readonly string[]).includes(v);
export const isDefaultTool = (v: string): v is DefaultTool =>
  (DEFAULT_TOOLS as readonly string[]).includes(v);

/** What an agent says of its tools; a tool in neither list follows the installation (AD-120). */
export interface AgentToolChoice {
  /** Forced on. */
  tools: readonly string[];
  /** Forced off. */
  toolsOff: readonly string[];
}

/** The tools an agent has on: what it forces, and the installation's default for the rest. */
export const resolveTools = (choice: AgentToolChoice, defaults: ReadonlySet<string>): ToolId[] =>
  TOOL_IDS.filter(
    (id) => choice.tools.includes(id) || (defaults.has(id) && !choice.toolsOff.includes(id)),
  );

/**
 * The choice that gives exactly the `wanted` tools, changing only the ones whose value changes: a
 * tool that comes back to the default's value follows it again (96-global-tool-defaults criterion 6).
 */
export function chooseTools(
  wanted: readonly string[],
  choice: AgentToolChoice,
  defaults: ReadonlySet<string>,
): { tools: ToolId[]; toolsOff: ToolId[] } {
  const now = new Set<string>(resolveTools(choice, defaults));
  const kept = (id: ToolId) => now.has(id) === wanted.includes(id);
  return {
    tools: TOOL_IDS.filter((id) =>
      kept(id) ? choice.tools.includes(id) : wanted.includes(id) && !defaults.has(id),
    ),
    toolsOff: TOOL_IDS.filter((id) =>
      kept(id)
        ? choice.toolsOff.includes(id) && !choice.tools.includes(id)
        : !wanted.includes(id) && defaults.has(id),
    ),
  };
}

export interface ToolInfo {
  label: string;
  /** One line for the agent page (criterion 1). */
  about: string;
  group: 'crm' | 'default';
  /** What the model reads. */
  description: string;
  parameters: Record<string, unknown>;
}

const obj = (properties: Record<string, unknown>, required: string[]) => ({
  type: 'object',
  properties,
  required,
});
const str = (description: string) => ({ type: 'string', description });

export const TOOLS: Record<ToolId, ToolInfo> = {
  read_contact: {
    label: 'Ler contato',
    about: 'Lê o nome, o telefone, os campos e as etiquetas do contato.',
    group: 'crm',
    description:
      'Lê os dados do cliente desta conversa no CRM: nome, telefone, campos, etiquetas e negócios abertos. São dados internos: não os repita ao cliente sem necessidade.',
    parameters: obj({}, []),
  },
  save_field: {
    label: 'Salvar campo',
    about: 'Salva um campo do contato (nunca apaga).',
    group: 'crm',
    description:
      'Salva um valor num campo do cliente desta conversa (ex.: campo "E-mail", valor "ana@exemplo.com"). Use "nome" para o nome.',
    parameters: obj({ field: str('Nome do campo.'), value: str('Valor a salvar.') }, [
      'field',
      'value',
    ]),
  },
  add_tag: {
    label: 'Adicionar etiqueta',
    about: 'Põe uma etiqueta no contato.',
    group: 'crm',
    description: 'Adiciona uma etiqueta existente ao cliente desta conversa.',
    parameters: obj({ tag: str('Nome da etiqueta.') }, ['tag']),
  },
  remove_tag: {
    label: 'Remover etiqueta',
    about: 'Tira uma etiqueta do contato.',
    group: 'crm',
    description: 'Remove uma etiqueta do cliente desta conversa.',
    parameters: obj({ tag: str('Nome da etiqueta.') }, ['tag']),
  },
  create_deal: {
    label: 'Criar negócio',
    about: 'Abre um negócio no funil, na primeira etapa (até 3 por conversa do bot).',
    group: 'crm',
    description:
      'Cria um negócio no funil de vendas para o cliente desta conversa, na primeira etapa.',
    parameters: obj(
      {
        title: str('Título do negócio, ex.: "2 velas aromáticas".'),
        // `dealToolSpec` says which currency
        value: str('Valor, só o número, ex.: "349,90". Opcional.'),
      },
      ['title'],
    ),
  },
  move_deal: {
    label: 'Mover negócio',
    about: 'Move um negócio aberto do contato para outra etapa do funil (nunca ganho ou perdido).',
    group: 'crm',
    description:
      'Move um negócio aberto do cliente desta conversa para outra etapa do funil, pelo nome da etapa.',
    parameters: obj(
      {
        stage: str('Nome da etapa de destino.'),
        deal: str('Título do negócio, se o cliente tiver mais de um aberto.'),
      },
      ['stage'],
    ),
  },
  internal_note: {
    label: 'Nota interna',
    about: 'Escreve uma nota interna na conversa, que só a equipe vê.',
    group: 'crm',
    description:
      'Escreve uma nota interna nesta conversa, que só a equipe vê (o cliente nunca vê). Use para deixar para o atendente um resumo curto do que o cliente precisa ou de algo importante. Nunca copie documentos, números de cartão, senhas ou códigos que o cliente enviou, e nunca prometa nada na nota. No máximo uma nota por resposta.',
    parameters: obj({ text: str('O texto da nota.') }, ['text']),
  },
  suggest_tag: {
    label: 'Sugerir etiqueta',
    about: 'Sugere etiquetas novas numa nota interna, para a equipe aprovar.',
    group: 'crm',
    description:
      'Sugere à equipe uma etiqueta nova para o cliente desta conversa, quando nenhuma etiqueta disponível descreve algo útil sobre ele. A equipe decide se cria. Use uma categoria curta que sirva para vários clientes (ex.: "Quer desconto", "Compra no atacado"), nunca o nome, o telefone, documentos ou outros dados de uma pessoa. É proibido sugerir, no nome ou no motivo, algo sobre saúde, religião, política, etnia, raça ou sexualidade, ou um rótulo ofensivo ou que julgue o cliente. O cliente nunca vê a sugestão.',
    parameters: obj(
      {
        tag: str('Nome curto da etiqueta, até 40 caracteres.'),
        reason: str('Por que ela ajuda a equipe, numa frase curta. Opcional.'),
      },
      ['tag'],
    ),
  },
  date_time: {
    label: 'Data e hora',
    about: 'Informa a data, a hora e o dia da semana no fuso do workspace.',
    group: 'default',
    description: 'Informa a data e a hora atuais no fuso horário da empresa.',
    parameters: obj({}, []),
  },
  calculator: {
    label: 'Calculadora',
    about: 'Faz contas, como totais, descontos e parcelas.',
    group: 'default',
    description:
      'Calcula uma expressão numérica com + - * / % ^ e parênteses, ex.: "3*34,90". Use sempre que precisar de uma conta.',
    parameters: obj({ expression: str('A expressão, ex.: "(2+3)*4".') }, ['expression']),
  },
  read_page: {
    label: 'Ler página',
    about: 'Lê o conteúdo de uma página da internet.',
    group: 'default',
    description:
      'Lê o texto de uma página pública. Só funciona com links que o cliente enviou nesta conversa (um site citado, como loja.com, vale como https://loja.com) ou que a busca na web encontrou. Para um site que o cliente citou, prefira ler a página a buscar.',
    parameters: obj({ url: str('O endereço completo, com https://.') }, ['url']),
  },
  search_knowledge: {
    label: 'Buscar na base',
    about: 'Procura nos documentos da Base de conhecimento do workspace.',
    group: 'default',
    description:
      'Procura nos documentos da empresa (políticas, preços, catálogo, perguntas frequentes) e devolve os trechos mais relevantes. Use antes de responder perguntas sobre a empresa, os produtos ou as regras, e responda só com o que os trechos dizem.',
    parameters: obj({ query: str('O que procurar, com as palavras principais da pergunta.') }, [
      'query',
    ]),
  },
  search_products: {
    label: 'Buscar produtos da loja',
    about: 'Consulta produtos, preços e disponibilidade na loja virtual e envia as fotos.',
    group: 'default',
    description:
      'Procura nos produtos da loja virtual da empresa e devolve nome, preço de agora, se há estoque para a quantidade pedida, descrição, página e foto. Use sempre que falar de um produto, do preço ou do estoque: o preço de tabela que vale é o da loja, mesmo que outro texto diga outro. Ao apresentar um produto, mande o endereço da página exatamente como veio. Para o cliente ver a foto, use send_product_photo; só escreva o endereço da foto se esse envio falhar, e só diga que mandou uma foto se ele deu certo. Não dá para saber quantas unidades existem: nunca tente descobrir nem diga um número.',
    parameters: obj(
      {
        query: str('Nome, tipo ou característica do produto. Vazio lista os produtos da loja.'),
        quantity: {
          type: 'integer',
          minimum: 1,
          description: 'Quantas unidades o cliente quer. Sem ela, 1.',
        },
      },
      [],
    ),
  },
  search_web: {
    label: 'Busca na web',
    about: 'Pesquisa na internet para responder o cliente.',
    group: 'default',
    description:
      'Pesquisa na internet e devolve título, endereço e trecho dos 5 primeiros resultados. Nunca inclua dados pessoais do cliente na busca.',
    parameters: obj({ query: str('O que pesquisar.') }, ['query']),
  },
};

export const SKILL_TOOL_LABEL = 'Carregar skill';
export const PHOTO_TOOL_LABEL = 'Enviar foto do produto';

/** The label of a tool name for the history and the testers (criteria 11, 12). */
export function toolLabel(name: string): string {
  if (name === SKILL_TOOL) return SKILL_TOOL_LABEL;
  if (name === PHOTO_TOOL) return PHOTO_TOOL_LABEL;
  // a name the model made up is shown cut, never as a long text it controls (review 3)
  return isToolId(name) ? TOOLS[name].label : clip(name, 40);
}

export function toolSpec(id: ToolId): AiToolSpec {
  const t = TOOLS[id];
  return { name: id, description: t.description, parameters: t.parameters };
}

/** The tools that name a funnel when the workspace has two or more (63-sales-pipelines door 5). */
export const DEAL_TOOLS: readonly ToolId[] = ['create_deal', 'move_deal'];

/**
 * A deal tool with the workspace's funnels and the data the agent may fill; with a single funnel and
 * nothing picked it stays as it always was.
 */
export function dealToolSpec(
  id: ToolId,
  funnels: readonly { name: string; isDefault: boolean }[],
  currency: Currency,
  data?: DealDataSpec,
): AiToolSpec {
  const props = data ? dealDataProps(data) : {};
  const base = inCurrency(funnelToolSpec(id, funnels), currency);
  if (Object.keys(props).length === 0) return base;
  const params = base.parameters as { properties: Record<string, unknown>; required: string[] };
  const moves = id === 'move_deal';
  return {
    ...base,
    description: `${base.description} ${
      moves
        ? 'Também preenche os dados de um negócio aberto, com ou sem mudar a etapa.'
        : 'Preencha também os dados que o cliente já informou.'
    } Nunca invente um dado.`,
    parameters: {
      ...params,
      properties: { ...params.properties, ...props },
      // the data of a deal may be filled where it is (87-bot-deal-fields criterion 11)
      required: moves ? [] : params.required,
    },
  };
}

/** The amount of a deal in the platform's currency (103-platform-currency criterion 10). */
function inCurrency(spec: AiToolSpec, currency: Currency): AiToolSpec {
  const params = spec.parameters as { properties: Record<string, unknown> };
  if (!('value' in params.properties)) return spec;
  const value = str(`Valor em ${currencyName(currency)}, ex.: "349,90". Opcional.`);
  return { ...spec, parameters: { ...params, properties: { ...params.properties, value } } };
}

function funnelToolSpec(
  id: ToolId,
  funnels: readonly { name: string; isDefault: boolean }[],
): AiToolSpec {
  const spec = toolSpec(id);
  if (funnels.length < 2) return spec;
  const names = funnels.map((f) => f.name);
  const first = funnels.find((f) => f.isDefault)?.name ?? '';
  const about =
    id === 'create_deal'
      ? `Funil do negócio. Sem ele, vai para "${first}".`
      : 'Funil de destino, só para levar o negócio a outro funil. Sem ele, fica no funil em que está.';
  const params = spec.parameters as { properties: Record<string, unknown> };
  return {
    ...spec,
    description: `${spec.description} Funis da empresa: ${names.join(', ')}.`,
    parameters: {
      ...params,
      properties: { ...params.properties, pipeline: { ...str(about), enum: names } },
    },
  };
}

/** `search_knowledge` with the workspace's document titles (36-knowledge-base criterion 8). */
export function knowledgeToolSpec(titles: readonly string[]): AiToolSpec {
  const t = TOOLS.search_knowledge;
  return {
    name: KNOWLEDGE_TOOL,
    description: `${t.description} Documentos: ${titles.join(', ')}.`,
    parameters: t.parameters,
  };
}

export function skillToolSpec(names: string[]): AiToolSpec {
  return {
    name: SKILL_TOOL,
    description: `Carrega o conteúdo de uma skill. Skills: ${names.join(', ')}.`,
    parameters: obj({ name: str('O nome da skill.') }, ['name']),
  };
}

export const photoToolSpec = (): AiToolSpec => ({
  name: PHOTO_TOOL,
  description:
    'Envia ao cliente a foto de um produto da loja, como imagem no WhatsApp. Use quando ele pedir uma foto ou quiser ver um produto, não a cada produto citado, e não repita uma foto que já está na conversa, a não ser que ele peça de novo. Busque o produto antes com search_products. A foto chega antes da sua resposta, com o nome do produto na legenda: escreva a resposta contando com isso, sem o endereço da foto e sem escrever [imagem]. No máximo 3 fotos por resposta.',
  parameters: obj({ photo: str('O endereço que veio em "Foto" na busca, exatamente como veio.') }, [
    'photo',
  ]),
});

/** Valid tool ids of an agent (criterion 3): known, never repeated. */
export function validTools(ids: readonly string[]): boolean {
  return ids.every(isToolId) && new Set(ids).size === ids.length;
}

// ------------------------------------------------------------------ date and time (criterion 5)

const WEEKDAYS: Record<string, string> = {
  Sunday: 'domingo',
  Monday: 'segunda-feira',
  Tuesday: 'terça-feira',
  Wednesday: 'quarta-feira',
  Thursday: 'quinta-feira',
  Friday: 'sexta-feira',
  Saturday: 'sábado',
};

export function dateTimeText(now: Date, timeZone: string): string {
  let zone = timeZone;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = fmt(zone).formatToParts(now);
  } catch {
    zone = 'America/Sao_Paulo';
    parts = fmt(zone).formatToParts(now);
  }
  const p = (t: string) => parts.find((x) => x.type === t)?.value ?? '';
  const hour = p('hour') === '24' ? '00' : p('hour');
  const weekday = WEEKDAYS[p('weekday')] ?? p('weekday');
  return `${weekday}, ${p('day')}/${p('month')}/${p('year')} ${hour}:${p('minute')} (${zone})`;
}

const fmt = (timeZone: string) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

// ------------------------------------------------------------------ calculator (criterion 6)

class CalcError extends Error {}

/** Evaluates an arithmetic expression with a recursive-descent parser; never runs code. */
export function calculate(expression: string): string {
  const src = expression.trim();
  if (!src || src.length > EXPRESSION_MAX) return 'erro: expressão inválida';
  let i = 0;
  const peek = () => {
    while (src[i] === ' ') i++;
    return src[i];
  };
  const number = (): number => {
    peek();
    const m = /^\d+(?:[.,]\d+)?/.exec(src.slice(i));
    if (!m) throw new CalcError('invalid');
    i += m[0].length;
    return Number(m[0].replace(',', '.'));
  };
  const primary = (): number => {
    const c = peek();
    if (c === '(') {
      i++;
      const v = sum();
      if (peek() !== ')') throw new CalcError('invalid');
      i++;
      return v;
    }
    if (c === '-' || c === '+') {
      i++;
      const v = power();
      return c === '-' ? -v : v;
    }
    return number();
  };
  const power = (): number => {
    const base = primary();
    if (peek() === '^') {
      i++;
      return base ** power();
    }
    return base;
  };
  const product = (): number => {
    let v = power();
    for (;;) {
      const c = peek();
      if (c !== '*' && c !== '/' && c !== '%') return v;
      i++;
      const r = power();
      if ((c === '/' || c === '%') && r === 0) throw new CalcError('zero');
      v = c === '*' ? v * r : c === '/' ? v / r : v % r;
    }
  };
  const sum = (): number => {
    let v = product();
    for (;;) {
      const c = peek();
      if (c !== '+' && c !== '-') return v;
      i++;
      const r = product();
      v = c === '+' ? v + r : v - r;
    }
  };
  try {
    const v = sum();
    if (peek() !== undefined) return 'erro: expressão inválida';
    if (!Number.isFinite(v)) return 'erro: resultado inválido';
    return String(Number(v.toPrecision(10)));
  } catch (err) {
    if (err instanceof CalcError && err.message === 'zero') return 'erro: divisão por zero';
    return 'erro: expressão inválida';
  }
}

// ------------------------------------------------------------------ executor (criteria 7-9)

export interface ToolCallIn {
  id: string;
  function: { name: string; arguments: string };
}

export interface ToolOutcome {
  content: string;
  ok: boolean;
  /** A CRM tool simulated in "Test" (criterion 19). */
  simulated?: boolean;
  /** What it was asked, so the panel can say what a real one would do (65-i18n-web criterion 10). */
  args?: Record<string, string>;
  /** A write's re-check failed: the turn is discarded (criterion 14). */
  stop?: boolean;
}

export interface SkillRef {
  name: string;
  content: string;
}

export interface ExecutorDeps {
  /** Tools offered in this turn (ticked, available); `load_skill` is offered with skills. */
  offered: ReadonlySet<string>;
  skills: readonly SkillRef[];
  timeZone: string;
  now: () => Date;
  crm: (tool: CrmTool, args: Record<string, string>) => Promise<ToolOutcome>;
  readPage: (url: string) => Promise<ToolOutcome>;
  search: (query: string) => Promise<ToolOutcome>;
  /** `search_knowledge`: the workspace's passages for the query (36-knowledge-base criterion 9). */
  knowledge?: (query: string) => Promise<ToolOutcome>;
  /** `search_products`: made for one turn (119-store-product-search). */
  products?: (args: Record<string, string>) => Promise<ToolOutcome>;
  /** `send_product_photo`: made for one turn (130-send-product-photo). */
  photo?: (args: Record<string, string>) => Promise<ToolOutcome>;
  /** An offered `mcp_` tool with its JSON arguments (35-mcp-servers criterion 15). */
  mcp?: (name: string, args: Record<string, unknown>) => Promise<ToolOutcome>;
}

export const ERR_UNAVAILABLE = 'erro: ferramenta indisponível';
export const ERR_ARGS = 'erro: argumentos inválidos';

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();

export { fold as foldName };

/** Whether a deal tool's call gives an owner, a date or a field. */
export const hasDealData = (args: Record<string, string>): boolean =>
  Object.entries(args).some(
    ([k, v]) => (k === 'owner' || k === 'close_on' || k.startsWith(FIELD_ARG)) && v.trim(),
  );

/** Arguments as strings, or null when they are not a JSON object or a required one is missing. */
export function toolArgs(name: string, raw: string): Record<string, string> | null {
  let v: unknown;
  try {
    v = JSON.parse(raw || '{}');
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (typeof x === 'string') out[k] = x;
    else if (typeof x === 'number' && Number.isFinite(x)) out[k] = String(x);
    else if (k.startsWith(FIELD_ARG)) {
      const value = argText(x);
      if (value !== undefined) out[k] = value;
    }
  }
  const required =
    name === SKILL_TOOL
      ? ['name']
      : name === PHOTO_TOOL
        ? ['photo']
        : isToolId(name)
          ? name === 'move_deal' && hasDealData(out)
            ? []
            : ((TOOLS[name].parameters.required as string[] | undefined) ?? [])
          : [];
  // a blank `value` reaches save_field, which names the field in its error (criterion 15)
  const blankOk = name === 'save_field' ? ['value'] : [];
  if (required.some((r) => (blankOk.includes(r) ? out[r] === undefined : !out[r]?.trim()))) {
    return null;
  }
  return out;
}

const cutResult = clip;

/** Runs one tool call with the caller's IO (criteria 5-9, 24). */
export function createToolExecutor(deps: ExecutorDeps) {
  return async (call: ToolCallIn): Promise<ToolOutcome> => {
    const name = call.function.name;
    if (!deps.offered.has(name)) return { content: ERR_UNAVAILABLE, ok: false };
    if (isMcpName(name)) {
      // the arguments go to the server as the model wrote them, not as strings (criterion 15)
      const json = mcpArgs(call.function.arguments);
      if (!json) return { content: ERR_ARGS, ok: false };
      if (!deps.mcp) return { content: ERR_UNAVAILABLE, ok: false };
      const r = await deps.mcp(name, json);
      return { ...r, content: cutResult(r.content, TOOL_RESULT_MAX) };
    }
    const args = toolArgs(name, call.function.arguments);
    if (!args) return { content: ERR_ARGS, ok: false };
    let out: ToolOutcome;
    if (name === SKILL_TOOL) {
      const skill = deps.skills.find((s) => fold(s.name) === fold(args.name ?? ''));
      out = skill
        ? { content: cutResult(skill.content, SKILL_RESULT_MAX), ok: true }
        : {
            content: `erro: skill não existe. Skills: ${deps.skills.map((s) => s.name).join(', ')}`,
            ok: false,
          };
      return out;
    }
    if (name === 'date_time') out = { content: dateTimeText(deps.now(), deps.timeZone), ok: true };
    else if (name === 'calculator') {
      const r = calculate(args.expression ?? '');
      out = { content: r, ok: !r.startsWith('erro:') };
    } else if (name === 'read_page') out = await deps.readPage((args.url ?? '').trim());
    else if (name === 'search_web') out = await deps.search((args.query ?? '').trim());
    else if (name === KNOWLEDGE_TOOL) {
      if (!deps.knowledge) return { content: ERR_UNAVAILABLE, ok: false };
      out = await deps.knowledge((args.query ?? '').trim());
    } else if (name === PRODUCTS_TOOL) {
      if (!deps.products) return { content: ERR_UNAVAILABLE, ok: false };
      out = await deps.products(args);
    } else if (name === PHOTO_TOOL) {
      if (!deps.photo) return { content: ERR_UNAVAILABLE, ok: false };
      out = await deps.photo(args);
    } else if (isCrmTool(name)) out = await deps.crm(name, args);
    else return { content: ERR_UNAVAILABLE, ok: false };
    return { ...out, content: cutResult(out.content, TOOL_RESULT_MAX) };
  };
}

/** A short line of a tool's result for the testers (criterion 12). */
export function resultPreview(content: string): string {
  const line = content.replace(/\s+/g, ' ').trim();
  return clip(line, 120);
}

// ------------------------------------------------------------------ URLs (criterion 26a)

const URL_RE = /https?:\/\/[^\s<>"'`)\]}]+/gi;
/** A bare domain the customer typed ("riviera.example.com", "www.store.com.br/x"), not an e-mail. */
const BARE_RE =
  /(?<![@\w./-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(?::\d{1,5})?(?:\/[^\s<>"'`)\]}]*)?/gi;

const trimEnd = (u: string) => u.replace(/[.,;:!?]+$/, '');

/**
 * The links in a text, without trailing punctuation (criterion 26a). A bare domain counts as
 * a link too and is given as `https://` (Renato 2026-12-21: "Acesse o site da riviera.example.com").
 */
export function linksIn(text: string): string[] {
  const full = (text.match(URL_RE) ?? []).map(trimEnd);
  const rest = text.replace(URL_RE, ' ');
  const bare = (rest.match(BARE_RE) ?? []).map((d) => `https://${trimEnd(d)}`);
  return [...full, ...bare];
}

/** A link compared without its scheme, `www.`, letter case of the host or a final slash. */
export function linkKey(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const host = u.hostname
      .toLowerCase()
      .replace(/^www\./, '')
      .replace(/\.+$/, '');
    const port = u.port ? `:${u.port}` : '';
    const path = u.pathname.replace(/\/+$/, '');
    return `${host}${port}${path}${u.search}`;
  } catch {
    return null;
  }
}

/** Whether a URL is one of the links, by `linkKey`: the path and query must match exactly. */
export function linkAllowed(url: string, links: readonly string[]): boolean {
  const k = linkKey(url);
  return k !== null && links.some((l) => linkKey(l) === k);
}

// ------------------------------------------------------------------ search privacy (criterion 39)

/** True when a query carries the contact's phone digits (8+) or a field value of 6+ characters. */
export function leaksContact(query: string, phone: string | null, values: readonly string[]) {
  const digits = (phone ?? '').replace(/\D/g, '');
  const runs = query.match(/\d[\d\s().-]{6,}\d/g) ?? [];
  for (const r of runs) {
    const d = r.replace(/\D/g, '');
    if (d.length >= 8 && digits && (digits.includes(d) || d.includes(digits))) return true;
    // any 8 consecutive digits of the phone inside the query run
    for (let k = 0; k + 8 <= digits.length; k++) {
      if (d.includes(digits.slice(k, k + 8))) return true;
    }
  }
  const q = fold(query);
  return values.some((v) => {
    const t = fold(v);
    return t.length >= 6 && q.includes(t);
  });
}

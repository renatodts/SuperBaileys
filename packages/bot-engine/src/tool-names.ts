// The names tools had before 95-english-terms (AD-115), and the only place that knows them. The
// database keeps the old ids of the agents' tools until a later version converts them (AD-085), and
// panels, drafts and planned turns from before may still send them.

/** Old id -> id of the tools an agent, the installation or a workspace stores. */
const STORED: Readonly<Record<string, string>> = {
  ler_contato: 'read_contact',
  salvar_campo: 'save_field',
  adicionar_etiqueta: 'add_tag',
  remover_etiqueta: 'remove_tag',
  criar_negocio: 'create_deal',
  mover_negocio: 'move_deal',
  nota_interna: 'internal_note',
  sugerir_etiqueta: 'suggest_tag',
  data_hora: 'date_time',
  calculadora: 'calculator',
  ler_pagina: 'read_page',
  buscar_na_base: 'search_knowledge',
  buscar_na_web: 'search_web',
};

/** Names only a model says: an agent's own instructions may still cite them. */
const SPOKEN: Readonly<Record<string, string>> = {
  ...STORED,
  carregar_skill: 'load_skill',
  registrar_negocio: 'register_deal',
  route_atendente: 'hand_off',
};

const OURS: ReadonlySet<string> = new Set(Object.values(SPOKEN));

const ARGS: Readonly<Record<string, string>> = {
  campo: 'field',
  valor: 'value',
  etiqueta: 'tag',
  titulo: 'title',
  etapa: 'stage',
  negocio: 'deal',
  funil: 'pipeline',
  texto: 'text',
  motivo: 'reason',
  expressao: 'expression',
  consulta: 'query',
  nome: 'name',
  responsavel: 'owner',
  previsao: 'close_on',
  resumo: 'Summary',
};
const OLD_FIELD_ARG = 'campo_';
const OLD_ALIAS = 'novo:';

const AT_REST = new Map(Object.entries(STORED).map(([old, id]) => [id, old]));

const mapped = (names: Readonly<Record<string, string>>, name: string): string =>
  Object.hasOwn(names, name) ? (names[name] as string) : name;

/** The id of a stored or sent tool, whichever name it has; any other text stays as it is. */
export const currentToolId = (id: string): string => mapped(STORED, id);

/** A list that may hold both names of one tool, which count once. A true repeat stays, and is refused. */
export const currentToolIds = (ids: readonly string[]): string[] =>
  ids
    .filter((id) => id === currentToolId(id) || !ids.includes(currentToolId(id)))
    .map(currentToolId);

/** What the database keeps in this version, so that a worker of the version before reads it. */
export const storedToolId = (id: string): string => AT_REST.get(id) ?? id;

/** The arguments of a tool of ours by their names of now; a name given twice keeps the new one. */
export function currentArgs<T>(args: Readonly<Record<string, T>>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [key, value] of Object.entries(args)) {
    const name = key.startsWith(OLD_FIELD_ARG)
      ? `field_${key.slice(OLD_FIELD_ARG.length)}`
      : mapped(ARGS, key);
    if (name === key || !Object.hasOwn(args, name)) out[name] = value;
  }
  return out;
}

/** The nickname of a new item in a builder draft a panel still holds. */
export const currentAlias = (alias: string): string =>
  alias.startsWith(OLD_ALIAS) ? `new:${alias.slice(OLD_ALIAS.length)}` : alias;

/**
 * A model's call that uses the old name of a tool or of an argument, as the call it means: an agent's
 * own instructions may cite either. A call of no tool of these stays as it came: the arguments of a route or of an MCP tool have the names other people gave them.
 */
export function currentCall<T extends { function: { name: string; arguments: string } }>(
  call: T,
): T {
  const name = mapped(SPOKEN, call.function.name);
  if (!OURS.has(name)) return call;
  let args = call.function.arguments;
  try {
    const parsed: unknown = JSON.parse(args);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      args = JSON.stringify(currentArgs(parsed as Record<string, unknown>));
    }
  } catch {
    // a broken call is answered where every other broken call is
  }
  return { ...call, function: { ...call.function, name, arguments: args } };
}

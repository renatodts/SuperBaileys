import { ATTENDANT_TOOL } from './ai.js';
import { SKILL_TOOL } from './tools.js';

// The follow-up of an AI turn (51-ai-follow-through, AD-066): an answer that announces an action
// and does nothing gets one notice in the same turn. Pure: the loop of `@superbaileys/ai` decides
// when to ask, this module what to say and which answer leaves the turn.

interface Answer {
  text: string;
  toolCalls: readonly unknown[];
}

/** Lower case, no accents, links as one word: what the patterns below read. */
const fold = (text: string) =>
  text
    .replace(/https?:\/\/\S+/gi, ' link ')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();

const ACTIONS = [
  'abrir acessar acionar adicionar agendar ajustar alterar analisar anotar atualizar buscar',
  'cadastrar calcular cancelar chamar checar colocar conferir configurar confirmar consultar',
  'corrigir criar direcionar encaminhar enviar fazer gerar incluir levantar localizar mandar',
  'marcar montar mudar olhar pedir perguntar pesquisar preparar procurar propor puxar registrar',
  'remover reservar separar simular solicitar somar transferir trocar ver verificar',
]
  .join(' ')
  .split(' ');
const INFINITIVE = `(?:${ACTIONS.join('|')}|passar (?:voce|a conversa|o atendimento|para|pra|pro)|falar com|dar uma (?:olhad|conferid|verificad)\\w*)`;
const GERUND = `(?:${ACTIONS.map((v) => `${v.slice(0, -1)}ndo`).join('|')})`;
const SOON = '(?:te |lhe |ja |agora |aqui |entao |so |logo |rapidinho |mesmo )*';
const LEAD =
  '(?:(?:ok|certo|claro|perfeito|otimo|beleza|entendi|entao|sim|ja|agora|eu|nos|e|que|pode deixar|tudo bem) )*';
const MOMENT =
  '(?:so )?(?:um|1) (?:momento|momentinho|instante|instantinho|minuto|minutinho|segundo|segundinho|pouquinho)';
const NOW =
  '(?:confirmo|verifico|vejo|volto|retorno|respondo|informo|aviso|consulto|confiro|busco)';

/** One clause that says the action is still to come. */
const ANNOUNCES = new RegExp(
  `^${LEAD}(?:${[
    `(?:vou|irei|vamos) ${SOON}(?:precisar )?${INFINITIVE}\\b`,
    `(?:vou estar|estou|to|estamos) ${SOON}${GERUND}\\b`,
    `deix[ae](?: eu|-me| me) ${SOON}${INFINITIVE}\\b`,
    `ja ${SOON}${NOW}\\b`,
    `te ${NOW} (?:ja|em (?:breve|instantes|seguida))\\b`,
    `(?:(?:aguard[ea]|esper[ae]|me da) )?${MOMENT}(?: por (?:favor|gentileza))?$`,
    `(?:(?:aguard[ea]|esper[ae]|me da) )?${MOMENT} (?:que|enquanto) `,
    `(?:aguard[ea]|esper[ae]) enquanto `,
  ].join('|')})`,
);
/** The customer has to act first: a condition that opens a clause, or a request. */
const CONDITION = /^(?:e |mas |entao )?(?:se|quando|assim que|caso|depois que|logo que) /;
const REQUEST =
  /\b(?:me|nos) (?:passa|passe|manda|mande|envia|envie|informa|informe|diz|diga|fala|fale|confirma|confirme|conta|conte)\b|\bprecis(?:o|ar|amos) (?:de|do|da|dos|das|que|saber)\b|(?:^|[.!?\n] *)(?:informe|envie|mande|digite|escolha|responda)\b/;
/** Questions that only close a sentence and wait for nothing. */
const TAG = /^(?:tudo bem|tudo certo|ok|certo|ta|ta bom|ta bem|beleza|combinado|blz)$/;

interface Clause {
  text: string;
  /** The clause introduces what follows it ("vou te enviar os valores: ..."). */
  opens: boolean;
}

function clausesOf(sentence: string): Clause[] {
  const parts = sentence.split(
    /([,;:—–]| - | (?=(?:e|mas) (?:ja |agora |eu )*(?:vou|irei|estou)\b))/,
  );
  const out: Clause[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const text = (parts[i] ?? '')
      .replace(/[^a-z0-9$%\s-]/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^mas /, '')
      .trim();
    if (text) out.push({ text, opens: parts[i + 1] === ':' });
  }
  return out;
}

/**
 * True for a Portuguese reply that announces an action instead of doing it ("vou verificar, um
 * momento"). False when it waits for the customer: a condition, a request, or a question after
 * the announcement.
 */
export function announcesAction(reply: string): boolean {
  const text = fold(reply);
  if (REQUEST.test(text)) return false;
  const sentences = text
    .split(/(?<=[.!?…])(?=\s|$|\p{Extended_Pictographic})|\n+/u)
    .map((s) => ({ clauses: clausesOf(s), asks: s.trim().endsWith('?') }))
    .filter((s) => s.clauses.length > 0);
  const at = sentences.findIndex(
    ({ clauses }, s) =>
      !clauses.some((c) => CONDITION.test(`${c.text} `)) &&
      clauses.some(
        (c, i) =>
          ANNOUNCES.test(c.text) &&
          // "vou te enviar os valores: P 10, M 12" already delivers
          !(c.opens && (i < clauses.length - 1 || s < sentences.length - 1)),
      ),
  );
  if (at < 0) return false;
  return !sentences
    .slice(at)
    .some(({ clauses, asks }) => asks && !TAG.test(clauses.at(-1)?.text ?? ''));
}

/** Tools that change nothing the customer was promised: a reply after them may still announce. */
const SILENT: ReadonlySet<string> = new Set([
  SKILL_TOOL,
  'ler_contato',
  'salvar_campo',
  'adicionar_etiqueta',
  'remover_etiqueta',
  'nota_interna',
  'data_hora',
]);

/** What a model answers to keep the reply it already wrote. */
const KEEP = 'MANTER';

/** The notice of a bot turn, for the tools and routes offered in it. */
function botNotice(offered: readonly string[]): string {
  return [
    'Aviso interno, não é mensagem do cliente: sua resposta acima ainda não foi enviada, porque diz que vai fazer algo e nada foi feito.',
    '- Se uma das suas ferramentas ou rotas faz isso, chame-a agora.',
    ...(offered.includes(ATTENDANT_TOOL)
      ? [
          `- Se depende de alguém da equipe, chame ${ATTENDANT_TOOL} agora, com uma mensagem curta ao cliente na mesma resposta.`,
        ]
      : []),
    '- Se não, escreva a resposta completa ao cliente com o que você já sabe. Não invente dados e não prometa o que não pode fazer.',
    `- Se a resposta acima deve ir como está, responda só ${KEEP}.`,
    'O cliente não viu a resposta acima nem este aviso: não os cite e não peça desculpas por eles.',
  ].join('\n');
}

/** `followUp` of a bot turn and of both test chats: only for an announcement nothing acted on. */
export function botFollowUp(offered: readonly string[]) {
  return (answer: Answer, tools: readonly { name: string }[]): string | null =>
    tools.every((t) => SILENT.has(t.name)) && announcesAction(answer.text)
      ? botNotice(offered)
      : null;
}

/** The notice of a builder turn that answered only with text. */
export const BUILDER_FOLLOW_UP = [
  'Aviso interno, a pessoa não vê: você respondeu só com texto, e texto sozinho não muda o bot.',
  '- Se a pessoa pediu para criar, ajustar ou corrigir algo e você já sabe o bastante, chame "propor" agora.',
  '- Se falta uma informação para isso, chame "perguntar" agora.',
  '- Se ela não pediu mudança nenhuma, responda só OK: ela recebe o texto que você escreveu acima.',
  'Não cite este aviso.',
].join('\n');

/** The model kept its first answer, or its text is about the notice: never shown to anyone. */
export function keepsHeld(text: string): boolean {
  const words = fold(text)
    .replace(/[^a-z]+/g, ' ')
    .trim();
  return (
    words === '' ||
    words === 'ok' ||
    words === 'manter' ||
    /\bMANTER\b/.test(text) ||
    words.includes('aviso interno')
  );
}

const HANDS_OVER = /\b(?:chama|transferi|encaminha|passa|direciona|aciona)(?:r|ndo)\b/;

/** The answer a bot turn sends: the last one, or the held one when the model kept it. */
export function settleFollowUp<T extends Answer>(answer: T, held: T | undefined): T {
  if (!held || !keepsHeld(answer.text)) return answer;
  if (answer.toolCalls.length === 0) return held;
  // a route taken in silence: the customer still reads that someone is coming
  return { ...answer, text: HANDS_OVER.test(fold(held.text)) ? held.text : '' };
}

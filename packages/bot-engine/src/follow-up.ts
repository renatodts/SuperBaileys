import { ATTENDANT_TOOL } from './ai.js';
import { PHOTO_TOOL, SKILL_TOOL } from './tools.js';

// The follow-up of an AI turn (55-ai-follow-through, AD-071): an answer that announces an action
// and does nothing gets one notice in the same turn. Pure: the tool loop decides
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
  'deixar descobrir encontrar melhorar providenciar reescrever refazer resolver tirar',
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
    `(?:vou|irei) ${SOON}(?:precisar )?${INFINITIVE}\\b`,
    `(?:vou|irei) ${SOON}passar .*\\bem (?:breve|instantes|seguida)\\b`,
    // `vamos agendar sua visita!` (let's book) invites; only looking something up is a promise
    `vamos ${SOON}(?:verificar|checar|conferir|consultar|analisar|calcular|ver)\\b`,
    `pode deixar que (?:eu )?(?:ja )?${NOW}\\b`,
    `(?:vou estar|estou|to) ${SOON}${GERUND}\\b`,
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
  /\b(?:me|nos) (?:passa|passe|passar|manda|mande|mandar|envia|envie|enviar|informa|informe|informar|diz|dizer|diga|fala|fale|confirma|confirme|conta|conte)\b|\bprecis(?:o|ar|amos) (?:de|do|da|dos|das|que|saber)\b|(?:^|[.!?\n] *)(?:informa|informe|envia|envie|manda|mande|passa|passe|digite|escolha|responda)\b/;
/** Questions that only close a sentence and wait for nothing. */
const TAG =
  /^(?:tudo bem|tudo bom|tudo certo|tudo joia|como vai|como vai voce|ok|certo|ta|ta bom|ta bem|beleza|combinado|blz)$/;

/** `Posso ajudar em algo mais?` (anything else?) after a promise is a closing, not a wait. */
const CLOSING =
  /\b(?:ajudar|ajudo) (?:em|com) (?:algo|alguma coisa|mais)\b|\bmais alguma (?:coisa|duvida)\b/;
const DELIVERS = /\b(?:enviar|mandar|passar)\b/;

interface Clause {
  text: string;
  /** The clause introduces what follows it (`vou te enviar os valores: ...`). */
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
 * True for a Portuguese reply that announces an action instead of doing it (`vou verificar, um momento`,
 * let me check). False when it waits for the customer: a condition, a request, or a real question
 * anywhere in the reply.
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
          // `vou te enviar os valores: P 10, M 12` (the prices are there) already delivers
          !(c.opens && (i < clauses.length - 1 || s < sentences.length - 1)),
      ),
  );
  if (at < 0) return false;
  // `vou te enviar os valores. P: R$ 10` already delivers
  const said = sentences[at]?.clauses.find((c) => ANNOUNCES.test(c.text))?.text ?? '';
  const rest = sentences.slice(at + 1).flatMap((s) => s.clauses);
  if (DELIVERS.test(said) && rest.some((c) => /\d/.test(c.text))) return false;
  return !sentences.some(({ clauses, asks }) => {
    const last = clauses.at(-1)?.text ?? '';
    return asks && !TAG.test(last) && !CLOSING.test(last);
  });
}

/** Tools that change nothing the customer was promised: a reply after them may still announce. */
const SILENT: ReadonlySet<string> = new Set([
  SKILL_TOOL,
  'read_contact',
  'save_field',
  'add_tag',
  'remove_tag',
  'internal_note',
  'suggest_tag',
  'date_time',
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

const PHOTO = /\b(?:fotos?|imagem|imagens)\b/;
/** Says that a photo comes with the answer. */
const SHOWS =
  /(?<!\bnao (?:te |lhe )?)\b(?:segue|seguem|aqui (?:esta|estao|vai|vao)|olha|ess?a e|esta e|enviei|enviando|mandei|mandando|te (?:envio|mando|mostro))\b[^.!?\n]{0,20}\b(?:fotos?|imagem|imagens)\b(?! (?:acima|anterior))|^\s*\[(?:foto|imagem)\b/;

/** Whether an answer tells the customer that a photo came with it. */
export const claimsPhoto = (reply: string): boolean => SHOWS.test(fold(reply));

/** An answer that speaks of a photo it neither sent nor gave the address of (130-send-product-photo). */
function owesPhoto(reply: string): boolean {
  const text = fold(reply);
  return (
    !/\blink\b/.test(text) && (SHOWS.test(text) || (PHOTO.test(text) && announcesAction(reply)))
  );
}

/** `followUp` of a bot turn and of both test chats: only for an announcement nothing acted on. */
export function botFollowUp(offered: readonly string[]) {
  return (answer: Answer, tools: readonly { name: string }[]): string | null =>
    (tools.every((t) => SILENT.has(t.name)) && announcesAction(answer.text)) ||
    (offered.includes(PHOTO_TOOL) &&
      tools.every((t) => t.name !== PHOTO_TOOL) &&
      owesPhoto(answer.text))
      ? botNotice(offered)
      : null;
}

/** The notice of a builder turn that answered only with text. */
export const BUILDER_FOLLOW_UP = [
  'Aviso interno, a pessoa não vê: você respondeu só com texto, e texto sozinho não muda o bot.',
  '- Se a pessoa pediu para criar, ajustar ou corrigir algo e você já sabe o bastante, chame "propose" agora.',
  '- Se falta uma informação para isso, chame "ask" agora.',
  '- Se ela não pediu mudança nenhuma, responda só OK: ela recebe o texto que você escreveu acima.',
  'Não cite este aviso.',
].join('\n');

const ABOUT_NOTICE =
  /\baviso interno\b|\bresposta (?:acima|anterior|mantida)\b|\bmant(?:enho|er|endo|ida) (?:a |minha |a minha )?resposta\b|\bresposta nao foi enviada\b/;
/** The marker alone on a line, or opening the text before punctuation. */
const MARKER = new RegExp(
  `^[^\\p{L}\\n]*${KEEP}[^\\p{L}\\p{N}\\n]*$|^[^\\p{L}]*${KEEP}\\s*[.:–—-]`,
  'mu',
);

/** The model kept its first answer, or its text is about the notice: never shown to anyone. */
export function keepsHeld(text: string): boolean {
  const words = fold(text)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return (
    (words === '' && !/\p{Extended_Pictographic}/u.test(text)) ||
    words === 'ok' ||
    words === 'manter' ||
    MARKER.test(text) ||
    ABOUT_NOTICE.test(words)
  );
}

const HANDS_OVER = /\b(?:chama|transferi|encaminha|passa|direciona|aciona)(?:r|ndo)\b/;

/** What a bot turn sends, out of the loop's result. */
export function settleFollowUp<T extends Answer>(loop: {
  answer: T;
  held?: T;
  heldAt?: number;
  tools: readonly { name: string }[];
}): T {
  const { answer, held } = loop;
  if (!held || answer === held || !keepsHeld(answer.text)) return answer;
  // a route taken in silence: the customer still reads that someone is coming
  if (answer.toolCalls.length > 0) {
    return { ...answer, text: HANDS_OVER.test(fold(held.text)) ? held.text : '' };
  }
  // something was done since: the held words are stale, so the turn has no answer
  const after = loop.tools.slice(loop.heldAt ?? 0);
  return after.every((t) => SILENT.has(t.name)) ? held : { ...answer, text: '' };
}

const CLAIMS =
  /\b(?:montei|criei|ajustei|alterei|mudei|atualizei|preparei|refiz|fiz|adicionei|inclui|propus)\b|\bproposta (?:ja )?(?:esta |ta )?pronta\b|\bconfira a (?:previa|proposta)\b/;

/** A builder text that says a proposal was made. */
export const claimsProposal = (text: string): boolean => CLAIMS.test(fold(text));

/** A builder text that says a change was or will be made: true only beside a proposal. */
export const promisesChange = (text: string): boolean =>
  claimsProposal(text) ||
  announcesAction(text) ||
  /\b(?:vou|irei|vamos) (?:[a-z]+ ){0,3}?[a-z]+r\b/.test(fold(text));

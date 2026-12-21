import type { Me } from './types';

// Quick replies (57-inbox-replies S1): what `/` lists in the message box and what a pick inserts.
// Pure, so the rules are tested; the api checks the same limits again.

export interface QuickReply {
  id: string;
  companyId: string;
  shortcut: string;
  text: string;
}

export const SHORTCUT_MAX = 30;
export const QUICK_TEXT_MAX = 4096;
export const QUICK_OPTIONS = 8;

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/** What follows a `/` that is the whole message so far, or null (criterion 6). */
export function quickQuery(text: string): string | null {
  return /^\/([^\s/]*)$/.exec(text)?.[1] ?? null;
}

/** Shortcuts that start with the query, then any whose shortcut or text has it; 8 at most. */
export function quickOptions(
  list: readonly QuickReply[],
  query: string,
  limit = QUICK_OPTIONS,
): QuickReply[] {
  const q = fold(query.trim().replace(/^\//, ''));
  const starts = list.filter((r) => fold(r.shortcut).startsWith(q));
  const has = list.filter(
    (r) => !starts.includes(r) && (fold(r.shortcut).includes(q) || fold(r.text).includes(q)),
  );
  return [...starts, ...has].slice(0, limit);
}

/**
 * The names in a reply (criterion 8), by the rule of the bot's texts: an empty one also takes the
 * comma or space before it. Any other `{{...}}` stays as it was written, for the person to see.
 */
export function fillReply(text: string, names: { contact: string | null; attendant: string }) {
  return text.replace(
    /(,?[ \t]*)\{\{\s*(nome|atendente)\s*\}\}/gi,
    (_, before: string, key: string) => {
      const value = (key.toLowerCase() === 'nome' ? names.contact : names.attendant)?.trim();
      return value ? before + value : '';
    },
  );
}

/**
 * Puts a reply in the box (criterion 7): over the `/query` that opened the list, or at the caret,
 * keeping what was typed. Null when the message would be too long.
 */
export function insertReply(
  text: string,
  caret: number | null,
  reply: string,
): { text: string; caret: number } | null {
  if (caret === null) {
    return reply.length > QUICK_TEXT_MAX ? null : { text: reply, caret: reply.length };
  }
  const before = text.slice(0, caret);
  const after = text.slice(caret);
  const gap = before && !/\s$/.test(before) ? ' ' : '';
  const next = `${before}${gap}${reply}${after && !/^\s/.test(after) ? ' ' : ''}${after}`;
  if (next.length > QUICK_TEXT_MAX) return null;
  return { text: next, caret: before.length + gap.length + reply.length };
}

/**
 * What sending does with `/word` in the box, by Enter or by the button: a list still loading or
 * failed never sends it, and one with matches picks instead.
 */
export function slashSend(s: {
  query: string | null;
  loaded: boolean;
  options: number;
}): 'send' | 'pick' | 'wait' {
  if (s.query === null) return 'send';
  if (!s.loaded) return 'wait';
  return s.options > 0 ? 'pick' : 'send';
}

export function quickReplyErrorText(code: string | undefined): string {
  switch (code) {
    case 'invalid_quick_reply':
      return 'Use um atalho de até 30 letras, números, - ou _, sem espaços, e um texto de até 4096 caracteres.';
    case 'name_taken':
      return 'Já existe uma resposta com esse atalho.';
    case 'limit_reached':
      return 'Esta empresa já tem 200 respostas rápidas. Exclua alguma para criar outra.';
    case 'forbidden':
      return 'Você não tem permissão para isso.';
    case 'not_found':
      return 'Essa resposta não existe mais. Atualize a página.';
    default:
      return 'Algo deu errado. Tente de novo.';
  }
}

/** Companies whose quick replies this person writes (criterion 3). */
export const managedCompanies = (me: Me): Me['companies'] =>
  me.companies.filter((c) => c.role === 'admin');

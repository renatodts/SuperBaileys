import type { Translate } from './i18n';
import type { Me } from './types';
import type { StepVariables } from './variables';

// Quick replies (57-inbox-replies S1): what `/` lists in the message box and what a pick inserts.
// Pure, so the rules are tested; the api checks the same limits again.

export interface QuickReply {
  id: string;
  workspaceId: string;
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

/** The variables a reply can use: what `fillReply` fills is what the field of the reply offers. */
export const REPLY_VARIABLES = ['nome', 'atendente'] as const;
const FILLED = new RegExp(`(,?[ \\t]*)\\{\\{\\s*(${REPLY_VARIABLES.join('|')})\\s*\\}\\}`, 'gi');
const KNOWN: ReadonlySet<string> = new Set(REPLY_VARIABLES);

/** The same variables with their labels, for `VariableField`. */
export function replyVariables(tr: Translate): Pick<StepVariables, 'choices' | 'known'> {
  const label = { nome: 'flow.contactsName', atendente: 'departments.attendantsName' } as const;
  return {
    choices: REPLY_VARIABLES.map((name) => ({ name, label: tr(label[name]) })),
    known: KNOWN,
  };
}

/**
 * The names in a reply (criterion 8), by the rule of the bot's texts: an empty one also takes the
 * comma or space before it. Any other `{{...}}` stays as it was written, for the person to see.
 */
export function fillReply(text: string, names: { contact: string | null; attendant: string }) {
  return text.replace(FILLED, (_, before: string, key: string) => {
    const value = (key.toLowerCase() === 'nome' ? names.contact : names.attendant)?.trim();
    return value ? before + value : '';
  });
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

export function quickReplyErrorText(tr: Translate, code: string | undefined): string {
  switch (code) {
    case 'invalid_quick_reply':
      return tr('inbox.useAShortcutOfUpTo');
    case 'name_taken':
      return tr('inbox.aReplyWithThisShortcutAlready');
    case 'limit_reached':
      return tr('inbox.thisWorkspaceAlreadyHas200Quick');
    case 'forbidden':
      return tr('common.youDontHavePermissionToDo');
    case 'not_found':
      return tr('inbox.thisReplyNoLongerExistsRefresh');
    default:
      return tr('common.somethingWentWrongTryAgain');
  }
}

/** Workspaces whose quick replies this person writes (criterion 3). */
export const managedWorkspaces = (me: Me): Me['workspaces'] =>
  me.workspaces.filter((c) => c.role === 'admin');

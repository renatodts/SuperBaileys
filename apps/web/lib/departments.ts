// Departments of the inbox (58-inbox-queues). Pure rules of the screens; the api checks them again.

import type { EntryMode } from './bots';
import type { Translate } from './i18n';
import { joinNames } from './join-names';

export interface DepartmentBot {
  id: string;
  name: string;
  active: boolean;
  entryMode: EntryMode;
  entryMinutes: number | null;
}

export interface Department {
  id: string;
  workspaceId: string;
  name: string;
  /** Round-robin: free conversations go to who is available. */
  autoAssign: boolean;
  maxOpen: number;
  members: { id: string; name: string }[];
  /** `bot`: the number's own bot, which the department's goes before (75-queue-bot). */
  numbers: { id: string; label: string; bot?: string }[];
  /** Answers who enters the department until a person takes over (75-queue-bot). */
  bot: DepartmentBot | null;
  /** Flows that send conversations here; only in the list of one workspace. */
  flows?: string[];
  /** I work in it. */
  mine: boolean;
  /** I am at its limit of open conversations (criterion 23). */
  full: boolean;
}

export const DEPARTMENT_NAME_MAX = 60;
export const MAX_OPEN_DEFAULT = 20;
export const MAX_OPEN_LIMIT = 200;
/** The panel says somebody is using it this often (criterion 10). */
export const PRESENCE_BEAT_MS = 25_000;

/** The inbox's department filter: '' is every conversation. */
export type DepartmentFilter = '' | 'mine' | 'none' | (string & {});

/** The departments the filter offers for the workspace picked, or for all of them (criterion 7). */
export const departmentsOf = (
  departments: readonly Department[],
  workspaceId: string,
): Department[] => departments.filter((q) => !workspaceId || q.workspaceId === workspaceId);

/** Changing the workspace keeps a filter that still means something there. */
export function keepFilter(
  filter: DepartmentFilter,
  departments: readonly Department[],
  workspaceId: string,
): DepartmentFilter {
  const offered = departmentsOf(departments, workspaceId);
  if (offered.length === 0) return '';
  if (filter === '' || filter === 'mine' || filter === 'none') return filter;
  return offered.some((q) => q.id === filter) ? filter : '';
}

/** Departments (and tags) of two workspaces may share a name: with more than one in the list, it says whose. */
export function departmentLabel(
  q: { name: string; workspaceId: string },
  offered: readonly { workspaceId: string }[],
  workspaces: readonly { id: string; name: string }[],
): string {
  if (offered.every((o) => o.workspaceId === q.workspaceId)) return q.name;
  const co = workspaces.find((c) => c.id === q.workspaceId)?.name;
  return co ? `${q.name} · ${co}` : q.name;
}

/** "Receive conversations" shows to who is in a department with round-robin (criterion 18). */
export const receivesByTurns = (departments: readonly Department[]): boolean =>
  departments.some((q) => q.mine && q.autoAssign);

/** Said beside the switch when nothing new comes: it is off, or at the open limit (criterion 23). */
export function fullText(
  tr: Translate,
  departments: readonly Department[],
  receiving: boolean,
): string | null {
  if (!receiving) return tr('departments.notReceiving');
  if (!departments.some((q) => q.full)) return null;
  return tr('departments.youAreAtTheLimitOf');
}

/** People as chips; two with one name get a number, so each can be picked. */
export function peopleChips(people: readonly { id: string; name: string }[]) {
  const seen = new Map<string, number>();
  return people.map((p) => {
    const key = p.name.trim().toLowerCase();
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return { id: p.id, label: n > 1 ? `${p.name} (${n})` : p.name };
  });
}

/** Beside a department in the transfer dialog: its bot writes to the customer. Nothing while it is off. */
export function departmentBotText(
  tr: Translate,
  bot: DepartmentBot | null | undefined,
): string | null {
  if (!bot?.active) return null;
  if (bot.entryMode === 'off_hours') return tr('departments.botAnswersOffHours', { bot: bot.name });
  if (bot.entryMode === 'after_minutes') {
    return tr('departments.botAnswersAfter', { bot: bot.name, minutes: bot.entryMinutes ?? 5 });
  }
  return tr('departments.botAnswersUntil', { bot: bot.name });
}

/** Under the bot picked for a department: what changes, and for which numbers. */
export function departmentBotHint(
  tr: Translate,
  bot: { active: boolean } | undefined,
  numbers: readonly { label: string; bot?: string }[],
): string {
  if (!bot) return tr('departments.botHintNone');
  const own = numbers.filter((n) => n.bot).map((n) => n.label);
  return [
    tr('departments.botHintPicked'),
    ...(own.length ? [tr('departments.botHintInstead', { numbers: joinNames(tr, own) })] : []),
    ...(bot.active ? [] : [tr('departments.botHintOff')]),
  ].join(' ');
}

export function departmentErrorText(tr: Translate, code: string | undefined): string {
  switch (code) {
    case 'invalid_department':
      return tr('departments.useANameOfUpTo', {
        departmentnamemax: DEPARTMENT_NAME_MAX,
        maxopenlimit: MAX_OPEN_LIMIT,
      });
    case 'invalid_assignee':
      return tr('departments.oneOfThePeopleNoLonger');
    case 'invalid_agent':
      return tr('departments.botNoLongerExists');
    case 'name_taken':
      return tr('departments.aDepartmentWithThisNameAlready');
    case 'limit_reached':
      return tr('departments.thisWorkspaceAlreadyHas50Departments');
    case 'forbidden':
      return tr('common.youDontHavePermissionToDo');
    case 'not_found':
      return tr('departments.thisDepartmentNoLongerExistsRefresh');
    default:
      return tr('common.couldntFinishTryAgain');
  }
}

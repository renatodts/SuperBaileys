// Queues of the inbox (58-inbox-queues). Pure rules of the screens; the api checks them again.

import type { EntryMode } from './bots';
import type { Translate } from './i18n';
import { joinNames } from './join-names';

export interface QueueBot {
  id: string;
  name: string;
  active: boolean;
  entryMode: EntryMode;
  entryMinutes: number | null;
}

export interface Queue {
  id: string;
  workspaceId: string;
  name: string;
  /** Round-robin: free conversations go to who is available. */
  autoAssign: boolean;
  maxOpen: number;
  members: { id: string; name: string }[];
  /** `bot`: the number's own bot, which the queue's goes before (75-queue-bot). */
  numbers: { id: string; label: string; bot?: string }[];
  /** Answers who enters the queue until a person takes over (75-queue-bot). */
  bot: QueueBot | null;
  /** Flows that send conversations here; only in the list of one workspace. */
  flows?: string[];
  /** I work in it. */
  mine: boolean;
  /** I am at its limit of open conversations (criterion 23). */
  full: boolean;
}

export const QUEUE_NAME_MAX = 60;
export const MAX_OPEN_DEFAULT = 20;
export const MAX_OPEN_LIMIT = 200;
/** The panel says somebody is using it this often (criterion 10). */
export const PRESENCE_BEAT_MS = 25_000;

/** The inbox's queue filter: '' is every conversation. */
export type QueueFilter = '' | 'mine' | 'none' | (string & {});

/** The queues the filter offers for the workspace picked, or for all of them (criterion 7). */
export const queuesOf = (queues: readonly Queue[], workspaceId: string): Queue[] =>
  queues.filter((q) => !workspaceId || q.workspaceId === workspaceId);

/** Changing the workspace keeps a filter that still means something there. */
export function keepFilter(
  filter: QueueFilter,
  queues: readonly Queue[],
  workspaceId: string,
): QueueFilter {
  const offered = queuesOf(queues, workspaceId);
  if (offered.length === 0) return '';
  if (filter === '' || filter === 'mine' || filter === 'none') return filter;
  return offered.some((q) => q.id === filter) ? filter : '';
}

/** Queues (and tags) of two workspaces may share a name: with more than one in the list, it says whose. */
export function queueLabel(
  q: { name: string; workspaceId: string },
  offered: readonly { workspaceId: string }[],
  workspaces: readonly { id: string; name: string }[],
): string {
  if (offered.every((o) => o.workspaceId === q.workspaceId)) return q.name;
  const co = workspaces.find((c) => c.id === q.workspaceId)?.name;
  return co ? `${q.name} · ${co}` : q.name;
}

/** "Receive conversations" shows to who is in a queue with round-robin (criterion 18). */
export const receivesByTurns = (queues: readonly Queue[]): boolean =>
  queues.some((q) => q.mine && q.autoAssign);

/** Said beside the switch when nothing new comes: it is off, or at the open limit (criterion 23). */
export function fullText(
  tr: Translate,
  queues: readonly Queue[],
  receiving: boolean,
): string | null {
  if (!receiving) return tr('queues.notReceiving');
  if (!queues.some((q) => q.full)) return null;
  return tr('queues.youAreAtTheLimitOf');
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

/** Beside a queue in the transfer dialog: its bot writes to the customer. Nothing while it is off. */
export function queueBotText(tr: Translate, bot: QueueBot | null | undefined): string | null {
  if (!bot?.active) return null;
  if (bot.entryMode === 'off_hours') return tr('queues.botAnswersOffHours', { bot: bot.name });
  if (bot.entryMode === 'after_minutes') {
    return tr('queues.botAnswersAfter', { bot: bot.name, minutes: bot.entryMinutes ?? 5 });
  }
  return tr('queues.botAnswersUntil', { bot: bot.name });
}

/** Under the bot picked for a queue: what changes, and for which numbers. */
export function queueBotHint(
  tr: Translate,
  bot: { active: boolean } | undefined,
  numbers: readonly { label: string; bot?: string }[],
): string {
  if (!bot) return tr('queues.botHintNone');
  const own = numbers.filter((n) => n.bot).map((n) => n.label);
  return [
    tr('queues.botHintPicked'),
    ...(own.length ? [tr('queues.botHintInstead', { numbers: joinNames(tr, own) })] : []),
    ...(bot.active ? [] : [tr('queues.botHintOff')]),
  ].join(' ');
}

export function queueErrorText(tr: Translate, code: string | undefined): string {
  switch (code) {
    case 'invalid_queue':
      return tr('queues.useANameOfUpTo', {
        queuenamemax: QUEUE_NAME_MAX,
        maxopenlimit: MAX_OPEN_LIMIT,
      });
    case 'invalid_assignee':
      return tr('queues.oneOfThePeopleNoLonger');
    case 'invalid_agent':
      return tr('queues.botNoLongerExists');
    case 'name_taken':
      return tr('queues.aQueueWithThisNameAlready');
    case 'limit_reached':
      return tr('queues.thisWorkspaceAlreadyHas50Queues');
    case 'forbidden':
      return tr('common.youDontHavePermissionToDo');
    case 'not_found':
      return tr('queues.thisQueueNoLongerExistsRefresh');
    default:
      return tr('common.couldntFinishTryAgain');
  }
}

/**
 * The texts of a number's history sync block (28-history-progress criteria 12-14, 16, 18). The
 * state itself is decided by the api (`historyProgressOf` in `@superbaileys/db`); this only words it.
 */

import { timeText } from './dates';
import type { Translate } from './i18n';

export type HistoryProgressState = 'none' | 'running' | 'waiting' | 'paused' | 'done' | 'error';

export interface HistoryProgress {
  numberId: string;
  state: HistoryProgressState;
  conversations: number;
  messages: number;
  lastBatchAt: string | null;
  pending: number;
  failed: number;
  requestsUsed: number;
  requestsPerHour: number;
  adminPerHour: number;
  waitCap: number | null;
  nextWindowAt: string | null;
}

export const historyProgressError = (tr: Translate) => tr('numbers.couldntLoadTheHistoryProgress');

export function historyStateText(tr: Translate, p: HistoryProgress): string {
  switch (p.state) {
    case 'running':
      return tr('numbers.syncing');
    case 'waiting':
      return tr('numbers.waitingHourlyLimitReachedRequestsusedOf', {
        requestsUsed: p.requestsUsed,
        waitCap: p.waitCap ?? p.requestsPerHour,
      });
    case 'paused':
      return tr('numbers.pausedNumberDisconnected');
    case 'done':
      return tr('numbers.finished');
    case 'error':
      return tr('numbers.finishedWithFailures');
    default:
      return tr('numbers.noHistorySyncedYet');
  }
}

/** "<n> conversations · <m> messages brought", singular for 1 (criterion 18). */
export const historyBroughtText = (
  tr: Translate,
  p: Pick<HistoryProgress, 'conversations' | 'messages'>,
) => tr('numbers.broughtSoFar', { conversations: p.conversations, messages: p.messages });

/** "Requests to the phone in the last hour: <used> of <per hour>", in the "Details" dialog (48-screen-layout). */
export const historyRequestsText = (
  tr: Translate,
  p: Pick<HistoryProgress, 'requestsUsed' | 'requestsPerHour'>,
) =>
  tr('numbers.requestsInTheLastHourRequestsused', {
    requestsUsed: p.requestsUsed,
    requestsPerHour: p.requestsPerHour,
  });

/** The number card's one history line: "History: <state> · <n conversations>", without the count while there is none (criterion 15). */
export const historyLineText = (tr: Translate, p: HistoryProgress) =>
  p.state === 'none' && p.conversations === 0
    ? historyStateText(tr, p)
    : tr('numbers.historyHistorystateConversationsConversation', {
        historyState: historyStateText(tr, p),
        conversations: p.conversations,
      });

export const historyPendingText = (tr: Translate, n: number) =>
  tr('numbers.nConversationInTheQueue', { n });

export const historyFailedText = (tr: Translate, n: number) =>
  tr('numbers.nConversationWithoutAnAnswerFrom', { n });

export const historyFailedHint = (tr: Translate, canManage: boolean) =>
  canManage ? tr('numbers.checkThatThePhoneIsOn') : tr('numbers.checkThatThePhoneIsOn2');

/** "Resumes at HH:MM", in the browser's local time (criterion 13). */
export const historyResumeText = (tr: Translate, iso: string) =>
  tr('numbers.resumesAtTime', { time: timeText(tr, iso) });

/** Whether the page keeps refetching every 30 s (criterion 15). */
export const historyLive = (p: Pick<HistoryProgress, 'state'>) =>
  p.state === 'running' || p.state === 'waiting';

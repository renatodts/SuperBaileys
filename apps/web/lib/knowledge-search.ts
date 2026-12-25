// The choice of how a knowledge base is searched (132-knowledge-by-meaning, AD-152): what the api answers and
// its texts. Rules live in `@superbaileys/db` knowledge-search.ts.

import { dayTimeText } from './dates';
import type { Translate } from './i18n';

export interface KnowledgeSearchSetting {
  workspaceId: string;
  /** Null: off, by words alone. */
  connectionId: string | null;
  model: string;
  documents: number;
  ready: number;
  error: string | null;
  retryAt: string | null;
}

export type SearchState =
  | { kind: 'off' | 'empty' | 'preparing' | 'ready' }
  /** `limit`: the connection's month is spent; `key`: its key was refused. Who owns it puts it right. */
  | { kind: 'stopped' | 'limit' | 'key'; text: string };

const keyRefused = (code: string | null | undefined) =>
  code === 'ai_auth' || code === 'ai_key_unreadable';

/** What the line under the form says of the choice that is saved (criterion 18). */
export function searchState(tr: Translate, s: KnowledgeSearchSetting): SearchState {
  if (!s.connectionId) return { kind: 'off' };
  if (s.documents === 0) return { kind: 'empty' };
  if (s.error === 'budget_exhausted') {
    return { kind: 'limit', text: tr('knowledge.searchLimitReached') };
  }
  if (s.error === 'ai_quota_exhausted' && s.retryAt) {
    return {
      kind: 'stopped',
      text: tr('knowledge.searchQuotaEnded', { time: dayTimeText(tr, s.retryAt) }),
    };
  }
  if (keyRefused(s.error)) return { kind: 'key', text: tr('knowledge.searchKeyRefused') };
  if (s.error) {
    const why =
      s.error === 'ai_model_not_found'
        ? tr('knowledge.searchModelNotFound')
        : tr('knowledge.searchNotAnswering');
    return { kind: 'stopped', text: `${why} ${tr('knowledge.agentsSearchByWords')}` };
  }
  return { kind: s.ready < s.documents ? 'preparing' : 'ready' };
}

/** Why a choice was not saved: it is tried with the provider first (criterion 6). */
export function searchErrorText(
  tr: Translate,
  code: string | undefined,
  body: Record<string, unknown> = {},
  shared = false,
): string {
  if (keyRefused(code)) {
    const next = tr(shared ? 'knowledge.platformFixesTheKey' : 'knowledge.checkTheKeyThere');
    return `${tr('knowledge.searchKeyRefused')} ${next}`;
  }
  switch (code) {
    case 'model_required':
    case 'invalid_model':
      return tr('transcription.invalidModel');
    case 'no_embeddings':
    case 'ai_model_not_found':
      return tr('knowledge.searchModelNotFound');
    case 'connection_not_found':
      return tr('transcription.aiConnectionNotFound');
    case 'ai_quota_exhausted':
      return tr('knowledge.searchQuotaEndedToTry');
    case 'ai_provider_error':
    case 'ai_bad_response':
      return typeof body.message === 'string' && body.message
        ? tr('knowledge.searchRefusedToTry', { message: body.message })
        : tr('knowledge.searchModelNotFound');
    case 'ai_timeout':
    case 'ai_unreachable':
    case 'ai_rate_limited':
    case 'blocked_url':
      return tr('knowledge.searchTryFailed');
    case 'forbidden':
      return tr('common.youDontHavePermissionToDo');
    default:
      return tr('common.couldntFinishTryAgain');
  }
}

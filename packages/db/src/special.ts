import { createHash } from 'node:crypto';
import type { WaSpecial } from '@superbaileys/shared';

// Special messages as the inbox stores and shows them (62-special-messages, AD-081):
// `payload.special` is the structure of a menu, poll, event or contact card, `payload.votes` the
// newest vote of each voter of a poll.

export interface StoredVote {
  options: string[];
  /** When the person voted: an older vote never replaces it. */
  at: string;
}
export type StoredVotes = Record<string, StoredVote>;

export interface PollVoteInput {
  voter: string;
  voterAlt?: string | undefined;
  hashes: string[];
  at: string;
}

/** What the timeline gets: the structure, with the votes of each option of a poll. */
export type SpecialView = WaSpecial & { votes?: number[] };

const hashOf = (option: string) => createHash('sha256').update(option).digest('hex');

/** What an unread first vote or a vote's preview says (criterion 16). */
export const votePreview = (options: string[]) => `Votou: ${options.join(', ')}`.slice(0, 120);

/**
 * One vote over the ones stored (criterion 15): null when it is not newer than the voter's last
 * one. A removed vote stays as an empty entry, so a late older vote cannot bring it back.
 */
export function applyVote(
  poll: Extract<WaSpecial, { type: 'poll' }>,
  votes: StoredVotes,
  v: PollVoteInput,
): { votes: StoredVotes; options: string[]; previous: StoredVote | null } | null {
  const ids = [v.voter, ...(v.voterAlt ? [v.voterAlt] : [])];
  const known = ids.filter((id) => Object.hasOwn(votes, id));
  const previous = known
    .map((id) => votes[id] as StoredVote)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  if (previous && Date.parse(previous.at) >= Date.parse(v.at)) return null;
  const chosen = new Set(v.hashes);
  const options = poll.options.filter((o) => chosen.has(hashOf(o)));
  // only an empty vote removes one; a vote for an option we do not know says nothing
  if (chosen.size > 0 && options.length === 0) return null;
  const rest = Object.fromEntries(Object.entries(votes).filter(([id]) => !ids.includes(id)));
  return {
    votes: { ...rest, [v.voter]: { options, at: v.at } },
    options,
    previous: previous ?? null,
  };
}

/** `payload.special` for the panel: null when the message was deleted. */
export function specialView(payload: unknown, deleted: boolean): SpecialView | null {
  const p = payload as { special?: WaSpecial; votes?: StoredVotes; history?: boolean } | null;
  if (deleted || !p?.special) return null;
  if (p.special.type !== 'poll') return p.special;
  // synced history brings no votes: no count is better than a wrong zero
  if (p.history && !p.votes) return p.special;
  const cast = Object.values(p.votes ?? {});
  return {
    ...p.special,
    votes: p.special.options.map((o) => cast.filter((v) => v.options.includes(o)).length),
  };
}

export const isPhoneOnly = (payload: unknown): boolean =>
  (payload as { special?: WaSpecial } | null)?.special?.type === 'phone_only';

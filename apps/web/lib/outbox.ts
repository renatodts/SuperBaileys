// The files of each conversation and the batch being sent (59-inbox-media-v2 criteria 11, 13-16,
// 21). Held by the inbox, above the open conversation, so a batch goes on when the person opens
// another one. No React and no fetch here: the requests are given, and the rules are tested.
import { captionIndex, defaultSendAs, fallbackFor, type SendAs } from './attachments';
import { keepIdAfter } from './composer';
import type { PickedMention } from './groups';

/** A text taken out of the box: as typed (to give back) and as the api gets it. */
export interface Words {
  taken: string;
  picks: PickedMention[];
  text: string;
  mentions: string[];
  mentionAll: boolean;
}

/** A text sent as its own message after the files; `retry` when it keeps the id of a failed one. */
export interface OwnText extends Words {
  posted: string;
  clientMessageId: string;
  retry: boolean;
}

/** One upload exactly as it was asked for, so a repeat is the same message (criterion 15). */
export interface Frozen<Q> {
  clientMessageId: string;
  as: SendAs;
  caption: Words | null;
  quote: Q | null;
}

export interface Attachment<Q> {
  key: string;
  file: File;
  as: SendAs;
  /** Set when the answer was lost: it goes again as it was, or is removed. */
  frozen: Frozen<Q> | null;
}

/** What goes back to the composer: text in front of what was typed, the quote, the retry's id. */
export interface Returned<Q> {
  text: string;
  picks: PickedMention[];
  quote: Q | null;
  retry: { text: string; clientMessageId: string } | null;
}

export interface Draft<Q> {
  id: string;
  /** Who the conversation is with, for the notice shown elsewhere. */
  name: string;
  files: Attachment<Q>[];
  /** The file being sent, from 1; `at` is past `of` while the text of its own goes. */
  sending: { at: number; of: number; waiting: boolean } | null;
  error: string | null;
  /** The batch stopped and nobody has seen it yet (criterion 21). */
  unseen: boolean;
  /** Messages accepted so far: the open conversation refreshes when it grows. */
  accepted: number;
  returned: Returned<Q> | null;
}

export interface OutboxDeps<Q> {
  upload: (conversationId: string, file: File, as: Frozen<Q>) => Promise<unknown>;
  postText: (conversationId: string, text: OwnText, quote: Q | null) => Promise<unknown>;
  /** The words for a failed request. */
  explain: (err: unknown) => string;
  newId?: () => string;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** A busy converter is waited for, not a failure (criterion 16). */
export const BUSY_WAIT_MS = 10_000;
export const BUSY_LIMIT_MS = 3 * 60_000;

const statusOf = (err: unknown) => (err as { status?: unknown } | null)?.status;
const codeOf = (err: unknown) => (err as { code?: string } | null)?.code;

/** Text given back goes in front of what was typed since, on its own line. */
export function inFront(back: string, typed: string): string {
  return back && typed && !/\s$/.test(back) && !/^\s/.test(typed)
    ? `${back}\n${typed}`
    : back + typed;
}

export class Outbox<Q> {
  private readonly drafts = new Map<string, Draft<Q>>();
  private readonly listeners = new Set<() => void>();
  private all: Draft<Q>[] = [];
  private readonly newId: () => string;
  private readonly wait: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(private readonly deps: OutboxDeps<Q>) {
    this.newId = deps.newId ?? (() => crypto.randomUUID());
    this.wait = deps.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = deps.now ?? Date.now;
  }

  subscribe = (f: () => void): (() => void) => {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  };

  /** Every conversation with something to keep; the same array until something changes. */
  list = (): Draft<Q>[] => this.all;

  get = (id: string): Draft<Q> | undefined => this.drafts.get(id);

  /** Whether closing the page would lose files (criterion 21). */
  hasWork(): boolean {
    return this.all.some((d) => d.sending !== null || d.files.length > 0);
  }

  add(id: string, name: string, files: readonly File[], message: string | null): void {
    const d = this.draft(id, name);
    if (d.sending) return;
    const added = files.map((file) => ({
      key: this.newId(),
      file,
      as: defaultSendAs(file.type),
      frozen: null,
    }));
    this.set(id, { name, files: [...d.files, ...added], error: message });
  }

  remove(id: string, key: string): void {
    const d = this.drafts.get(id);
    const a = d?.files.find((f) => f.key === key);
    if (!d || d.sending || !a) return;
    this.set(id, { files: d.files.filter((f) => f !== a), error: null });
    if (a.frozen) this.giveBack(id, a.frozen.caption, a.frozen.quote);
  }

  setAs(id: string, key: string, as: SendAs): void {
    const d = this.drafts.get(id);
    if (!d || d.sending) return;
    this.set(id, {
      files: d.files.map((f) => (f.key === key && !f.frozen ? { ...f, as } : f)),
      error: null,
    });
  }

  /** The timeline shows these messages: a file whose answer was lost did go (criterion 15). */
  settle(id: string, clientMessageIds: ReadonlySet<string>): void {
    const d = this.drafts.get(id);
    if (!d || d.sending) return;
    const files = d.files.filter(
      (f) => !f.frozen || !clientMessageIds.has(f.frozen.clientMessageId),
    );
    if (files.length !== d.files.length) this.set(id, { files, error: null });
  }

  /** The person has the conversation open: the notice elsewhere is over. */
  seen(id: string): void {
    if (this.drafts.get(id)?.unseen) this.set(id, { unseen: false });
  }

  /** Another message is being sent: the reason of the last stop is old news. */
  clearError(id: string): void {
    if (this.drafts.get(id)?.error) this.set(id, { error: null });
  }

  /**
   * The conversation was joined into another one (60-contact-merge criterion 11): its files and
   * returned text go along. A running batch stays until it stops; opening it then moves the rest.
   */
  move(from: string, to: string): void {
    const d = this.drafts.get(from);
    const there = this.draft(to);
    if (!d || from === to || d.sending || there.sending) return;
    this.drafts.delete(from);
    this.set(to, {
      name: there.name || d.name,
      files: [...there.files, ...d.files],
      error: d.error ?? there.error,
      returned:
        there.returned && d.returned
          ? {
              ...d.returned,
              text: inFront(d.returned.text, there.returned.text),
              picks: [...d.returned.picks, ...there.returned.picks],
            }
          : (d.returned ?? there.returned),
    });
  }

  /** What the composer must take back, once. */
  takeReturned(id: string): Returned<Q> | null {
    const back = this.drafts.get(id)?.returned ?? null;
    if (back) this.set(id, { returned: null });
    return back;
  }

  /** Text typed beside files or a running batch, kept when the conversation is left. */
  keepText(
    id: string,
    text: string,
    picks: PickedMention[],
    retry: Returned<Q>['retry'] = null,
  ): void {
    const d = this.drafts.get(id);
    if (!d || !text || (!d.sending && d.files.length === 0)) return;
    const r = d.returned;
    this.set(id, {
      returned: {
        text: inFront(r?.text ?? '', text),
        picks: [...(r?.picks ?? []), ...picks],
        quote: r?.quote ?? null,
        retry: r?.retry ?? retry,
      },
    });
  }

  /** Where the text of the box goes with the files as they are now (criterion 13). */
  carriesText(id: string, text: string): boolean {
    const files = this.drafts.get(id)?.files ?? [];
    return captionIndex(files.map(plain), text) !== null;
  }

  /**
   * Sends the files in order, one request at a time (criteria 13-16). The text is given either as
   * a caption or as a message of its own, by `carriesText`. A second call while one runs does
   * nothing.
   */
  async start(
    id: string,
    name: string,
    words: { caption: Words | null; own: OwnText | null; quote: Q | null },
  ): Promise<void> {
    const d = this.draft(id, name);
    if (d.sending || d.files.length === 0) return;
    const at = words.caption ? captionIndex(d.files.map(plain), words.caption.text) : null;
    const captioned = at === null ? null : (d.files[at]?.key ?? null);
    let { caption, quote } = words;
    const queue = d.files;
    const of = queue.length;
    this.set(id, { name, error: null, unseen: false, sending: { at: 1, of, waiting: false } });
    for (const [i, a] of queue.entries()) {
      let send = a.frozen;
      if (!send) {
        // the caption and the quote now belong to this file, whatever happens to it
        const mine = a.key === captioned ? caption : null;
        if (mine) caption = null;
        send = { clientMessageId: this.newId(), as: a.as, caption: mine, quote };
        quote = null;
      }
      this.set(id, { sending: { at: i + 1, of, waiting: false } });
      const err = await this.upload(id, a.file, send, i + 1, of);
      if (!err) {
        const now = this.draft(id, name);
        this.set(id, {
          files: now.files.filter((f) => f.key !== a.key),
          accepted: now.accepted + 1,
        });
        continue;
      }
      this.stopAt(id, a, send, err.error);
      this.giveBack(id, caption ?? words.own, quote, retryOf(words.own, false));
      return;
    }
    if (words.own) {
      this.set(id, { sending: { at: of + 1, of, waiting: false } });
      try {
        await this.deps.postText(id, words.own, quote);
        quote = null;
        this.set(id, { accepted: this.draft(id, name).accepted + 1 });
      } catch (error) {
        this.set(id, { sending: null, error: this.deps.explain(error), unseen: true });
        this.giveBack(id, words.own, quote, retryOf(words.own, keepIdAfter(error)));
        return;
      }
    }
    this.set(id, { sending: null });
    // every file was a repeat with its own quote, and no text: the quote is still to be used
    if (quote || caption) this.giveBack(id, caption, quote);
  }

  /** One file, waiting while the converter is busy; the error in a box, or null when it went. */
  private async upload(
    id: string,
    file: File,
    send: Frozen<Q>,
    at: number,
    of: number,
  ): Promise<{ error: unknown } | null> {
    const began = this.now();
    for (;;) {
      try {
        await this.deps.upload(id, file, send);
        return null;
      } catch (error) {
        const busy = statusOf(error) === 503 && codeOf(error) === 'busy';
        if (!busy || this.now() - began + BUSY_WAIT_MS > BUSY_LIMIT_MS) return { error };
        this.set(id, { sending: { at, of, waiting: true } });
        await this.wait(BUSY_WAIT_MS);
      }
    }
  }

  private stopAt(id: string, a: Attachment<Q>, send: Frozen<Q>, error: unknown): void {
    // The api looks for the id before anything else, so a refusal means there is no such message;
    // only a session that ended says nothing about a file whose answer was lost before.
    const lost = keepIdAfter(error) || (a.frozen !== null && statusOf(error) === 401);
    const fallback = lost ? null : fallbackFor(codeOf(error), a.file.type);
    const files = this.draft(id).files.map((f) =>
      f.key === a.key ? { ...f, as: fallback ?? f.as, frozen: lost ? send : null } : f,
    );
    this.set(id, { files, sending: null, error: this.deps.explain(error), unseen: true });
    if (!lost) this.giveBack(id, send.caption, send.quote);
  }

  private giveBack(
    id: string,
    words: Words | null,
    quote: Q | null,
    retry: Returned<Q>['retry'] = null,
  ): void {
    if (!words && !quote) return;
    const r = this.draft(id).returned;
    this.set(id, {
      returned: {
        text: inFront(words?.taken ?? '', r?.text ?? ''),
        picks: [...(words?.picks ?? []), ...(r?.picks ?? [])],
        quote: quote ?? r?.quote ?? null,
        retry: retry ?? r?.retry ?? null,
      },
    });
  }

  private draft(id: string, name = ''): Draft<Q> {
    return (
      this.drafts.get(id) ?? {
        id,
        name,
        files: [],
        sending: null,
        error: null,
        unseen: false,
        accepted: 0,
        returned: null,
      }
    );
  }

  private set(id: string, patch: Partial<Draft<Q>>): void {
    this.drafts.set(id, { ...this.draft(id), ...patch });
    this.all = [...this.drafts.values()];
    for (const f of this.listeners) f();
  }
}

const plain = <Q>(f: Attachment<Q>) => ({ as: f.as, frozen: f.frozen !== null });

/** The id a returned text keeps: it failed without an answer, now or in an earlier send. */
function retryOf<Q>(own: OwnText | null, lost: boolean): Returned<Q>['retry'] {
  return own && (lost || own.retry)
    ? { text: own.posted, clientMessageId: own.clientMessageId }
    : null;
}

// The composer's single primary button (10-chat-voice-deals S1). Pure, so the rule is tested.
import type { Translate } from './i18n';
import { remainingText } from './shortcuts';

export type RecorderState = 'idle' | 'starting' | 'recording';

export type ComposerAction = 'note' | 'send' | 'record' | 'send-voice';

/**
 * What the primary button does (criterion 1): a note while "Internal note" is on (never audio),
 * the voice note while recording, a send when there is text or a file, otherwise record.
 */
export function composerAction(s: {
  noteMode: boolean;
  text: string;
  hasFile: boolean;
  recorder: RecorderState;
}): ComposerAction {
  if (s.noteMode) return 'note';
  if (s.recorder !== 'idle') return 'send-voice';
  if (s.text.trim() || s.hasFile) return 'send';
  return 'record';
}

/** Whether the primary button is disabled (criteria 3a, 8). */
export function composerDisabled(s: {
  action: ComposerAction;
  busy: boolean;
  canReply: boolean;
  text: string;
  recorder: RecorderState;
}): boolean {
  if (s.busy) return true;
  if (s.action === 'note') return !s.text.trim();
  if (!s.canReply) return true;
  // the microphone is still opening: a second press must not open another one (criterion 3a)
  return s.action === 'send-voice' && s.recorder === 'starting';
}

export const composerLabels = (tr: Translate): Record<ComposerAction, string> => ({
  note: tr('inbox.saveNote'),
  send: tr('common.send'),
  record: tr('inbox.recordAudio'),
  'send-voice': tr('common.send'),
});

/**
 * What a text send posts (17-chat-focus-keys fix pass, review finding 1). After a send failed with
 * a 5xx or a network error (`failed` is its text), a retry posts exactly that text under the same
 * `clientMessageId`, so what was typed after it stays in the box for the next message. If the
 * failed text was edited, it is a new message.
 */
export function textToSend(
  current: string,
  failed: string | null,
): { text: string; retry: boolean } {
  if (failed !== null && current.startsWith(failed)) return { text: failed, retry: true };
  return { text: current, retry: false };
}

/**
 * What a press of Enter takes out of the box (31-enter-race criteria 1, 2). The posted text (the
 * retry part after a failure, else the whole box) leaves the box at the press, before any request,
 * so a key typed while the request runs is never mixed with it. `taken` is what left, separator
 * included, so a failure can put it back exactly; `rest` is what stays in the box.
 */
export function takeText(
  box: string,
  failed: string | null,
): { posted: string; retry: boolean; taken: string; rest: string } {
  const pick = textToSend(box, failed);
  const rest = remainingText(box, pick.text);
  return {
    posted: pick.text,
    retry: pick.retry,
    taken: box.slice(0, box.length - rest.length),
    rest,
  };
}

/** The box after a failed send (31-enter-race criterion 2): what was taken, then what was typed since. */
export function restoreText(taken: string, current: string): string {
  return taken + current;
}

/**
 * The `clientMessageId` of each send of the composer (32-chat-deals-ids criteria 4-7). The text
 * route and the upload route each keep their own, so an upload never carries the id of a text
 * that failed (the api would refuse one of the two, 04-inbox-media break H4) and a text retry
 * never carries a file's. A send that failed with a 5xx or a network error keeps its id for the
 * retry of the same text or the same attachment (`Blob` identity); anything else draws a new one.
 */
export class SendIds {
  private textId: string | null = null;
  private fileId: { of: Blob; id: string } | null = null;

  constructor(private readonly newId: () => string = () => crypto.randomUUID()) {}

  /** The id of a text send; `retry` is `takeText`'s verdict (17's retry rule). */
  text(retry: boolean): string {
    if (!retry || !this.textId) this.textId = this.newId();
    return this.textId;
  }

  /** After a text send: `keep` when it failed with a 5xx or a network error. */
  textDone(keep: boolean): void {
    if (!keep) this.textId = null;
  }

  /** A text a batch of files gave back after no answer: its retry keeps the id (59: 13). */
  keepText(id: string): void {
    this.textId = id;
  }

  /** The id of an upload of `blob`; the same attachment after a kept failure gets its id back. */
  file(blob: Blob): string {
    if (this.fileId?.of !== blob) this.fileId = { of: blob, id: this.newId() };
    return this.fileId.id;
  }

  /** After an upload: `keep` when it failed with a 5xx or a network error. */
  fileDone(blob: Blob, keep: boolean): void {
    if (!keep || this.fileId?.of !== blob) this.fileId = null;
  }
}

/**
 * The id of a send made in a dialog: the same content after a kept failure gets its id back, so a
 * retry never sends it twice (62-special-messages criterion 13).
 */
export class ContentId {
  private last: { content: string; id: string } | null = null;

  constructor(private readonly newId: () => string = () => crypto.randomUUID()) {}

  of(content: unknown): string {
    const key = JSON.stringify(content);
    if (this.last?.content !== key) this.last = { content: key, id: this.newId() };
    return this.last.id;
  }

  /** After a send: `keep` when it failed and nobody knows whether it was stored. */
  done(keep: boolean): void {
    if (!keep) this.last = null;
  }
}

/** Whether a failed send keeps its id for a retry: a 5xx or no answer at all (17, 32). */
export function keepIdAfter(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status !== 'number' || status >= 500;
}

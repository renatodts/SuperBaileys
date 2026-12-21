// The composer's single primary button (10-chat-voice-deals S1). Pure, so the rule is tested.
import { remainingText } from './shortcuts';

export type RecorderState = 'idle' | 'starting' | 'recording';

export type ComposerAction = 'note' | 'send' | 'record' | 'send-voice';

/**
 * What the primary button does (criterion 1): a note while "Nota interna" is on (never audio),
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

export const COMPOSER_LABEL: Record<ComposerAction, string> = {
  note: 'Salvar nota',
  send: 'Enviar',
  record: 'Gravar áudio',
  'send-voice': 'Enviar',
};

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

// The composer's single primary button (10-chat-voice-deals S1). Pure, so the rule is tested.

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

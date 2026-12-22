// The poll dialog's rules (62-special-messages criterion 12): WhatsApp's own limits, the same the
// api checks (`waPollSchema`). Pure, covered by test/poll.test.ts.

export const QUESTION_MAX = 255;
export const ANSWER_MAX = 100;
export const ANSWERS_MIN = 2;
export const ANSWERS_MAX = 12;

export interface PollDraft {
  question: string;
  options: string[];
  multiple: boolean;
}

export const answerError = (label: string): string | null =>
  label.trim().length > ANSWER_MAX ? `Cada resposta tem até ${ANSWER_MAX} letras.` : null;

/** The poll ready to send, or null while something is missing. */
export function readyPoll(d: PollDraft): PollDraft | null {
  const question = d.question.trim();
  const options = d.options.map((o) => o.trim()).filter(Boolean);
  if (!question || question.length > QUESTION_MAX) return null;
  if (options.length < ANSWERS_MIN || options.length > ANSWERS_MAX) return null;
  if (new Set(options).size !== options.length || options.some(answerError)) return null;
  return { question, options, multiple: d.multiple };
}

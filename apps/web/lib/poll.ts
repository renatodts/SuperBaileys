// The poll dialog's rules (62-special-messages criterion 12): WhatsApp's own limits, the same the
// api checks (`waPollSchema`). Pure, covered by test/poll.test.ts.

export const QUESTION_MAX = 255;
export const ANSWER_MAX = 100;
export const ANSWERS_MIN = 2;
export const ANSWERS_MAX = 12;

export interface PollDraft {
  question: string;
  /** One per field; blank fields do not count. */
  options: string[];
  multiple: boolean;
}

const filled = (d: PollDraft) => d.options.map((o) => o.trim()).filter(Boolean);

/** What keeps the poll from going, or null. */
export function pollProblem(d: PollDraft): string | null {
  const question = d.question.trim();
  const options = filled(d);
  if (!question) return 'Escreva a pergunta.';
  if (question.length > QUESTION_MAX) return `A pergunta tem até ${QUESTION_MAX} letras.`;
  if (options.length < ANSWERS_MIN) return `Escreva pelo menos ${ANSWERS_MIN} respostas.`;
  if (options.length > ANSWERS_MAX) return `Use até ${ANSWERS_MAX} respostas.`;
  if (options.some((o) => o.length > ANSWER_MAX))
    return `Cada resposta tem até ${ANSWER_MAX} letras.`;
  const twice = options.find((o, i) => options.indexOf(o) !== i);
  return twice ? `A resposta "${twice}" está repetida.` : null;
}

/** The poll ready to send, or null while something is missing. */
export function readyPoll(d: PollDraft): PollDraft | null {
  if (pollProblem(d)) return null;
  return { question: d.question.trim(), options: filled(d), multiple: d.multiple };
}

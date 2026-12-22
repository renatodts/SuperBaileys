// The poll dialog's rules (62-special-messages criterion 12): WhatsApp's own limits, the same the
// api checks (`waPollSchema`). Pure, covered by test/poll.test.ts.

import type { Translate } from './i18n';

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
export function pollProblem(tr: Translate, d: PollDraft): string | null {
  const question = d.question.trim();
  const options = filled(d);
  if (!question) return tr('chat.writeTheQuestion');
  if (question.length > QUESTION_MAX)
    return tr('chat.theQuestionCanHaveUpTo', { questionmax: QUESTION_MAX });
  if (options.length < ANSWERS_MIN)
    return tr('chat.writeAtLeastAnswersminAnswers', { answersmin: ANSWERS_MIN });
  if (options.length > ANSWERS_MAX)
    return tr('chat.useUpToAnswersmaxAnswers', { answersmax: ANSWERS_MAX });
  if (options.some((o) => o.length > ANSWER_MAX))
    return tr('chat.eachAnswerCanHaveUpTo', { answermax: ANSWER_MAX });
  const twice = options.find((o, i) => options.indexOf(o) !== i);
  return twice ? tr('chat.theAnswerTwiceIsRepeated', { twice }) : null;
}

/** The poll ready to send, or null while something is missing. */
export function readyPoll(tr: Translate, d: PollDraft): PollDraft | null {
  if (pollProblem(tr, d)) return null;
  return { question: d.question.trim(), options: filled(d), multiple: d.multiple };
}

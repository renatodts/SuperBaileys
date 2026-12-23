'use client';

import { Modal, Switch } from '@superbaileys/ui';
import { type FormEvent, type KeyboardEvent, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ApiError, api } from '../lib/client';
import { type ContentId, keepIdAfter } from '../lib/composer';
import { errorText } from '../lib/format';
import { ANSWER_MAX, ANSWERS_MAX, pollProblem, QUESTION_MAX, readyPoll } from '../lib/poll';
import { useT } from './i18n';
import { ErrorLine } from './ui';
import { Icon } from './visual';

/**
 * Writes and sends a poll (62-special-messages criterion 12). One field per answer, not chips:
 * answers are long, their order counts, and two of them may differ by one accent only. A refusal
 * keeps what was typed; while it sends, the dialog stays.
 */
export function PollDialog({
  conversationId,
  ids,
  onClose,
  onSent,
}: {
  conversationId: string;
  ids: ContentId;
  onClose: () => void;
  onSent: () => void;
}) {
  const tr = useT();
  const [question, setQuestion] = useState('');
  const [answers, setAnswers] = useState([
    { key: 0, text: '' },
    { key: 1, text: '' },
  ]);
  const [multiple, setMultiple] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  const nextKey = useRef(2);
  const fields = useRef<HTMLFieldSetElement>(null);

  const field = (i: number) => fields.current?.querySelectorAll('input')[i];

  function add() {
    if (answers.length >= ANSWERS_MAX) return;
    const key = nextKey.current++;
    flushSync(() => setAnswers([...answers, { key, text: '' }]));
    field(answers.length)?.focus();
  }

  /** Enter goes to the next field; only the button sends, so a doubled Enter never does. */
  function onEnter(e: KeyboardEvent, i: number) {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (i + 1 < answers.length) field(i + 1)?.focus();
    else if (answers[i]?.text.trim()) add();
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    if (sending.current) return;
    const draft = { question, options: answers.map((a) => a.text), multiple };
    const poll = readyPoll(tr, draft);
    if (!poll) {
      setError(pollProblem(tr, draft));
      return;
    }
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await api(`/conversations/${conversationId}/messages`, {
        method: 'POST',
        body: { poll, clientMessageId: ids.of(poll) },
      });
    } catch (err) {
      ids.done(keepIdAfter(err));
      setError(
        err instanceof ApiError
          ? errorText(tr, err.code, err.body.ownerName as string | undefined)
          : errorText(tr, undefined),
      );
      sending.current = false;
      setBusy(false);
      return;
    }
    ids.done(false);
    onSent();
  }

  const close = () => {
    if (!sending.current) onClose();
  };

  return (
    <Modal
      label={tr('chat.poll')}
      title={tr('chat.poll')}
      onClose={close}
      footer={
        <>
          <button className="primary" type="submit" form="poll-create" disabled={busy}>
            {busy ? tr('chat.sending2') : tr('chat.sendPoll')}
          </button>
          <button type="button" disabled={busy} onClick={close}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      <form
        id="poll-create"
        className="stack"
        onSubmit={send}
        aria-label={tr('chat.poll')}
        noValidate
      >
        <label>
          {tr('common.question')}
          <input
            maxLength={QUESTION_MAX}
            value={question}
            placeholder={tr('chat.eGWhichDayIsBest')}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => onEnter(e, -1)}
          />
        </label>
        <fieldset className="poll-answers" ref={fields}>
          <legend className="field-label">{tr('chat.answers')}</legend>
          {answers.map((a, i) => (
            <div key={a.key}>
              <input
                aria-label={tr('chat.answerI', { i: i + 1 })}
                maxLength={ANSWER_MAX}
                value={a.text}
                onChange={(e) =>
                  setAnswers(
                    answers.map((x) => (x.key === a.key ? { ...x, text: e.target.value } : x)),
                  )
                }
                onKeyDown={(e) => onEnter(e, i)}
              />
              {answers.length > 2 && (
                <button
                  type="button"
                  className="link"
                  aria-label={tr('chat.removeAnswerI', { i: i + 1 })}
                  onClick={() => {
                    flushSync(() => setAnswers(answers.filter((x) => x.key !== a.key)));
                    field(Math.max(0, i - 1))?.focus();
                  }}
                >
                  <Icon name="close" size={16} />
                </button>
              )}
            </div>
          ))}
          {answers.length < ANSWERS_MAX && (
            <button type="button" className="link" onClick={add}>
              {tr('chat.addAnswer')}
            </button>
          )}
        </fieldset>
        <Switch label={tr('chat.allowSeveralAnswers')} checked={multiple} onChange={setMultiple} />
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

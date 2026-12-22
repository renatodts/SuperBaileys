'use client';

import { type Chip, ChipsInput, chipLabels, Modal, Switch } from '@superbaileys/ui';
import { type FormEvent, useRef, useState } from 'react';
import { ApiError, api } from '../lib/client';
import { ContentId, keepIdAfter } from '../lib/composer';
import { errorText } from '../lib/format';
import { ANSWERS_MAX, answerError, QUESTION_MAX, readyPoll } from '../lib/poll';
import { ErrorLine } from './ui';

/** Writes and sends a poll (62-special-messages criterion 12). A refusal keeps what was typed. */
export function PollDialog({
  conversationId,
  onClose,
  onSent,
}: {
  conversationId: string;
  onClose: () => void;
  onSent: () => void;
}) {
  const [question, setQuestion] = useState('');
  const [answers, setAnswers] = useState<Chip[]>([]);
  const [multiple, setMultiple] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = useRef(new ContentId());
  const sending = useRef(false);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (sending.current) return;
    const poll = readyPoll({ question, options: chipLabels(answers), multiple });
    if (!poll) {
      setError(errorText('invalid_poll'));
      return;
    }
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await api(`/conversations/${conversationId}/messages`, {
        method: 'POST',
        body: { poll, clientMessageId: ids.current.of(poll) },
      });
      onSent();
    } catch (err) {
      ids.current.failed(keepIdAfter(err));
      setError(
        err instanceof ApiError
          ? errorText(err.code, err.body.ownerName as string | undefined)
          : errorText(undefined),
      );
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal
      label="Enquete"
      title="Enquete"
      onClose={onClose}
      footer={
        <>
          <button className="primary" type="submit" form="poll-create" disabled={busy}>
            Enviar enquete
          </button>
          <button type="button" onClick={onClose}>
            Cancelar
          </button>
        </>
      }
    >
      <form id="poll-create" className="stack" onSubmit={send} aria-label="Enquete">
        <label>
          Pergunta
          <input
            required
            maxLength={QUESTION_MAX}
            value={question}
            placeholder="Ex.: Qual dia é melhor?"
            onChange={(e) => setQuestion(e.target.value)}
          />
        </label>
        <div className="chips-field poll-answers">
          <span className="field-label">Respostas</span>
          <ChipsInput
            label="Respostas"
            items={answers}
            separators={['\n']}
            max={ANSWERS_MAX}
            validate={answerError}
            placeholder="Digite uma resposta e tecle Enter"
            onChange={setAnswers}
          />
        </div>
        <Switch label="Permitir várias respostas" checked={multiple} onChange={setMultiple} />
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

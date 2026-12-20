'use client';

import { useState } from 'react';
import {
  botErrorText,
  cleanFlow,
  END_REASON,
  type Flow,
  PROBLEM_TEXT,
  type Problem,
  type SimResult,
  type SimState,
} from '../../../lib/bots';
import { ApiError, api } from '../../../lib/client';

interface Line {
  who: 'bot' | 'customer' | 'system';
  text: string;
}

/** "Testar" (11-bot criteria 33, 34): runs the flow as edited; nothing is sent or stored. */
export function Tester({
  companyId,
  flow,
  maxMessages,
  keywords,
}: {
  companyId: string;
  flow: Flow;
  maxMessages: number;
  keywords: string[];
}) {
  const [lines, setLines] = useState<Line[]>([]);
  const [state, setState] = useState<SimState | null>(null);
  const [text, setText] = useState('');
  const [problems, setProblems] = useState<Problem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ended = state?.ended === true;

  async function step(input?: string) {
    setBusy(true);
    setError(null);
    setProblems([]);
    try {
      const r = await api<SimResult>('/bot-agents/simulate', {
        method: 'POST',
        body: {
          companyId,
          flow: cleanFlow(flow),
          ...(input !== undefined && state ? { state, text: input } : {}),
          maxMessages,
          handoffKeywords: keywords,
        },
      });
      const next: Line[] = [
        ...(input !== undefined ? [{ who: 'customer' as const, text: input }] : []),
        ...r.replies.map((t) => ({ who: 'bot' as const, text: t })),
        ...(r.ended
          ? [
              {
                who: 'system' as const,
                text: `Bot saiu: ${END_REASON[r.ended.reason] ?? r.ended.reason}`,
              },
            ]
          : []),
      ];
      setLines((l) => (input === undefined ? next : [...l, ...next]));
      setState(r.state);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_flow') {
        setProblems((err.body.problems as Problem[] | undefined) ?? []);
      } else setError(botErrorText(err instanceof ApiError ? err.code : undefined));
    } finally {
      setBusy(false);
    }
  }

  function send(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim() || !state || ended) return;
    const t = text;
    setText('');
    void step(t);
  }

  return (
    <aside className="tester" aria-label="Testar">
      <header>
        <h2>Testar</h2>
        <button type="button" disabled={busy} onClick={() => void step()}>
          {state ? 'Recomeçar' : 'Começar teste'}
        </button>
      </header>
      <p className="muted">Simula o fluxo como está na tela. Nada é enviado nem salvo.</p>
      {problems.length > 0 && (
        <div className="error" role="alert">
          O fluxo tem problemas:
          <ul>
            {problems.map((p) => (
              <li key={`${p.stepId ?? ''}-${p.code}`}>
                {p.stepId ? `${p.stepId}: ` : ''}
                {PROBLEM_TEXT[p.code] ?? p.code}
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="tester-lines" aria-live="polite">
        {lines.map((l, i) => (
          <div key={`${i.toString()}-${l.who}`} className={`tline ${l.who}`}>
            {l.text}
          </div>
        ))}
      </div>
      <form onSubmit={send} className="tester-input">
        <input
          aria-label="Resposta do cliente"
          value={text}
          placeholder={ended ? 'Atendimento do bot encerrado' : 'Responda como o cliente'}
          disabled={!state || ended || busy}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" disabled={!state || ended || busy}>
          Enviar
        </button>
      </form>
    </aside>
  );
}

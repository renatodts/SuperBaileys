'use client';

import { useState } from 'react';
import { aiErrorText, aiFailureText, toolLineText } from '../../../lib/ai';
import {
  botErrorText,
  cleanFlow,
  END_REASON,
  type Flow,
  PROBLEM_TEXT,
  type Problem,
  type SimAiResult,
  type SimResult,
  type SimState,
} from '../../../lib/bots';
import type { Visit } from '../../../lib/canvas';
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
  onTurn,
  onProblems,
  onShowFlow,
}: {
  companyId: string;
  flow: Flow;
  maxMessages: number;
  keywords: string[];
  /** Each turn's path on the board (49-flow-canvas criterion 11); `first` starts a new test. */
  onTurn?: (path: Visit[], state: SimState, first: boolean) => void;
  onProblems?: (problems: Problem[]) => void;
  /** At 820 px or less: close the sheet to see the lit path. */
  onShowFlow?: () => void;
}) {
  const [lines, setLines] = useState<Line[]>([]);
  const [state, setState] = useState<SimState | null>(null);
  const [text, setText] = useState('');
  const [problems, setProblems] = useState<Problem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [trail, setTrail] = useState<string[]>([]);
  const ended = state?.ended === true;

  const endLine = (r: SimResult): Line[] =>
    r.ended
      ? [{ who: 'system', text: `Bot saiu: ${END_REASON[r.ended.reason] ?? r.ended.reason}` }]
      : [];
  const bridgeLines = (r: SimResult): Line[] =>
    (r.bridges ?? []).map((name) => ({ who: 'system', text: `Passou para o fluxo ${name}` }));

  /** An AI step answers with the real model (16-ai-step criteria 32-34). */
  async function aiTurns(all: Line[], at: SimResult) {
    let lines = all;
    let current = at;
    // AI turns in a row without the customer stop at 5, as in the real run
    for (let i = 0; i < 5 && current.awaitingAi && !current.ended; i++) {
      const transcript = lines
        .filter((l) => l.who !== 'system')
        .slice(-30)
        .map((l) => ({ role: l.who === 'customer' ? 'customer' : 'bot', text: l.text }));
      const r = await api<SimAiResult>('/bot-agents/simulate-ai', {
        method: 'POST',
        body: { companyId, flow: cleanFlow(flow), state: current.state, transcript, maxMessages },
      });
      const toolLines: Line[] = ((r.ok ? r.ai.tools : r.tools) ?? []).map((t) => ({
        who: 'system',
        text: toolLineText(t),
      }));
      if (!r.ok) {
        const text =
          r.code.startsWith('ai_') || r.code === 'blocked_url'
            ? aiFailureText(r)
            : aiErrorText(r.code);
        lines = [...lines, ...toolLines, { who: 'system', text }];
        setLines(lines);
        return;
      }
      lines = [
        ...lines,
        ...toolLines,
        ...(r.route ? [{ who: 'system' as const, text: `IA escolheu a rota ${r.route}` }] : []),
        ...r.replies.map((t) => ({ who: 'bot' as const, text: t })),
        ...bridgeLines(r),
        ...endLine(r),
      ];
      setLines(lines);
      setState(r.state);
      follow(r.path ?? [], r.state, false);
      current = r;
    }
  }

  /** Adds a turn's path to the trail and the board (an old api answers no path). */
  function follow(path: Visit[], s: SimState, first: boolean) {
    setTrail((t) => {
      const next = first ? [] : [...t];
      for (const v of path) if (next[next.length - 1] !== v.id) next.push(v.id);
      return next;
    });
    onTurn?.(path, s, first);
  }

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
        ...bridgeLines(r),
        ...endLine(r),
      ];
      const all = input === undefined ? next : [...lines, ...next];
      setLines(all);
      setState(r.state);
      follow(r.path ?? [], r.state, input === undefined);
      if (r.awaitingAi) await aiTurns(all, r);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_flow') {
        const found = (err.body.problems as Problem[] | undefined) ?? [];
        setProblems(found);
        onProblems?.(found);
      } else if (err instanceof ApiError && err.status === 429) {
        setError(aiErrorText(err.code));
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
      {trail.length > 0 && (
        <p className="tester-trail">
          Caminho: {trail.join(' → ')}
          {onShowFlow && (
            <button type="button" className="link show-flow" onClick={onShowFlow}>
              Ver no fluxo
            </button>
          )}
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

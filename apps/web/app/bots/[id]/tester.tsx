'use client';

import { useRef, useState } from 'react';
import { aiErrorText, aiFailureText, toolLineText } from '../../../lib/ai';
import {
  botErrorText,
  cleanFlow,
  END_REASON,
  type Flow,
  httpCallText,
  PROBLEM_TEXT,
  type Problem,
  type SimAiResult,
  type SimHttpCall,
  type SimHttpResult,
  type SimResult,
  type SimState,
} from '../../../lib/bots';
import type { Visit } from '../../../lib/canvas';
import { ApiError, api } from '../../../lib/client';
import { simDealText } from '../../../lib/deal-step';

interface Line {
  who: 'bot' | 'customer' | 'system';
  text: string;
  /** A call's answer, under its line (51-http-integrations criterion 20). */
  call?: SimHttpCall;
}

/** AI turns in a row without the customer stop at 5, as in the real run. */
const AI_CHAIN_MAX = 5;

function CallAnswer({ call }: { call: SimHttpCall }) {
  const saved = Object.entries(call.saved);
  if (saved.length === 0 && !call.preview) return null;
  return (
    <details>
      <summary>Ver resposta</summary>
      {saved.length > 0 && (
        <ul>
          {saved.map(([name, value]) => (
            <li key={name}>
              <strong>{name}</strong>: {value || 'vazio'}
            </li>
          ))}
        </ul>
      )}
      {call.preview && <pre>{call.preview}</pre>}
    </details>
  );
}

/** "Testar" (11-bot criteria 33, 34): runs the flow as edited; nothing reaches WhatsApp or is stored. */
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
  /** A call that may change data waits for the person's choice. */
  const [asking, setAsking] = useState<{ sent: Flow; lines: Line[]; at: SimResult } | null>(null);
  /** The steps walked, for the flow they were walked in: an edit hides them (review 4). */
  const [trail, setTrail] = useState<{ flow: Flow; ids: string[] }>({ flow, ids: [] });
  const shown = trail.flow === flow ? trail.ids : [];
  const flowNow = useRef(flow);
  flowNow.current = flow;
  const ended = state?.ended === true;

  const endLine = (r: SimResult): Line[] =>
    r.ended
      ? [{ who: 'system', text: `Bot saiu: ${END_REASON[r.ended.reason] ?? r.ended.reason}` }]
      : [];
  const bridgeLines = (r: SimResult): Line[] =>
    (r.bridges ?? []).map((name) => ({ who: 'system', text: `Passou para o fluxo ${name}` }));

  const dealLines = (r: SimResult): Line[] =>
    (r.deals ?? []).map((d) => ({ who: 'system', text: simDealText(d) }));

  const transcriptOf = (all: Line[]) =>
    all
      .filter((l) => l.who !== 'system')
      .slice(-30)
      .map((l) => ({ role: l.who === 'customer' ? 'customer' : 'bot', text: l.text }));

  /** What the bot did after the first turn: lines, state and path. */
  function show(sent: Flow, all: Line[], r: SimResult): Line[] {
    const next: Line[] = [
      ...all,
      ...r.replies.map((t) => ({ who: 'bot' as const, text: t })),
      ...bridgeLines(r),
      ...dealLines(r),
      ...endLine(r),
    ];
    setLines(next);
    setState(r.state);
    follow(sent, r.path ?? [], r.state, false);
    return next;
  }

  /** An AI step answers with the real model (16-ai-step criteria 32-34); null = it failed. */
  async function aiTurn(sent: Flow, all: Line[], at: SimResult) {
    const r = await api<SimAiResult>('/bot-agents/simulate-ai', {
      method: 'POST',
      body: {
        companyId,
        flow: cleanFlow(sent),
        state: at.state,
        transcript: transcriptOf(all),
        maxMessages,
      },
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
      setLines([...all, ...toolLines, { who: 'system', text }]);
      return null;
    }
    const before: Line[] = [
      ...all,
      ...toolLines,
      ...(r.route ? [{ who: 'system' as const, text: `IA escolheu a rota ${r.route}` }] : []),
    ];
    return { lines: show(sent, before, r), at: r as SimResult };
  }

  /** The other system's answer, real or simulated (51-http-integrations criterion 20). */
  async function httpTurn(sent: Flow, all: Line[], at: SimResult, send: boolean) {
    const r = await api<SimHttpResult>('/bot-agents/simulate-http', {
      method: 'POST',
      body: { companyId, flow: cleanFlow(sent), state: at.state, maxMessages, send },
    });
    const before: Line[] = [...all, { who: 'system', text: httpCallText(r.call), call: r.call }];
    return { lines: show(sent, before, r), at: r as SimResult };
  }

  /** Goes on while the run waits on the AI or on another system, not on the customer. */
  async function goOn(sent: Flow, all: Line[], from: SimResult) {
    let now: { lines: Line[]; at: SimResult } | null = { lines: all, at: from };
    let ai = 0;
    while (now && !now.at.ended) {
      if (now.at.awaitingHttp) {
        ai = 0;
        if (now.at.awaitingHttp.method !== 'GET') {
          setAsking({ sent, ...now });
          return;
        }
        now = await httpTurn(sent, now.lines, now.at, true);
      } else if (now.at.awaitingAi && ai < AI_CHAIN_MAX) {
        ai++;
        now = await aiTurn(sent, now.lines, now.at);
      } else return;
    }
  }

  const failed = (err: unknown) => {
    const code = err instanceof ApiError ? err.code : undefined;
    if (err instanceof ApiError && code === 'invalid_flow') {
      const found = (err.body.problems as Problem[] | undefined) ?? [];
      setProblems(found);
      onProblems?.(found);
    } else if (code === 'test_rate_limited') {
      setError('Muitos testes seguidos. Aguarde um minuto.');
    } else if (err instanceof ApiError && err.status === 429) setError(aiErrorText(code));
    else setError(botErrorText(code));
  };

  async function answerAsk(send: boolean) {
    if (!asking) return;
    const { sent, lines: all, at } = asking;
    setBusy(true);
    setError(null);
    try {
      const now = await httpTurn(sent, all, at, send);
      setAsking(null);
      await goOn(sent, now.lines, now.at);
    } catch (err) {
      failed(err);
    } finally {
      setBusy(false);
    }
  }

  /** Adds a turn's path to the trail and the board (an old api answers no path). */
  function follow(sent: Flow, path: Visit[], s: SimState, first: boolean) {
    // an answer for a flow edited meanwhile would light the wrong blocks
    if (flowNow.current !== sent) return;
    setTrail((t) => {
      const next = first || t.flow !== sent ? [] : [...t.ids];
      for (const v of path) if (next[next.length - 1] !== v.id) next.push(v.id);
      return { flow: sent, ids: next };
    });
    onTurn?.(path, s, first);
  }

  async function step(input?: string) {
    const sent = flow;
    setBusy(true);
    setError(null);
    setProblems([]);
    setAsking(null);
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
        ...dealLines(r),
        ...endLine(r),
      ];
      const all = input === undefined ? next : [...lines, ...next];
      setLines(all);
      setState(r.state);
      follow(sent, r.path ?? [], r.state, input === undefined);
      // a flow the api accepted has no problems left on the board (review 5)
      if (input === undefined) onProblems?.([]);
      await goOn(sent, all, r);
    } catch (err) {
      failed(err);
    } finally {
      setBusy(false);
    }
  }

  function send(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim() || !state || ended || asking) return;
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
      <p className="muted">Simula o fluxo como está na tela. O cliente não recebe nada.</p>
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
      {shown.length > 0 && (
        <p className="tester-trail">
          Caminho: {shown.join(' → ')}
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
            {l.call && <CallAnswer call={l.call} />}
          </div>
        ))}
        {asking && (
          <fieldset className="tester-ask">
            <legend>Esta requisição pode alterar dados no outro sistema. Como quer testar?</legend>
            <div className="row-actions">
              <button type="button" disabled={busy} onClick={() => void answerAsk(false)}>
                Simular resposta
              </button>
              <button type="button" disabled={busy} onClick={() => void answerAsk(true)}>
                Enviar de verdade
              </button>
            </div>
          </fieldset>
        )}
      </div>
      <form onSubmit={send} className="tester-input">
        <input
          aria-label="Resposta do cliente"
          value={text}
          placeholder={ended ? 'Atendimento do bot encerrado' : 'Responda como o cliente'}
          disabled={!state || ended || busy || !!asking}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" disabled={!state || ended || busy || !!asking}>
          Enviar
        </button>
      </form>
    </aside>
  );
}

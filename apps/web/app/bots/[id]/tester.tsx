'use client';

import { ChatScroll, type ChatScrollHandle } from '@superbaileys/ui';
import { useEffect, useRef, useState } from 'react';
import {
  aiErrorText,
  aiFailureText,
  type ReplyCheck,
  toolLineText,
  toolPhoto,
} from '../../../lib/ai';
import {
  botErrorText,
  cleanFlow,
  endText,
  type Flow,
  httpCallText,
  type Problem,
  problemTexts,
  type SimAiResult,
  type SimHttpCall,
  type SimHttpResult,
  type SimResult,
  type SimState,
} from '../../../lib/bots';
import type { BlockNames, Visit } from '../../../lib/canvas';
import { ApiError, api } from '../../../lib/client';
import { simDealText } from '../../../lib/deal-step';
import {
  addTurn,
  beforeEdit,
  isItem,
  onWaiting,
  type TraceRow,
  traceLine,
} from '../../../lib/flow-trace';
import { useT } from '../../i18n';
import { CheckLine } from '../check-line';
import { ToolPhoto } from '../tool-photo';
import { Trace } from './trace';

interface Line {
  who: 'bot' | 'customer' | 'system' | 'tool' | 'checked';
  text: string;
  /** What the AI's check of its answer did (114-check-before-answer criterion 10). */
  check?: ReplyCheck;
  /** A call's answer, under its line (51-http-integrations criterion 20). */
  call?: SimHttpCall;
  /** The product photo that a tool would send. */
  photo?: string;
}

/** The api ends the test at the real run's limits; this only stops an older api that does not. */
const AI_CALLS_MAX = 10;

function CallAnswer({ call }: { call: SimHttpCall }) {
  const tr = useT();
  const saved = Object.entries(call.saved);
  if (saved.length === 0 && !call.preview) return null;
  return (
    <details>
      <summary>{tr('flow.seeResponse')}</summary>
      {saved.length > 0 && (
        <ul>
          {saved.map(([name, value]) => (
            <li key={name}>
              <strong>{name}</strong>: {value || tr('common.empty')}
            </li>
          ))}
        </ul>
      )}
      {call.preview && <pre>{call.preview}</pre>}
    </details>
  );
}

/** "Test" (11-bot criteria 33, 34): runs the flow as edited; nothing reaches WhatsApp or is stored. */
export function Tester({
  workspaceId,
  flow,
  maxMessages,
  keywords,
  onTurn,
  onProblems,
  onShowStep,
  onTrace,
  asked = null,
  names,
  fieldLabels,
}: {
  workspaceId: string;
  flow: Flow;
  maxMessages: number;
  keywords: string[];
  /** Each turn's path on the board (49-flow-canvas criterion 11); `first` starts a new test. */
  onTurn?: (path: Visit[], state: SimState, first: boolean) => void;
  onProblems?: (problems: Problem[]) => void;
  /** Brings a block of the board into view. */
  onShowStep: (id: string) => void;
  /** What each step did, for the boxes over the blocks (116-flow-test-trace). */
  onTrace?: (rows: readonly TraceRow[]) => void;
  /** An entry of the trace to open, asked by its box; a new `seq` asks again. */
  asked?: { n: number; seq: number } | null;
  names: BlockNames;
  fieldLabels: Readonly<Record<string, string>>;
}) {
  const tr = useT();
  const [lines, setLines] = useState<Line[]>([]);
  const [state, setState] = useState<SimState | null>(null);
  const [text, setText] = useState('');
  const [problems, setProblems] = useState<Problem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** A call that may change data waits for the person's choice. */
  const [asking, setAsking] = useState<{ sent: Flow; lines: Line[]; at: SimResult } | null>(null);
  const [tab, setTab] = useState<'chat' | 'trace'>('chat');
  /** The entry of the trace that is open. */
  const [open, setOpen] = useState<number | null>(null);
  const [trace, setTrace] = useState<{ flow: Flow; rows: TraceRow[] }>({ flow, rows: [] });
  /** The same rows, for a turn that goes on before the next draw. */
  const rows = useRef<TraceRow[]>([]);
  const rowsFlow = useRef(flow);
  useEffect(() => {
    if (!asked) return;
    setTab('trace');
    setOpen(asked.n);
  }, [asked]);
  const flowNow = useRef(flow);
  flowNow.current = flow;
  const ended = state?.ended === true;
  const last = trace.rows.at(-1);

  function keep(sent: Flow, next: TraceRow[]) {
    rows.current = next;
    rowsFlow.current = sent;
    setTrace({ flow: sent, rows: next });
    // boxes of a flow edited meanwhile would sit on the wrong blocks
    if (flowNow.current === sent) onTrace?.(next);
  }
  const chat = useRef<ChatScrollHandle>(null);
  const box = useRef<HTMLInputElement>(null);

  const endLine = (r: SimResult): Line[] =>
    r.ended
      ? [
          {
            who: 'system',
            text: tr('flow.botLeftEndreason', {
              endreason:
                endText(tr, r.ended.reason, {
                  departmentName: r.ended.department,
                  departmentGone: r.ended.departmentGone,
                }) ?? r.ended.reason,
            }),
          },
        ]
      : [];
  const bridgeLines = (r: SimResult): Line[] =>
    (r.bridges ?? []).map((name) => ({
      who: 'system',
      text: tr('flow.movedOnToTheFlowName', { name }),
    }));

  const dealLines = (r: SimResult): Line[] =>
    (r.deals ?? []).map((d) => ({ who: 'system', text: simDealText(tr, d) }));

  const transcriptOf = (all: Line[]) =>
    all
      .filter((l) => l.who === 'bot' || l.who === 'customer')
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
        workspaceId,
        flow: cleanFlow(sent),
        state: at.state,
        transcript: transcriptOf(all),
        maxMessages,
      },
    });
    const toolLines: Line[] = ((r.ok ? r.ai.tools : r.tools) ?? []).map((t) => ({
      who: 'tool',
      text: toolLineText(tr, t),
      ...toolPhoto(t),
    }));
    if (!r.ok) {
      const text =
        r.code.startsWith('ai_') || r.code === 'blocked_url'
          ? aiFailureText(tr, r)
          : aiErrorText(tr, r.code);
      setLines([...all, ...toolLines, { who: 'system', text }]);
      keep(sent, onWaiting(rows.current, { failed: text, ...(r.ai ? { ai: r.ai } : {}) }));
      return null;
    }
    const before: Line[] = [
      ...all,
      ...toolLines,
      ...(r.ai.check ? [{ who: 'checked' as const, text: '', check: r.ai.check }] : []),
      ...(r.route
        ? [{ who: 'system' as const, text: tr('flow.aiChoseTheRouteRoute', { route: r.route }) }]
        : []),
    ];
    keep(sent, addTurn(rows.current, r, { ai: r.ai }));
    return { lines: show(sent, before, r), at: r as SimResult };
  }

  /** The other system's answer, real or simulated (51-http-integrations criterion 20). */
  async function httpTurn(sent: Flow, all: Line[], at: SimResult, send: boolean) {
    const r = await api<SimHttpResult>('/bot-agents/simulate-http', {
      method: 'POST',
      body: { workspaceId, flow: cleanFlow(sent), state: at.state, maxMessages, send },
    });
    const before: Line[] = [
      ...all,
      { who: 'system', text: httpCallText(tr, r.call), call: r.call },
    ];
    keep(sent, addTurn(rows.current, r, { call: r.call }));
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
          keep(sent, onWaiting(rows.current, { held: 'choice' }));
          return;
        }
        now = await httpTurn(sent, now.lines, now.at, true);
      } else if (now.at.awaitingAi && ai < AI_CALLS_MAX) {
        ai++;
        now = await aiTurn(sent, now.lines, now.at);
      } else {
        return;
      }
    }
  }

  const failed = (sent: Flow, err: unknown) => {
    const code = err instanceof ApiError ? err.code : undefined;
    const tell = (text: string) => {
      setError(text);
      keep(sent, onWaiting(rows.current, { failed: text }));
    };
    if (err instanceof ApiError && code === 'invalid_flow') {
      const found = (err.body.problems as Problem[] | undefined) ?? [];
      setProblems(found);
      onProblems?.(found);
    } else if (code === 'test_rate_limited') {
      tell(tr('flow.tooManyTestsInARow'));
    } else if (err instanceof ApiError && err.status === 429) tell(aiErrorText(tr, code));
    else tell(botErrorText(tr, code));
  };

  async function answerAsk(send: boolean) {
    if (!asking) return;
    const { sent, lines: all, at } = asking;
    chat.current?.toEnd();
    setBusy(true);
    setError(null);
    keep(sent, onWaiting(rows.current, {}));
    try {
      const now = await httpTurn(sent, all, at, send);
      setAsking(null);
      await goOn(sent, now.lines, now.at);
    } catch (err) {
      failed(sent, err);
    } finally {
      setBusy(false);
    }
  }

  /** Lights a turn's path on the board (an old api answers no path). */
  function follow(sent: Flow, path: Visit[], s: SimState, first: boolean) {
    // an answer for a flow edited meanwhile would light the wrong blocks
    if (flowNow.current !== sent) return;
    onTurn?.(path, s, first);
  }

  async function step(input?: string) {
    const sent = flow;
    chat.current?.toEnd();
    setBusy(true);
    setError(null);
    setProblems([]);
    setAsking(null);
    try {
      const r = await api<SimResult>('/bot-agents/simulate', {
        method: 'POST',
        body: {
          workspaceId,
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
      if (input === undefined) setOpen(null);
      keep(
        sent,
        addTurn(
          input === undefined
            ? []
            : rowsFlow.current === sent
              ? rows.current
              : beforeEdit(rows.current),
          r,
          input === undefined ? {} : { said: input },
        ),
      );
      // a flow the api accepted has no problems left on the board (review 5)
      if (input === undefined) onProblems?.([]);
      await goOn(sent, all, r);
    } catch (err) {
      failed(sent, err);
    } finally {
      setBusy(false);
    }
  }

  function send(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim() || !state || ended || asking || busy) return;
    const t = text;
    setText('');
    void step(t);
  }

  return (
    <aside className="tester" aria-label={tr('common.test')}>
      <header>
        <h2>{tr('common.test')}</h2>
        {/* a filter that looks like tabs: nothing is loaded by it, so nothing is held (AD-119) */}
        <div className="tabs tester-tabs">
          {(['chat', 'trace'] as const).map((t) => (
            <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)}>
              {tr(t === 'chat' ? 'trace.conversation' : 'trace.trace')}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={state ? undefined : 'primary'}
          disabled={busy}
          onClick={() => void step()}
        >
          {state ? tr('flow.startOver') : tr('flow.startTest')}
        </button>
      </header>
      {problems.length > 0 && (
        <div className="error" role="alert">
          {tr('flow.theFlowHasProblems')}
          <ul>
            {problems.map((p) => (
              <li key={`${p.stepId ?? ''}-${p.code}`}>
                {p.stepId ? `${p.stepId}: ` : ''}
                {problemTexts(tr)[p.code] ?? p.code}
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
      <ChatScroll
        className="tester-lines"
        hidden={tab !== 'chat'}
        aria-live="polite"
        chat={chat}
        newest={lines.length}
        onJump={() => box.current?.focus()}
      >
        {lines.length === 0 && (
          <p className="muted tester-intro">{tr('flow.simulatesTheFlowAsItIs')}</p>
        )}
        {lines.map((l, i) =>
          l.check ? (
            <CheckLine key={`${i.toString()}-check`} check={l.check} />
          ) : (
            <div key={`${i.toString()}-${l.who}`} className={`tline ${l.who}`}>
              {l.text}
              {l.photo && <ToolPhoto url={l.photo} />}
              {l.call && <CallAnswer call={l.call} />}
            </div>
          ),
        )}
      </ChatScroll>
      {/* the conversation says its own news; here, the last step does */}
      <p className="sr" role="status">
        {tab === 'trace' && last && isItem(last) ? traceLine(tr, last, names, flow) : ''}
      </p>
      <div className="tester-trace" hidden={tab !== 'trace'}>
        <Trace
          rows={trace.rows}
          flow={flow}
          stale={trace.rows.some((r) => isItem(r) && (r.old || trace.flow !== flow))}
          names={names}
          fieldLabels={fieldLabels}
          open={open}
          asked={asked}
          onOpen={setOpen}
          onShowStep={onShowStep}
        />
      </div>
      {asking && (
        <fieldset className="tester-ask">
          <legend>{tr('flow.thisRequestCanChangeDataIn')}</legend>
          <div className="row-actions">
            <button type="button" disabled={busy} onClick={() => void answerAsk(false)}>
              {tr('flow.simulateResponse')}
            </button>
            <button type="button" disabled={busy} onClick={() => void answerAsk(true)}>
              {tr('flow.sendForReal')}
            </button>
          </div>
        </fieldset>
      )}
      <form onSubmit={send} className="tester-input">
        <input
          ref={box}
          aria-label={tr('flow.customersAnswer')}
          value={text}
          placeholder={tr(
            ended
              ? 'flow.botServiceEnded'
              : asking
                ? 'trace.chooseAbove'
                : 'flow.answerAsTheCustomer',
          )}
          disabled={!state || ended || !!asking}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" disabled={!state || ended || busy || !!asking || !text.trim()}>
          {tr('common.send')}
        </button>
      </form>
    </aside>
  );
}

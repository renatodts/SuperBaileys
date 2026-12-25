'use client';

import { ChatScroll, type ChatScrollHandle } from '@superbaileys/ui';
import { useRef, useState } from 'react';
import {
  aiErrorText,
  aiFailureText,
  type ChatResult,
  type ReplyCheck,
  toolLineText,
  toolPhoto,
} from '../../../../lib/ai';

import { ApiError, api } from '../../../../lib/client';
import { restoreText } from '../../../../lib/composer';
import { numberText } from '../../../../lib/dates';
import type { Translate } from '../../../../lib/i18n';
import type { McpPick } from '../../../../lib/mcp';
import { useT } from '../../../i18n';
import { CheckLine } from '../../check-line';
import { ToolPhoto } from '../../tool-photo';

interface Line {
  who: 'bot' | 'customer' | 'system' | 'tool' | 'checked';
  text: string;
  check?: ReplyCheck;
  meta?: string;
  /** The product photo that a tool would send. */
  photo?: string;
}

interface Turn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AgentDraft {
  connectionId: string;
  model: string;
  instructions: string;
  temperature: number | null;
  maxTokens: number;
  tools: string[];
  toolsOff: string[];
  /** Deal data its deal tools may fill (87-bot-deal-fields). */
  dealFields: string[];
  skillIds: string[];
  mcpTools: McpPick[];
  checkReplies: boolean;
}

const lengthText = (tr: Translate) => tr('ai.theTokenLimitRanOutBefore');
const noAnswerText = (tr: Translate) => tr('ai.theModelDidntAnswerWithText');

/** "Test" (13-ai-agents criteria 22-27): the draft as it is on screen; the transcript stays in the page. */
export function AiTester({
  workspaceId,
  agentId,
  draft,
  problem,
}: {
  workspaceId: string;
  agentId: string;
  /** Null while a field of the editor is typed wrong; `problem` then says which. */
  draft: AgentDraft | null;
  problem: string | null;
}) {
  const tr = useT();
  const [lines, setLines] = useState<Line[]>([]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chat = useRef<ChatScrollHandle>(null);
  const box = useRef<HTMLInputElement>(null);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const input = text.trim();
    if (!input || busy) return;
    if (!draft) {
      setError(problem);
      return;
    }
    chat.current?.toEnd();
    setText('');
    setError(null);
    setBusy(true);
    const asked = [...turns, { role: 'user' as const, content: input }];
    setLines((l) => [...l, { who: 'customer', text: input }]);
    try {
      const r = await api<ChatResult>('/ai-agents/test', {
        method: 'POST',
        body: { workspaceId, agentId, agent: draft, messages: asked },
      });
      if (r.ok) {
        const reply = r.reply.trim()
          ? r.reply
          : r.finishReason === 'length'
            ? lengthText(tr)
            : noAnswerText(tr);
        const seconds = numberText(tr, r.durationMs / 1000, {
          maximumFractionDigits: 1,
        });
        const used: Line[] = (r.tools ?? []).map((t) => ({
          who: 'tool',
          text: toolLineText(tr, t),
          ...toolPhoto(t),
        }));
        setLines((l) => [
          ...l,
          ...used,
          ...(r.check ? [{ who: 'checked' as const, text: '', check: r.check }] : []),
          {
            who: r.reply.trim() ? 'bot' : 'system',
            text: reply,
            meta: tr('ai.prompttokensCompletiontokensTokensSecondsS', {
              promptTokens: r.promptTokens,
              completionTokens: r.completionTokens,
              seconds,
            }),
          },
        ]);
        // an empty reply is not sent back to the model as an assistant turn
        setTurns(r.reply.trim() ? [...asked, { role: 'assistant', content: r.reply }] : asked);
      } else {
        const used: Line[] = (r.tools ?? []).map((t) => ({
          who: 'tool',
          text: toolLineText(tr, t),
          ...toolPhoto(t),
        }));
        setLines((l) => [...l, ...used, { who: 'system', text: aiFailureText(tr, r) }]);
        setTurns(asked);
      }
    } catch (err) {
      setLines((l) => l.slice(0, -1));
      setText((now) => restoreText(input, now ? ` ${now}` : now));
      setError(
        aiErrorText(
          tr,
          err instanceof ApiError ? err.code : undefined,
          err instanceof ApiError ? err.body : {},
          'agent',
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="tester" aria-label={tr('common.test')}>
      <header>
        <h2>{tr('common.test')}</h2>
        <button
          type="button"
          disabled={busy || lines.length === 0}
          onClick={() => {
            chat.current?.toEnd();
            setLines([]);
            setTurns([]);
            setError(null);
          }}
        >
          {tr('ai.startOver')}
        </button>
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <ChatScroll
        className="tester-lines"
        aria-live="polite"
        chat={chat}
        newest={lines.length}
        onJump={() => box.current?.focus()}
      >
        {lines.length === 0 && <p className="muted tester-intro">{tr('ai.talksToTheAgentAsIt')}</p>}
        {lines.map((l, i) =>
          l.check ? (
            <CheckLine key={`${i.toString()}-check`} check={l.check} />
          ) : (
            <div key={`${i.toString()}-${l.who}`} className={`tline ${l.who}`}>
              {l.text}
              {l.photo && <ToolPhoto url={l.photo} />}
              {l.meta && <small className="tline-meta">{l.meta}</small>}
            </div>
          ),
        )}
        {busy && <div className="tline system">{tr('ai.thinking')}</div>}
      </ChatScroll>
      <form onSubmit={send} className="tester-input">
        <input
          ref={box}
          aria-label={tr('ai.customerMessage')}
          value={text}
          maxLength={4000}
          placeholder={tr('ai.writeAsTheCustomer')}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" disabled={busy || !text.trim()}>
          {tr('common.send')}
        </button>
      </form>
    </aside>
  );
}

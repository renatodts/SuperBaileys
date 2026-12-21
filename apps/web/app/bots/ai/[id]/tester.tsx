'use client';

import { useState } from 'react';
import { aiErrorText, aiFailureText, type ChatResult, toolLineText } from '../../../../lib/ai';
import { ApiError, api } from '../../../../lib/client';
import type { McpPick } from '../../../../lib/mcp';

interface Line {
  who: 'bot' | 'customer' | 'system' | 'tool';
  text: string;
  meta?: string;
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
  skillIds: string[];
  mcpTools: McpPick[];
}

const LENGTH_TEXT =
  'O limite de tokens acabou antes da resposta. Aumente o máximo de tokens do agente.';
const NO_TEXT = '(o modelo não respondeu com texto)';

/** "Testar" (13-ai-agents criteria 22-27): the draft as it is on screen; the transcript stays in the page. */
export function AiTester({
  companyId,
  agentId,
  draft,
  problem,
}: {
  companyId: string;
  agentId: string;
  /** Null while a field of the editor is typed wrong; `problem` then says which. */
  draft: AgentDraft | null;
  problem: string | null;
}) {
  const [lines, setLines] = useState<Line[]>([]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const input = text.trim();
    if (!input || busy) return;
    if (!draft) {
      setError(problem);
      return;
    }
    setText('');
    setError(null);
    setBusy(true);
    const asked = [...turns, { role: 'user' as const, content: input }];
    setLines((l) => [...l, { who: 'customer', text: input }]);
    try {
      const r = await api<ChatResult>('/ai-agents/test', {
        method: 'POST',
        body: { companyId, agentId, agent: draft, messages: asked },
      });
      if (r.ok) {
        const reply = r.reply.trim()
          ? r.reply
          : r.finishReason === 'length'
            ? LENGTH_TEXT
            : NO_TEXT;
        const seconds = (r.durationMs / 1000).toLocaleString('pt-BR', {
          maximumFractionDigits: 1,
        });
        const used: Line[] = (r.tools ?? []).map((t) => ({ who: 'tool', text: toolLineText(t) }));
        setLines((l) => [
          ...l,
          ...used,
          {
            who: r.reply.trim() ? 'bot' : 'system',
            text: reply,
            meta: `${r.promptTokens} + ${r.completionTokens} tokens · ${seconds} s`,
          },
        ]);
        // an empty reply is not sent back to the model as an assistant turn
        setTurns(r.reply.trim() ? [...asked, { role: 'assistant', content: r.reply }] : asked);
      } else {
        const used: Line[] = (r.tools ?? []).map((t) => ({ who: 'tool', text: toolLineText(t) }));
        setLines((l) => [...l, ...used, { who: 'system', text: aiFailureText(r) }]);
        setTurns(asked);
      }
    } catch (err) {
      setLines((l) => l.slice(0, -1));
      setText(input);
      setError(
        aiErrorText(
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
    <aside className="tester" aria-label="Testar">
      <header>
        <h2>Testar</h2>
        <button
          type="button"
          disabled={busy || lines.length === 0}
          onClick={() => {
            setLines([]);
            setTurns([]);
            setError(null);
          }}
        >
          Recomeçar
        </button>
      </header>
      <p className="muted">
        Conversa com o agente como está na tela, sem salvar. Cada mensagem usa tokens da conexão.
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="tester-lines" aria-live="polite">
        {lines.map((l, i) => (
          <div key={`${i.toString()}-${l.who}`} className={`tline ${l.who}`}>
            {l.text}
            {l.meta && <small className="tline-meta">{l.meta}</small>}
          </div>
        ))}
        {busy && <div className="tline system">Pensando…</div>}
      </div>
      <form onSubmit={send} className="tester-input">
        <input
          aria-label="Mensagem do cliente"
          value={text}
          maxLength={4000}
          placeholder="Escreva como o cliente"
          disabled={busy}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" disabled={busy || !text.trim()}>
          Enviar
        </button>
      </form>
    </aside>
  );
}

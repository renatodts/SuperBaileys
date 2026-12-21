'use client';

import { Card } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import {
  type AiAgentDetail,
  aiErrorText,
  type ConnectionChoice,
  LGPD_NOTICE,
  parseMaxTokens,
  parseTemperature,
} from '../../../../lib/ai';
import { ApiError, api } from '../../../../lib/client';
import type { Me } from '../../../../lib/types';
import { TopBar } from '../../../chrome';
import { ConfirmButton, ErrorLine } from '../../../ui';
import { BuilderButton, BuilderHost } from '../../builder';
import { AgentMcpTools } from './mcp';
import { AiTester } from './tester';
import { AgentTools, type ToolChoice } from './tools';

export interface Draft {
  name: string;
  connectionId: string;
  model: string;
  instructions: string;
  temperature: string;
  maxTokens: string;
  /** 18-ai-tools: tools, the CRM fields and tags they may use, skills. */
  choice: ToolChoice;
}

const draftOf = (a: AiAgentDetail): Draft => ({
  name: a.name,
  connectionId: a.connectionId,
  model: a.model,
  instructions: a.instructions,
  temperature: a.temperature === null ? '' : String(a.temperature),
  maxTokens: String(a.maxTokens),
  choice: {
    tools: a.tools,
    crm: a.crm,
    skillIds: a.skillIds,
    mcpTools: a.mcpTools.map((t) => ({
      serverId: t.serverId,
      global: t.global,
      tool: t.tool,
      ...(t.runMode ? { runMode: t.runMode } : {}),
    })),
  },
});

/** The draft as the api takes it, or the code of the field typed wrong (review fix). */
export function draftBody(
  d: Draft,
):
  | { ok: true; temperature: number | null; maxTokens: number }
  | { ok: false; code: 'invalid_temperature' | 'invalid_max_tokens' } {
  const t = parseTemperature(d.temperature);
  if (!t.ok) return { ok: false, code: 'invalid_temperature' };
  const maxTokens = parseMaxTokens(d.maxTokens);
  if (maxTokens === undefined) return { ok: false, code: 'invalid_max_tokens' };
  return { ok: true, temperature: t.value, maxTokens };
}

const MODELS_FAILED = 'Não foi possível listar os modelos desta conexão.';

const errText = (err: unknown) =>
  aiErrorText(
    err instanceof ApiError ? err.code : undefined,
    err instanceof ApiError ? err.body : {},
    'agent',
  );

/** The AI agent editor (13-ai-agents criteria 18-20) with "Testar" (22-27). */
export function AiAgentEditor({ me, id }: { me: Me; id: string }) {
  const [agent, setAgent] = useState<AiAgentDetail | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [connections, setConnections] = useState<ConnectionChoice[]>([]);
  const [models, setModels] = useState<string[] | null>(null);
  const [modelsFailed, setModelsFailed] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [builder, setBuilder] = useState(false);

  const load = useCallback(() => {
    return Promise.all([
      api<AiAgentDetail>(`/ai-agents/${id}`),
      api<ConnectionChoice[]>('/ai-connections'),
    ])
      .then(([a, c]) => {
        setAgent(a);
        setDraft(draftOf(a));
        setConnections(c);
      })
      .catch(() => setFailed(true));
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  const connectionId = draft?.connectionId;
  const loadModels = useCallback(async (cid: string) => {
    setModels(null);
    setModelsFailed(null);
    try {
      const r = await api<{ ok: true; models: string[] } | { ok: false; code: string }>(
        `/ai-connections/${cid}/models`,
      );
      if (r.ok) setModels(r.models);
      else setModelsFailed(MODELS_FAILED);
    } catch (err) {
      // a refusal of the api itself (429 models_rate_limited) says why (21 criterion 9)
      setModelsFailed(
        err instanceof ApiError && err.code === 'models_rate_limited'
          ? errText(err)
          : MODELS_FAILED,
      );
    }
  }, []);

  useEffect(() => {
    if (connectionId) void loadModels(connectionId);
  }, [connectionId, loadModels]);

  if (failed) {
    return (
      <div className="app">
        <TopBar me={me} current="bots" />
        <main className="page">
          <p className="empty">Não foi possível carregar o agente de IA.</p>
        </main>
      </div>
    );
  }
  if (!agent || !draft) {
    return (
      <div className="app">
        <TopBar me={me} current="bots" />
        <main className="page">
          <p className="empty">Carregando…</p>
        </main>
      </div>
    );
  }

  const set = (patch: Partial<Draft>) => {
    setNotice(null);
    setDraft({ ...draft, ...patch });
  };

  async function save() {
    if (!draft) return;
    setError(null);
    setNotice(null);
    const body = draftBody(draft);
    if (!body.ok) {
      setError(aiErrorText(body.code, {}, 'agent'));
      return;
    }
    setBusy(true);
    try {
      const saved = await api<AiAgentDetail>(`/ai-agents/${id}`, {
        method: 'PATCH',
        body: {
          name: draft.name,
          connectionId: draft.connectionId,
          model: draft.model,
          instructions: draft.instructions,
          temperature: body.temperature,
          maxTokens: body.maxTokens,
          tools: draft.choice.tools,
          crm: draft.choice.crm,
          skillIds: draft.choice.skillIds,
          mcpTools: draft.choice.mcpTools,
        },
      });
      setAgent(saved);
      setDraft(draftOf(saved));
      setNotice('Salvo.');
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  async function duplicate() {
    setError(null);
    try {
      const copy = await api<{ id: string }>(`/ai-agents/${id}/duplicate`, { method: 'POST' });
      window.location.href = `/bots/ai/${copy.id}`;
    } catch (err) {
      setError(errText(err));
    }
  }

  async function remove() {
    setError(null);
    try {
      await api(`/ai-agents/${id}`, { method: 'DELETE' });
      window.location.href = '/bots/ai';
    } catch (err) {
      setError(errText(err));
    }
  }

  const listId = `models-${id}`;
  const checked = draftBody(draft);
  const chosen = connections.find((c) => c.id === draft.connectionId);

  return (
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className="page bot-editor ai-editor">
        <a className="back-link" href="/bots/ai">
          ← Agentes de IA
        </a>
        <div className="sales-head">
          <div>
            <h1>{agent.name}</h1>
            <p className="muted">
              {chosen ? `${chosen.name} · ${draft.model || 'sem modelo'}` : ''}
            </p>
          </div>
          <div className="row-actions">
            <BuilderButton open={builder} onOpen={() => setBuilder(true)} />
            <button type="button" className="primary" disabled={busy} onClick={() => void save()}>
              Salvar
            </button>
            <button type="button" onClick={() => void duplicate()}>
              Duplicar
            </button>
            <ConfirmButton
              label="Excluir"
              question={`Excluir o agente ${agent.name}?`}
              confirmLabel="Excluir"
              onConfirm={remove}
            />
          </div>
        </div>
        <BuilderHost
          me={me}
          companyId={agent.companyId}
          focus={{ kind: 'agent', id }}
          model={{ connectionId: agent.connectionId, model: agent.model }}
          dirty={JSON.stringify(draft) !== JSON.stringify(draftOf(agent))}
          open={builder}
          onOpenChange={setBuilder}
          onStored={(items, undone) => {
            if (undone && items.some((i) => i.id === id && i.created)) {
              window.location.href = '/bots/ai';
              return undefined;
            }
            return load();
          }}
        >
          <ErrorLine error={error} />
          {notice && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}
          <div className="flow-layout">
            <div className="agent-column">
              <Card title="Configuração" className="agent-card">
                <div className="bot-grid">
                  <label>
                    Nome
                    <input
                      value={draft.name}
                      maxLength={60}
                      onChange={(e) => set({ name: e.target.value })}
                    />
                  </label>
                  <label>
                    Conexão
                    <select
                      value={draft.connectionId}
                      onChange={(e) => set({ connectionId: e.target.value })}
                    >
                      {connections.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="wide">
                    Modelo
                    <input
                      value={draft.model}
                      maxLength={200}
                      list={models && models.length > 0 ? listId : undefined}
                      placeholder="Ex.: gpt-4o-mini"
                      onChange={(e) => set({ model: e.target.value })}
                    />
                    {models && models.length > 0 && (
                      <datalist id={listId}>
                        {models.map((m) => (
                          <option key={m} value={m} />
                        ))}
                      </datalist>
                    )}
                    {modelsFailed && <span className="muted">{modelsFailed}</span>}
                  </label>
                  <label className="wide">
                    Instruções
                    <textarea
                      rows={10}
                      value={draft.instructions}
                      maxLength={20000}
                      placeholder="Ex.: Você é o vendedor da loja. Responda em português, com frases curtas."
                      onChange={(e) => set({ instructions: e.target.value })}
                    />
                    <span className="muted">
                      {draft.instructions.length.toLocaleString('pt-BR')} de 20.000
                    </span>
                  </label>
                  <label>
                    Temperatura (opcional, 0 a 2)
                    <input
                      inputMode="decimal"
                      value={draft.temperature}
                      onChange={(e) => set({ temperature: e.target.value })}
                    />
                  </label>
                  <label>
                    Máximo de tokens da resposta
                    <input
                      inputMode="numeric"
                      value={draft.maxTokens}
                      onChange={(e) => set({ maxTokens: e.target.value })}
                    />
                  </label>
                </div>
                <p className="muted">{LGPD_NOTICE}</p>
              </Card>
              <AgentTools
                companyId={agent.companyId}
                isMaster={me.isMaster}
                value={draft.choice}
                onChange={(choice) => set({ choice })}
              />
              <AgentMcpTools
                companyId={agent.companyId}
                value={draft.choice.mcpTools}
                saved={agent.mcpTools}
                onChange={(mcpTools) => set({ choice: { ...draft.choice, mcpTools } })}
              />
            </div>
            <AiTester
              companyId={agent.companyId}
              agentId={agent.id}
              draft={
                checked.ok
                  ? {
                      connectionId: draft.connectionId,
                      model: draft.model,
                      instructions: draft.instructions,
                      temperature: checked.temperature,
                      maxTokens: checked.maxTokens,
                      tools: draft.choice.tools,
                      skillIds: draft.choice.skillIds,
                      mcpTools: draft.choice.mcpTools,
                    }
                  : null
              }
              problem={checked.ok ? null : aiErrorText(checked.code, {}, 'agent')}
            />
          </div>
        </BuilderHost>
      </main>
    </div>
  );
}

'use client';

import { Bone, Fields, Skeleton, Switch, useToast, WithUnit } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import {
  type AgentTab,
  type AiAgentDetail,
  agentTabOf,
  aiErrorText,
  type ConnectionChoice,
  lgpdNotice,
  parseMaxTokens,
  parseTemperature,
  seesImages,
} from '../../../../lib/ai';
import { ApiError, api } from '../../../../lib/client';
import { numberText } from '../../../../lib/dates';
import type { Translate } from '../../../../lib/i18n';
import { aiConnectionsHref, sharedConnectionsAddress } from '../../../../lib/settings';
import type { Me } from '../../../../lib/types';
import { TopBar } from '../../../chrome';
import { ConnectionOptions } from '../../../connection-options';
import { rich, useT } from '../../../i18n';
import { FieldBones } from '../../../skeletons';
import { ErrorLine, Hint, MoreMenu, Tabs } from '../../../ui';
import { Icon } from '../../../visual';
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
  /** 76-ai-vision criterion 1 */
  readImages: boolean;
  checkReplies: boolean;
}

const draftOf = (a: AiAgentDetail): Draft => ({
  name: a.name,
  connectionId: a.connectionId,
  model: a.model,
  instructions: a.instructions,
  temperature: a.temperature === null ? '' : String(a.temperature),
  maxTokens: String(a.maxTokens),
  readImages: a.readImages,
  checkReplies: a.checkReplies,
  choice: {
    tools: a.tools,
    toolsOff: a.toolsOff,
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
  tr: Translate,
  d: Draft,
):
  | { ok: true; temperature: number | null; maxTokens: number }
  | { ok: false; code: 'invalid_temperature' | 'invalid_max_tokens' } {
  const t = parseTemperature(tr, d.temperature);
  if (!t.ok) return { ok: false, code: 'invalid_temperature' };
  const maxTokens = parseMaxTokens(tr, d.maxTokens);
  if (maxTokens === undefined) return { ok: false, code: 'invalid_max_tokens' };
  return { ok: true, temperature: t.value, maxTokens };
}

const modelsFailedText = (tr: Translate) => tr('ai.couldntListThisConnectionsModels');

const errText = (tr: Translate, err: unknown) =>
  aiErrorText(
    tr,
    err instanceof ApiError ? err.code : undefined,
    err instanceof ApiError ? err.body : {},
    'agent',
  );

/** The AI agent editor (13-ai-agents criteria 18-20) with "Test" (22-27). */
export function AiAgentEditor({ me, id }: { me: Me; id: string }) {
  const tr = useT();
  const [agent, setAgent] = useState<AiAgentDetail | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [connections, setConnections] = useState<ConnectionChoice[]>([]);
  const [models, setModels] = useState<string[] | null>(null);
  /** What the provider just said about images, and which connection it was asked about. */
  const [said, setSaid] = useState<{ connectionId: string; images: string[] } | null>(null);
  const [modelsFailed, setModelsFailed] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setNotice = useToast('success');
  const refuse = useToast('error');
  const [busy, setBusy] = useState(false);
  const [builder, setBuilder] = useState(false);
  const [tab, setTab] = useState<AgentTab>('instructions');

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('tab') === 'tools') setTab('tools');
  }, []);

  const load = useCallback(() => {
    return api<AiAgentDetail>(`/ai-agents/${id}`)
      .then(async (a) => {
        const c = await api<ConnectionChoice[]>(`/ai-connections?workspaceId=${a.workspaceId}`);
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
  const loadModels = useCallback(
    async (cid: string) => {
      setModels(null);
      setModelsFailed(null);
      try {
        const r = await api<
          { ok: true; models: string[]; images: string[] | null } | { ok: false; code: string }
        >(`/ai-connections/${cid}/models`);
        if (r.ok) {
          setModels(r.models);
          if (r.images) setSaid({ connectionId: cid, images: r.images });
        } else setModelsFailed(modelsFailedText(tr));
      } catch (err) {
        // a refusal of the api itself (429 models_rate_limited) says why (21 criterion 9)
        setModelsFailed(
          err instanceof ApiError && err.code === 'models_rate_limited'
            ? errText(tr, err)
            : modelsFailedText(tr),
        );
      }
    },
    [tr],
  );

  useEffect(() => {
    if (connectionId) void loadModels(connectionId);
  }, [connectionId, loadModels]);

  if (failed) {
    return (
      <div className="app">
        <TopBar me={me} current="bots" />
        <main className="page">
          <p className="empty">{tr('ai.couldntLoadTheAiAgent')}</p>
        </main>
      </div>
    );
  }
  if (!agent || !draft) {
    return (
      <div className="app">
        <TopBar me={me} current="bots" />
        <main className="page bot-editor ai-editor">
          <a className="back-link" href="/bots/ai">
            <Icon name="back" size={16} /> {tr('common.aiAgents')}
          </a>
          <EditorSkeleton />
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
    const body = draftBody(tr, draft);
    if (!body.ok) {
      setError(aiErrorText(tr, body.code, {}, 'agent'));
      setTab('advanced');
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
          toolsOff: draft.choice.toolsOff,
          crm: draft.choice.crm,
          skillIds: draft.choice.skillIds,
          mcpTools: draft.choice.mcpTools,
          readImages: draft.readImages,
          checkReplies: draft.checkReplies,
        },
      });
      setAgent(saved);
      setDraft(draftOf(saved));
      setNotice(tr('common.saved'));
    } catch (err) {
      setError(errText(tr, err));
      if (err instanceof ApiError) setTab((t) => agentTabOf(err.code) ?? t);
    } finally {
      setBusy(false);
    }
  }

  async function duplicate() {
    refuse(null);
    try {
      const copy = await api<{ id: string }>(`/ai-agents/${id}/duplicate`, { method: 'POST' });
      window.location.href = `/bots/ai/${copy.id}`;
    } catch (err) {
      refuse(errText(tr, err));
    }
  }

  async function remove() {
    refuse(null);
    try {
      await api(`/ai-agents/${id}`, { method: 'DELETE' });
      window.location.href = '/bots/ai';
    } catch (err) {
      refuse(errText(tr, err));
    }
  }

  const listId = `models-${id}`;
  const checked = draftBody(tr, draft);
  const chosen = connections.find((c) => c.id === draft.connectionId);
  const model = draft.model.trim();
  const blind =
    draft.readImages &&
    model !== '' &&
    chosen !== undefined &&
    !seesImages(model, chosen, said?.connectionId === chosen.id ? said.images : null);

  /** Where who reads this can change the chosen connection. */
  const place = chosen?.own
    ? aiConnectionsHref(agent.workspaceId)
    : me.isSuperAdmin && sharedConnectionsAddress(me);
  const blindText = place
    ? rich(tr, 'ai.thisModelIsntMarked', {}, { a: (c) => <a href={place}>{c}</a> })
    : tr('ai.thisModelIsntMarkedShared');

  return (
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className="page bot-editor ai-editor">
        <a className="back-link" href="/bots/ai">
          <Icon name="back" size={16} /> {tr('common.aiAgents')}
        </a>
        <div className="sales-head">
          <div>
            <h1>{agent.name}</h1>
            <p className="muted">
              {chosen ? `${chosen.name} · ${draft.model || tr('ai.noModel')}` : ''}
            </p>
          </div>
          <div className="row-actions">
            <BuilderButton open={builder} onOpen={() => setBuilder(true)} />
            <button type="button" className="primary" disabled={busy} onClick={() => void save()}>
              {tr('common.save')}
            </button>
            <MoreMenu
              name={agent.name}
              items={[
                { id: 'duplicate', label: tr('ai.duplicate'), onSelect: duplicate },
                {
                  id: 'delete',
                  label: tr('common.delete'),
                  danger: true,
                  question: tr('ai.deleteTheAgentAgent', { agent: agent.name }),
                  onSelect: remove,
                },
              ]}
            />
          </div>
        </div>
        <BuilderHost
          me={me}
          workspaceId={agent.workspaceId}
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
          <div className="flow-layout">
            <div className="agent-column">
              <Tabs
                tabs={[
                  { id: 'instructions', label: tr('ai.instructions') },
                  { id: 'tools', label: tr('ai.tools') },
                  { id: 'advanced', label: tr('ai.advanced') },
                ]}
                value={tab}
                onChange={setTab}
              />
              <section
                className="ui-card agent-card"
                aria-label={tr('ai.instructions')}
                hidden={tab !== 'instructions'}
              >
                <Fields>
                  <label>
                    {tr('common.name')}
                    <input
                      value={draft.name}
                      maxLength={60}
                      onChange={(e) => set({ name: e.target.value })}
                    />
                  </label>
                  <label>
                    {tr('common.connection')}
                    <select
                      aria-describedby="connection-help"
                      value={draft.connectionId}
                      onChange={(e) => set({ connectionId: e.target.value })}
                    >
                      <ConnectionOptions of={connections} />
                    </select>
                    <Hint id="connection-help">{lgpdNotice(tr)}</Hint>
                  </label>
                  <label className="wide">
                    {tr('common.model')}
                    <input
                      value={draft.model}
                      maxLength={200}
                      list={models && models.length > 0 ? listId : undefined}
                      placeholder={tr('ai.eGGpt4oMini')}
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
                  <p className="wide muted model-note" role="status">
                    {blind && blindText}
                  </p>
                  <label className="wide">
                    {tr('ai.instructions')}
                    <textarea
                      rows={10}
                      value={draft.instructions}
                      maxLength={20000}
                      placeholder={tr('ai.eGYouAreTheStores')}
                      onChange={(e) => set({ instructions: e.target.value })}
                    />
                    <span className="muted counter">
                      {tr('ai.numberOf20000', {
                        number: numberText(tr, draft.instructions.length),
                      })}{' '}
                    </span>
                  </label>
                </Fields>
              </section>
              <div className="agent-column" hidden={tab !== 'tools'}>
                <section className="ui-card agent-card" aria-label={tr('ai.readImages')}>
                  <Switch
                    label={tr('ai.readImages')}
                    description={tr('ai.thePhotosCustomersSendGoTo')}
                    checked={draft.readImages}
                    onChange={(readImages) => set({ readImages })}
                  />
                  <p className="muted" role="status">
                    {blind && blindText}
                  </p>
                </section>
                <AgentTools
                  workspaceId={agent.workspaceId}
                  value={draft.choice}
                  onChange={(choice) => set({ choice })}
                />
                <AgentMcpTools
                  workspaceId={agent.workspaceId}
                  value={draft.choice.mcpTools}
                  saved={agent.mcpTools}
                  onChange={(mcpTools) => set({ choice: { ...draft.choice, mcpTools } })}
                />
              </div>
              <section
                className="ui-card agent-card"
                aria-label={tr('ai.advanced')}
                hidden={tab !== 'advanced'}
              >
                <Fields>
                  <label>
                    {tr('ai.temperature')}
                    <input
                      aria-describedby="temperature-help"
                      inputMode="decimal"
                      value={draft.temperature}
                      onChange={(e) => set({ temperature: e.target.value })}
                    />
                    <Hint id="temperature-help">{tr('ai.optionalFrom0To2')}</Hint>
                  </label>
                  <label>
                    {tr('ai.maximumTokensInTheAnswer')}
                    <WithUnit unit={tr('ai.unitTokens')}>
                      <input
                        inputMode="numeric"
                        value={draft.maxTokens}
                        onChange={(e) => set({ maxTokens: e.target.value })}
                      />
                    </WithUnit>
                  </label>
                </Fields>
                <div className="agent-check">
                  <Switch
                    label={tr('ai.checkBeforeAnswering')}
                    description={tr('ai.checkBeforeAnsweringHelp')}
                    checked={draft.checkReplies}
                    onChange={(checkReplies) => set({ checkReplies })}
                  />
                </div>
              </section>
            </div>
            <AiTester
              workspaceId={agent.workspaceId}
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
                      toolsOff: draft.choice.toolsOff,
                      dealFields: draft.choice.crm.dealFields,
                      skillIds: draft.choice.skillIds,
                      mcpTools: draft.choice.mcpTools,
                      checkReplies: draft.checkReplies,
                    }
                  : null
              }
              problem={checked.ok ? null : aiErrorText(tr, checked.code, {}, 'agent')}
            />
          </div>
        </BuilderHost>
      </main>
    </div>
  );
}

function EditorSkeleton() {
  return (
    <Skeleton>
      <div className="sales-head">
        <div>
          <h1>
            <Bone w={200} />
          </h1>
          <p className="muted">
            <Bone w={170} />
          </p>
        </div>
        <div className="row-actions">
          <Bone kind="button" w={130} />
          <Bone kind="button" w={86} />
          <Bone kind="button" w={40} />
        </div>
      </div>
      <div className="flow-layout">
        <div className="agent-column">
          <div className="tabs">
            <Bone kind="button" w={110} />
            <Bone kind="button" w={110} />
            <Bone kind="button" w={90} />
          </div>
          <div className="ui-card agent-card">
            <Fields>
              <FieldBones n={2} />
              <div className="wide">
                <FieldBones n={1} />
              </div>
              <div className="wide">
                <Bone kind="block" w="100%" h={230} />
              </div>
            </Fields>
          </div>
        </div>
        <div className="bot-box">
          <h2>
            <Bone w={80} />
          </h2>
          <Bone kind="block" w="100%" h={260} />
        </div>
      </div>
    </Skeleton>
  );
}

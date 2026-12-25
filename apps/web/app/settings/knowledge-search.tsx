'use client';

import { Bone, Fields, Skeleton, useToast } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import type { ConnectionChoice } from '../../lib/ai';
import { ApiError, api } from '../../lib/client';
import {
  type KnowledgeSearchSetting,
  searchErrorText,
  searchState,
} from '../../lib/knowledge-search';
import { embeddingModels } from '../../lib/models';
import { aiConnectionsHref } from '../../lib/settings';
import { ConnectionOptions } from '../connection-options';
import { useT } from '../i18n';
import { ModelField, useModels } from '../model-field';
import { FieldBones } from '../skeletons';
import { ErrorLine, Hint } from '../ui';
import { Icon } from '../visual';

const BOX = 'bot-box kb-search';
const REFRESH_MS = 5000;

/** Settings › AI connections › Knowledge base search (132-knowledge-by-meaning criteria 18, 19). */
export function KnowledgeSearch({ workspaceId }: { workspaceId: string }) {
  const tr = useT();
  const [connections, setConnections] = useState<ConnectionChoice[] | null>(null);
  const [setting, setSetting] = useState<KnowledgeSearchSetting | null>(null);
  const [draft, setDraft] = useState({ connectionId: '', model: '' });
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setNotice = useToast('success');
  const [busy, setBusy] = useState(false);
  const list = useModels(draft.connectionId || null);
  const url = `/workspaces/${workspaceId}/knowledge-search`;

  const load = useCallback(async () => {
    try {
      const [list, s] = await Promise.all([
        api<ConnectionChoice[]>(`/ai-connections?workspaceId=${workspaceId}`),
        api<KnowledgeSearchSetting>(url),
      ]);
      setConnections(list);
      setSetting(s);
      setDraft({ connectionId: s.connectionId ?? '', model: s.model });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [workspaceId, url]);

  useEffect(() => {
    void load();
  }, [load]);

  // the line of the state follows the work in the background; what is being typed stays
  const live = setting?.connectionId && setting.documents > 0;
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => {
      if (document.hidden) return;
      api<KnowledgeSearchSetting>(url)
        .then(setSetting)
        .catch(() => undefined);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [live, url]);

  const isShared = (id: string | null) => connections?.find((c) => c.id === id)?.own === false;

  async function save() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await api<KnowledgeSearchSetting>(url, {
        method: 'PUT',
        body: { connectionId: draft.connectionId || null, model: draft.model },
      });
      setSetting(saved);
      setNotice(tr('common.saved'));
    } catch (err) {
      setError(
        err instanceof ApiError
          ? searchErrorText(tr, err.code, err.body, isShared(draft.connectionId))
          : searchErrorText(tr, undefined),
      );
    } finally {
      setBusy(false);
    }
  }

  const label = tr('knowledge.knowledgeBaseSearch');
  if (failed) return <ErrorLine error={tr('knowledge.couldntLoadTheSearch')} />;
  if (!connections || !setting) {
    return (
      <section className={BOX}>
        <Skeleton>
          <p className="muted">
            <Bone w="70%" />
          </p>
          <Fields>
            <FieldBones n={2} />
          </Fields>
          <div className="row-actions">
            <Bone kind="button" w={90} />
          </div>
        </Skeleton>
      </section>
    );
  }
  if (connections.length === 0) {
    return (
      <section className={BOX} aria-label={label}>
        <p className="empty">
          <Icon name="spark" size={28} />
          <strong>{tr('connections.noAiConnectionsYet')}</strong>
          <span className="muted">{tr('knowledge.searchNeedsAConnection')}</span>
          <a href={aiConnectionsHref(workspaceId)}>{tr('transcription.addConnection')}</a>
        </p>
      </section>
    );
  }
  const offers = (c: ConnectionChoice) => c.embeddingModel !== null;
  const chosen = connections.find((c) => c.id === draft.connectionId);
  const saved =
    draft.connectionId === (setting.connectionId ?? '') && draft.model === setting.model;
  // said before saving: a connection that only chats has nothing to pick (a saved choice was tried already)
  const noModel =
    !saved &&
    !list.loading &&
    list.failed === null &&
    embeddingModels(list.models, list.embeddings).length === 0;
  return (
    <section className={BOX} aria-label={label}>
      <p className="muted">{tr('knowledge.searchHelp')}</p>
      <Fields>
        <label>
          {tr('common.connection')}
          <select
            aria-describedby="knowledge-search-help"
            value={draft.connectionId}
            onChange={(e) => {
              const c = connections.find((x) => x.id === e.target.value);
              setError(null);
              // a model is of its provider
              setDraft({
                connectionId: c?.id ?? '',
                model: c?.id === setting.connectionId ? setting.model : (c?.embeddingModel ?? ''),
              });
            }}
          >
            <option value="">{tr('knowledge.offSearchByWords')}</option>
            <ConnectionOptions
              of={connections}
              after={(c) => (offers(c) ? '' : tr('knowledge.noEmbeddingsHere'))}
              disabled={(c) => !offers(c)}
            />
          </select>
          <Hint id="knowledge-search-help">
            {chosen
              ? tr('knowledge.searchSentTo')
              : connections.some(offers)
                ? ''
                : tr('knowledge.noConnectionOffersIt')}
          </Hint>
        </label>
        {chosen && (
          <ModelField
            use="embedding"
            label={tr('common.model')}
            value={draft.model}
            list={list}
            placeholder={tr('knowledge.searchModelExample')}
            help={
              chosen.embeddingModel && draft.model === chosen.embeddingModel
                ? tr('knowledge.suggestedModel')
                : undefined
            }
            none={noModel ? tr('knowledge.noModelForTheSearch') : undefined}
            onChange={(model) => setDraft((d) => ({ ...d, model }))}
          />
        )}
      </Fields>
      {/* of what is saved: not beside another choice */}
      {saved && <State setting={setting} shared={isShared(setting.connectionId)} />}
      <ErrorLine error={error} />
      <div className="row-actions">
        <button
          type="button"
          className="primary"
          disabled={busy || (!!chosen && !draft.model.trim())}
          onClick={() => void save()}
        >
          {tr('common.save')}
        </button>
      </div>
    </section>
  );
}

/** One line about the choice that is saved. */
function State({ setting, shared }: { setting: KnowledgeSearchSetting; shared: boolean }) {
  const tr = useT();
  const state = searchState(tr, setting);
  const { documents, ready, workspaceId } = setting;
  switch (state.kind) {
    case 'off':
      return null;
    case 'empty':
      return (
        <p>
          <a href={`/bots/knowledge?${new URLSearchParams({ workspace: workspaceId })}`}>
            {tr('knowledge.addDocumentsFirst')}
          </a>
        </p>
      );
    case 'preparing':
      return (
        <p className="muted" role="status">
          {tr('knowledge.preparingDocuments', { ready, documents })}
        </p>
      );
    case 'ready':
      return (
        <p className="muted" role="status">
          {tr('knowledge.searchReady', { documents })}
        </p>
      );
    case 'key':
      return (
        <p className="kb-warning" role="status">
          {state.text}{' '}
          {shared ? (
            tr('knowledge.platformFixesTheKey')
          ) : (
            <a href={aiConnectionsHref(workspaceId)}>{tr('knowledge.checkTheKey')}</a>
          )}
          {shared ? ' ' : '. '}
          {tr('knowledge.agentsSearchByWords')}
        </p>
      );
    case 'limit':
      return (
        <p className="kb-warning" role="status">
          {state.text}{' '}
          {shared ? (
            tr('knowledge.platformRaisesTheLimit')
          ) : (
            <a href={aiConnectionsHref(workspaceId)}>{tr('knowledge.raiseTheLimit')}</a>
          )}{' '}
          {tr('knowledge.agentsSearchByWords')}
        </p>
      );
    default:
      return (
        <p className="kb-warning" role="status">
          {state.text}
        </p>
      );
  }
}

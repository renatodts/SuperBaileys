'use client';

import {
  Bone,
  Bones,
  Card,
  ChipsInput,
  chipLabels,
  chipsOf,
  FieldGroup,
  Fields,
  Skeleton,
  useToast,
  WithUnit,
} from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  aiErrorText,
  aiFailureText,
  type Connection,
  type ConnectionWorkspace,
  connectionActive,
  formatTokens,
  inUseText,
  lgpdNotice,
  type Preset,
  parseBudget,
  type TestResult,
  type UsageRow,
  usageShown,
} from '../../lib/ai';
import { ApiError, api } from '../../lib/client';
import { monthLabel } from '../../lib/dates';
import type { Translate } from '../../lib/i18n';
import { severalWorkspaces } from '../../lib/mode';
import { addressExample, providerName } from '../../lib/server-text';
import { minutesUsed } from '../../lib/transcription';
import { FormDialog } from '../form-dialog';
import { useT } from '../i18n';
import { EmptyState, Hint } from '../ui';
import { Icon } from '../visual';
import { ConnectionCard, WorkspacesDialog } from './connection-cards';
import { AddButton, useSettings } from './parts';

interface Form {
  id: string | null;
  name: string;
  preset: string;
  baseUrl: string;
  apiKey: string;
  defaultModel: string;
  budget: string;
  audioMinutes: string;
  imageModels: string[];
  hasKey: boolean;
  keyHint: string | null;
}

const blank = (tr: Translate, preset?: Preset): Form => ({
  id: null,
  name: preset && preset.id !== 'custom' ? preset.label : '',
  preset: preset?.id ?? 'openai',
  baseUrl: preset?.baseUrl ?? '',
  apiKey: '',
  defaultModel: '',
  budget: formatTokens(tr, 2_000_000),
  audioMinutes: '300',
  imageModels: [],
  hasKey: false,
  keyHint: null,
});

/** Platform › AI connections (13-ai-agents S1, S4; 118-workspaces-only criteria 6-8). */
export function PlatformConnections() {
  const tr = useT();
  const { me } = useSettings();
  const [presets, setPresets] = useState<Preset[]>([]);
  const [list, setList] = useState<Connection[] | null>(null);
  const [workspaces, setWorkspaces] = useState<ConnectionWorkspace[]>([]);
  /** The connection whose workspaces are open. */
  const [sharing, setSharing] = useState<string | null>(null);
  const [usage, setUsage] = useState<{ month: string; rows: UsageRow[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const setError = useToast('error');
  const setNotice = useToast('success');
  const warn = useToast('warning');
  /** The connections being tested or activated. */
  const [busy, setBusy] = useState<string[]>([]);
  /** The connection whose pressed button was off for a while, or went away. */
  const [moved, setMoved] = useState<string | null>(null);

  /** Two reads may cross: only the newest one counts. */
  const reads = useRef(0);
  const load = useCallback(async () => {
    reads.current += 1;
    const read = reads.current;
    try {
      const [l, u] = await Promise.all([
        api<{ connections: Connection[]; workspaces: ConnectionWorkspace[] }>(
          '/admin/ai/connections',
        ),
        api<{ month: string; rows: UsageRow[] }>('/admin/ai/usage'),
      ]);
      if (read !== reads.current) return;
      setList(l.connections);
      setWorkspaces(l.workspaces);
      setUsage(u);
      setFailed(false);
    } catch {
      if (read === reads.current) setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
    void api<Preset[]>('/ai-presets').then(setPresets, () => undefined);
  }, [load]);

  /** What the api just accepted is shown even if the list can't be read again. */
  const allowed = async (id: string, workspaceId: string, on: boolean) => {
    setList(
      (l) =>
        l?.map((c) =>
          c.id === id
            ? {
                ...c,
                workspaceIds: [
                  ...c.workspaceIds.filter((w) => w !== workspaceId),
                  ...(on ? [workspaceId] : []),
                ],
              }
            : c,
        ) ?? null,
    );
    await load();
  };

  const several = severalWorkspaces(me);
  /** Personal: the one workspace, while it is active. */
  const only = several ? undefined : workspaces[0];
  const shared = list?.find((c) => c.id === sharing);

  // the pressed button lost the focus: it goes to the first one of the card
  useEffect(() => {
    if (!moved) return;
    setMoved(null);
    if (document.activeElement === document.body)
      document.getElementById(`connection-${moved}`)?.querySelector('button')?.focus();
  }, [moved]);

  const presetOf = (id: string) => presets.find((p) => p.id === id);

  function edit(c: Connection) {
    setError(null);
    setNotice(null);
    warn(null);
    setForm({
      id: c.id,
      name: c.name,
      preset: c.preset,
      baseUrl: c.baseUrl,
      apiKey: '',
      defaultModel: c.defaultModel ?? '',
      budget: formatTokens(tr, c.monthlyTokensPerWorkspace),
      audioMinutes: String(c.monthlyAudioMinutesPerWorkspace),
      imageModels: c.imageModels,
      hasKey: c.keyState !== 'none',
      keyHint: c.keyState === 'ok' ? c.keyHint : null,
    });
  }

  /** The text of what went wrong, or null. */
  async function save(): Promise<string | null> {
    if (!form) return null;
    setNotice(null);
    const budget = parseBudget(tr, form.budget);
    if (budget === undefined) {
      return aiErrorText(tr, 'invalid_budget', {}, 'connection');
    }
    // empty keeps the stored value (27-audio-transcription criterion 25)
    const audio = form.audioMinutes.trim() === '' ? undefined : parseBudget(tr, form.audioMinutes);
    if (form.audioMinutes.trim() !== '' && (audio === undefined || audio > 100_000)) {
      return aiErrorText(tr, 'invalid_audio_minutes', {}, 'connection');
    }
    const audioPart = audio === undefined ? {} : { monthlyAudioMinutesPerWorkspace: audio };
    try {
      if (form.id) {
        const saved = await api<Connection>(`/admin/ai/connections/${form.id}`, {
          method: 'PATCH',
          body: {
            name: form.name,
            baseUrl: form.baseUrl,
            ...(form.apiKey ? { apiKey: form.apiKey } : {}),
            defaultModel: form.defaultModel || null,
            monthlyTokensPerWorkspace: budget,
            imageModels: form.imageModels,
            ...audioPart,
          },
        });
        // the connection does not work until the key is typed again
        if (saved.keyDropped) warn(tr('connections.theKeyWasRemovedBecauseThe'));
        else setNotice(tr('common.saved'));
      } else {
        const added = await api<Connection>('/admin/ai/connections', {
          method: 'POST',
          body: {
            name: form.name,
            preset: form.preset,
            baseUrl: form.baseUrl,
            ...(form.apiKey ? { apiKey: form.apiKey } : {}),
            defaultModel: form.defaultModel || null,
            monthlyTokensPerWorkspace: budget,
            imageModels: form.imageModels,
            ...audioPart,
          },
        });
        setNotice(tr('connections.connectionAdded'));
        // nobody may use it yet: the next step opens by itself
        if (several) setSharing(added.id);
      }
      setForm(null);
      await load();
      return null;
    } catch (err) {
      return aiErrorText(
        tr,
        err instanceof ApiError ? err.code : undefined,
        err instanceof ApiError ? err.body : {},
        'connection',
      );
    }
  }

  async function removeKey(id: string) {
    try {
      await api(`/admin/ai/connections/${id}`, { method: 'PATCH', body: { apiKey: null } });
      setForm(null);
      setNotice(tr('connections.keyRemoved'));
      await load();
      return null;
    } catch (err) {
      return aiErrorText(tr, err instanceof ApiError ? err.code : undefined, {}, 'connection');
    }
  }

  async function remove(c: Connection) {
    setError(null);
    setNotice(null);
    try {
      await api(`/admin/ai/connections/${c.id}`, { method: 'DELETE' });
      setList((l) => l?.filter((x) => x.id !== c.id) ?? null);
      await load();
      setNotice(tr('connections.connectionDeleted'));
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === 'connection_in_use'
          ? inUseText(tr, err.body, 'all', !several)
          : aiErrorText(tr, err instanceof ApiError ? err.code : undefined, {}, 'connection'),
      );
    }
  }

  /** Personal: the one workspace starts or stops using it. */
  async function activate(c: Connection, workspace: ConnectionWorkspace, on: boolean) {
    setError(null);
    setNotice(null);
    setBusy((b) => [...b, c.id]);
    try {
      await api(`/admin/ai/connections/${c.id}/workspaces/${workspace.id}`, {
        method: 'PUT',
        body: { allowed: on },
      });
      await allowed(c.id, workspace.id, on);
      setNotice(
        tr(on ? 'connections.nameActivated' : 'connections.nameDeactivated', { name: c.name }),
      );
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === 'connection_in_use'
          ? inUseText(tr, err.body, 'workspace', true)
          : tr('common.couldntSaveWhat', { what: c.name }),
      );
    }
    setBusy((b) => b.filter((id) => id !== c.id));
    setMoved(c.id);
  }

  async function test(c: Connection) {
    setError(null);
    setNotice(null);
    setBusy((b) => [...b, c.id]);
    const failed = (text: string) => setError(tr('connections.nameFailed', { name: c.name, text }));
    try {
      const r = await api<TestResult>(`/admin/ai/connections/${c.id}/test`, { method: 'POST' });
      if (!r.ok) failed(aiFailureText(tr, r));
      else
        setNotice(
          r.via === 'chat'
            ? tr('connections.nameConnectedNoList', { name: c.name })
            : tr('connections.nameConnected', { name: c.name, count: r.count }),
        );
    } catch (err) {
      failed(aiErrorText(tr, err instanceof ApiError ? err.code : undefined, {}, 'connection'));
    }
    setBusy((b) => b.filter((id) => id !== c.id));
    setMoved(c.id);
  }

  const card = (c: Connection, active: boolean) => (
    <ConnectionCard
      key={c.id}
      connection={c}
      provider={providerName(tr, presetOf(c.preset) ?? { id: c.preset, label: c.preset })}
      active={active}
      workspaces={workspaces}
      several={several}
      busy={busy.includes(c.id)}
      onTest={() => void test(c)}
      onEdit={() => edit(c)}
      onChoose={() => setSharing(c.id)}
      onActivate={only && ((on) => void activate(c, only, on))}
      onDelete={() => remove(c)}
    />
  );
  const active = list?.filter((c) => connectionActive(c, workspaces, !several)) ?? [];
  const inactive = list?.filter((c) => !active.includes(c)) ?? [];
  const rows = usageShown(usage?.rows ?? [], several, only?.id);

  return (
    <>
      <AddButton
        label={tr('connections.newConnection')}
        onClick={() => {
          setError(null);
          setNotice(null);
          setForm(blank(tr, presetOf('openai')));
        }}
      />
      {shared && (
        <WorkspacesDialog
          connection={shared}
          workspaces={workspaces}
          onChanged={(w, on) => allowed(shared.id, w, on)}
          onClose={() => {
            setSharing(null);
            setMoved(shared.id);
          }}
        />
      )}
      {form && (
        <FormDialog
          title={form.id ? tr('connections.editConnection') : tr('connections.newConnection')}
          size="wide"
          onSave={save}
          onClose={() => setForm(null)}
          dirty={
            form.imageModels.join() !==
            (list?.find((c) => c.id === form.id)?.imageModels ?? []).join()
          }
          apart={
            form.id !== null &&
            form.hasKey && {
              label: tr('connections.removeKey'),
              run: () => removeKey(form.id as string),
            }
          }
        >
          <FieldGroup title={tr('connections.access')}>
            <Fields>
              <label>
                {tr('connections.provider')}
                <select
                  aria-describedby="provider-help"
                  value={form.preset}
                  disabled={form.id !== null}
                  onChange={(e) => {
                    const p = presetOf(e.target.value);
                    setForm({
                      ...form,
                      preset: e.target.value,
                      baseUrl: p?.baseUrl ?? '',
                      name:
                        !form.name || presets.some((x) => x.label === form.name)
                          ? p && p.id !== 'custom'
                            ? p.label
                            : ''
                          : form.name,
                    });
                  }}
                >
                  {presets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {providerName(tr, p)}
                    </option>
                  ))}
                </select>
                <Hint id="provider-help">{lgpdNotice(tr)}</Hint>
              </label>
              <label>
                {tr('common.name')}
                <input
                  value={form.name}
                  maxLength={60}
                  required
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </label>
              <label className="wide">
                {tr('connections.baseUrl')}
                <input
                  aria-describedby="base-url-help"
                  value={form.baseUrl}
                  maxLength={300}
                  required
                  placeholder={addressExample(tr, presetOf(form.preset)?.baseUrlHint)}
                  onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
                />
                <Hint id="base-url-help">
                  {form.preset === 'cloudflare'
                    ? tr('connections.putYourCloudflareAccountIdInside')
                    : form.preset === 'custom'
                      ? tr('connections.itMustBeOpenaiCompatible')
                      : tr('connections.alreadyFilledInForThisProvider')}
                </Hint>
              </label>
              <label className="wide">
                {tr('connections.apiKey')}
                <input
                  aria-describedby={
                    form.preset === 'cloudflare' || form.hasKey ? 'api-key-help' : undefined
                  }
                  type="password"
                  autoComplete="off"
                  value={form.apiKey}
                  maxLength={500}
                  onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
                />
                {(form.preset === 'cloudflare' || form.hasKey) && (
                  <Hint id="api-key-help">
                    {form.hasKey &&
                      `${
                        form.keyHint
                          ? tr('connections.leaveBlankToKeepTheCurrent', { keyHint: form.keyHint })
                          : tr('connections.leaveBlankToKeep')
                      } `}
                    {form.preset === 'cloudflare' && tr('connections.useAnApiTokenWithThe')}
                  </Hint>
                )}
              </label>
            </Fields>
          </FieldGroup>
          <FieldGroup title={tr('connections.models')}>
            <Fields>
              <label className="wide">
                {tr('connections.defaultModel')}
                <input
                  aria-describedby="default-model-help"
                  value={form.defaultModel}
                  maxLength={200}
                  onChange={(e) => setForm({ ...form, defaultModel: e.target.value })}
                />
                <Hint id="default-model-help">{tr('common.optional')}</Hint>
              </label>
              <div className="chips-field wide">
                <span className="field-label">{tr('connections.modelsThatAcceptImages')}</span>
                <ChipsInput
                  label={tr('connections.modelsThatAcceptImages')}
                  items={chipsOf(form.imageModels)}
                  describedBy="image-models-help"
                  onChange={(items) => setForm({ ...form, imageModels: chipLabels(items) })}
                />
                <Hint id="image-models-help">{tr('connections.theAiAgentsThatUseThese')}</Hint>
              </div>
            </Fields>
          </FieldGroup>
          <FieldGroup
            title={tr(
              several ? 'connections.monthlyLimitPerWorkspace' : 'connections.monthlyLimit',
            )}
          >
            <Fields>
              <label>
                {tr('connections.monthlyTokenLimitPerWorkspace')}
                <WithUnit unit={tr('connections.unitTokens')}>
                  <input
                    inputMode="numeric"
                    value={form.budget}
                    onChange={(e) => setForm({ ...form, budget: e.target.value })}
                  />
                </WithUnit>
              </label>
              <label>
                {tr('connections.audioMinutesPerWorkspaceAMonth')}
                <WithUnit unit={tr('connections.unitMinutes')}>
                  <input
                    inputMode="numeric"
                    value={form.audioMinutes}
                    onChange={(e) => setForm({ ...form, audioMinutes: e.target.value })}
                  />
                </WithUnit>
              </label>
            </Fields>
          </FieldGroup>
        </FormDialog>
      )}

      {failed && !list ? (
        <p className="empty">{tr('connections.couldntLoadTheConnections')}</p>
      ) : list === null ? (
        <Skeleton>
          <ul className="ai-list">
            <Bones n={2}>
              {(i) => (
                <li>
                  <Card
                    icon={<Icon name="spark" />}
                    title={<Bone w={120 + i * 40} />}
                    description={<Bone w={200} />}
                    actions={
                      <>
                        <Bone kind="button" w={76} />
                        <Bone kind="button" w={70} />
                        <Bone kind="button" w={40} />
                      </>
                    }
                  />
                </li>
              )}
            </Bones>
          </ul>
        </Skeleton>
      ) : list.length === 0 ? (
        <EmptyState
          icon="spark"
          title={tr('connections.noAiConnectionsYet')}
          text={tr(
            several ? 'connections.addAProviderThenChoose' : 'connections.addAProviderToStart',
          )}
        />
      ) : (
        <>
          {active.length > 0 && <ul className="ai-list">{active.map((c) => card(c, true))}</ul>}
          {inactive.length > 0 && (
            <section className="ai-inactive" aria-labelledby="ai-inactive">
              <h2 id="ai-inactive">{tr('connections.notActive')}</h2>
              <ul className="ai-list">{inactive.map((c) => card(c, false))}</ul>
            </section>
          )}
        </>
      )}

      {usage && (several || only) && (
        <section className="bot-box" aria-label={tr('connections.usage')}>
          <h2>{tr('connections.usageInMonth', { month: monthLabel(tr, usage.month) })}</h2>
          {rows.length === 0 ? (
            <p className="muted">{tr('connections.noUsageThisMonth')}</p>
          ) : (
            <div className="scroll-x">
              <table>
                <thead>
                  <tr>
                    {several && <th>{tr('common.workspace')}</th>}
                    <th>{tr('common.connection')}</th>
                    <th>{tr('connections.calls')}</th>
                    <th>{tr('connections.inputTokens')}</th>
                    <th>{tr('connections.outputTokens')}</th>
                    <th>{tr('connections.ofTheLimit')}</th>
                    <th>{tr('connections.transcribedAudio')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={`${r.workspaceId}:${r.connectionId ?? '-'}`}>
                      {several && <td data-label={tr('common.workspace')}>{r.workspaceName}</td>}
                      <td data-label={tr('common.connection')}>
                        {r.connectionName ?? tr('connections.deletedConnection')}
                      </td>
                      <td data-label={tr('connections.calls')}>{formatTokens(tr, r.calls)}</td>
                      <td data-label={tr('connections.input')}>
                        {formatTokens(tr, r.promptTokens)}
                      </td>
                      <td data-label={tr('connections.output')}>
                        {formatTokens(tr, r.completionTokens)}
                      </td>
                      <td data-label={tr('connections.ofTheLimit')}>
                        {r.budget === null
                          ? '-'
                          : tr('connections.formattokensOfFormattokens2', {
                              formatTokens: formatTokens(tr, r.promptTokens + r.completionTokens),
                              formatTokens2: formatTokens(tr, r.budget),
                            })}
                      </td>
                      <td data-label={tr('connections.transcribedAudio')}>
                        {r.audioSeconds > 0 || r.audioLimitMinutes !== null
                          ? tr('connections.minutesusedOfAudiolimitminutesMin', {
                              minutesUsed: minutesUsed(r.audioSeconds),
                              audioLimitMinutes: r.audioLimitMinutes ?? '-',
                            })
                          : '-'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </>
  );
}

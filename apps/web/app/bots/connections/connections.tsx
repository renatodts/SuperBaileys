'use client';

import {
  Bone,
  Bones,
  ChipsInput,
  chipLabels,
  chipsOf,
  FieldGroup,
  Fields,
  Skeleton,
  useToast,
  WithUnit,
} from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import {
  aiErrorText,
  aiFailureText,
  type Connection,
  formatTokens,
  lgpdNotice,
  type Preset,
  parseBudget,
  type TestResult,
  type UsageRow,
} from '../../../lib/ai';
import { ApiError, api } from '../../../lib/client';
import { monthLabel } from '../../../lib/dates';
import type { Translate } from '../../../lib/i18n';
import { addressExample, providerName } from '../../../lib/server-text';
import { minutesUsed } from '../../../lib/transcription';
import type { Me } from '../../../lib/types';
import { FormDialog } from '../../form-dialog';
import { useT } from '../../i18n';
import { EmptyState, Hint, MoreMenu } from '../../ui';
import { Icon } from '../../visual';
import { BotArea } from '../area';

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
});

const keyLabel = (tr: Translate, c: Connection) =>
  c.keyState === 'unreadable'
    ? tr('connections.unreadableKeyEnterItAgain')
    : c.keyState === 'ok'
      ? tr('connections.keyKeyhint', { keyHint: c.keyHint ?? '' })
      : tr('connections.noKey');

/** "Bots › AI connections" (13-ai-agents S1, S4): masters only. */
export function Connections({ me }: { me: Me }) {
  const tr = useT();
  const [presets, setPresets] = useState<Preset[]>([]);
  const [list, setList] = useState<Connection[] | null>(null);
  const [usage, setUsage] = useState<{ month: string; rows: UsageRow[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const setError = useToast('error');
  const setNotice = useToast('success');
  const warn = useToast('warning');
  const [tests, setTests] = useState<Record<string, { busy: boolean; text: string; ok: boolean }>>(
    {},
  );

  const load = useCallback(async () => {
    try {
      const [l, u] = await Promise.all([
        api<Connection[]>('/ai-connections'),
        api<{ month: string; rows: UsageRow[] }>('/ai-usage'),
      ]);
      setList(l);
      setUsage(u);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
    void api<Preset[]>('/ai-presets').then(setPresets, () => undefined);
  }, [load]);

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
      budget: formatTokens(tr, c.monthlyTokensPerCompany),
      audioMinutes: String(c.monthlyAudioMinutesPerCompany),
      imageModels: c.imageModels,
      hasKey: c.keyState !== 'none',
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
    const audioPart = audio === undefined ? {} : { monthlyAudioMinutesPerCompany: audio };
    try {
      if (form.id) {
        const saved = await api<Connection>(`/ai-connections/${form.id}`, {
          method: 'PATCH',
          body: {
            name: form.name,
            baseUrl: form.baseUrl,
            ...(form.apiKey ? { apiKey: form.apiKey } : {}),
            defaultModel: form.defaultModel || null,
            monthlyTokensPerCompany: budget,
            imageModels: form.imageModels,
            ...audioPart,
          },
        });
        // the connection does not work until the key is typed again
        if (saved.keyDropped) warn(tr('connections.theKeyWasRemovedBecauseThe'));
        else setNotice(tr('common.saved'));
      } else {
        await api<Connection>('/ai-connections', {
          method: 'POST',
          body: {
            name: form.name,
            preset: form.preset,
            baseUrl: form.baseUrl,
            ...(form.apiKey ? { apiKey: form.apiKey } : {}),
            defaultModel: form.defaultModel || null,
            monthlyTokensPerCompany: budget,
            imageModels: form.imageModels,
            ...audioPart,
          },
        });
        setNotice(tr('connections.connectionAdded'));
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
      await api(`/ai-connections/${id}`, { method: 'PATCH', body: { apiKey: null } });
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
      await api(`/ai-connections/${c.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(
        aiErrorText(
          tr,
          err instanceof ApiError ? err.code : undefined,
          err instanceof ApiError ? err.body : {},
          'connection',
        ),
      );
    }
  }

  async function test(c: Connection) {
    setTests((t) => ({ ...t, [c.id]: { busy: true, text: tr('connections.testing'), ok: true } }));
    try {
      const r = await api<TestResult>(`/ai-connections/${c.id}/test`, { method: 'POST' });
      const text = r.ok
        ? r.via === 'chat'
          ? tr('connections.connectedTheProviderDoesntListModels')
          : tr('connections.connectedCountModelsAvailableModels', {
              count: r.count,
              models: r.models.length ? ` ${r.models.join(', ')}` : '',
            })
        : aiFailureText(tr, r);
      setTests((t) => ({ ...t, [c.id]: { busy: false, text, ok: r.ok } }));
    } catch (err) {
      setTests((t) => ({
        ...t,
        [c.id]: {
          busy: false,
          text: aiErrorText(tr, err instanceof ApiError ? err.code : undefined, {}, 'connection'),
          ok: false,
        },
      }));
    }
  }

  return (
    <BotArea
      me={me}
      page="connections"
      action={
        <button
          type="button"
          className="primary"
          onClick={() => {
            setError(null);
            setNotice(null);
            setForm(blank(tr, presetOf('openai')));
          }}
        >
          <Icon name="plus" /> {tr('connections.newConnection')}
        </button>
      }
    >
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
                    {form.hasKey && `${tr('connections.leaveBlankToKeepTheCurrent')} `}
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
          <FieldGroup title={tr('connections.monthlyLimitPerCompany')}>
            <Fields>
              <label>
                {tr('connections.monthlyTokenLimitPerCompany')}
                <WithUnit unit={tr('connections.unitTokens')}>
                  <input
                    inputMode="numeric"
                    value={form.budget}
                    onChange={(e) => setForm({ ...form, budget: e.target.value })}
                  />
                </WithUnit>
              </label>
              <label>
                {tr('connections.audioMinutesPerCompanyAMonth')}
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

      {failed ? (
        <p className="empty">{tr('connections.couldntLoadTheConnections')}</p>
      ) : list === null ? (
        <Skeleton>
          <ul className="ai-list">
            <Bones n={2}>
              {(i) => (
                <li className="bot-box">
                  <div className="ai-row">
                    <div>
                      <strong>
                        <Bone w={120 + i * 40} />
                      </strong>
                      <p className="muted">
                        <Bone w={300} />
                      </p>
                      <p className="muted ai-url">
                        <Bone w={200} />
                      </p>
                    </div>
                    <div className="row-actions">
                      <Bone kind="button" w={76} />
                      <Bone kind="button" w={70} />
                      <Bone kind="button" w={40} />
                    </div>
                  </div>
                </li>
              )}
            </Bones>
          </ul>
        </Skeleton>
      ) : list.length === 0 ? (
        <EmptyState
          icon="spark"
          title={tr('connections.noAiConnectionsYet')}
          text={tr('connections.theAgencysAiProvidersWithThe')}
        />
      ) : (
        <ul className="ai-list">
          {list.map((c) => (
            <li key={c.id} className="bot-box">
              <div className="ai-row">
                <div>
                  <strong>{c.name}</strong>
                  <p className="muted">
                    {providerName(tr, presetOf(c.preset) ?? { id: c.preset, label: c.preset })} ·{' '}
                    {keyLabel(tr, c)}
                    {c.defaultModel
                      ? tr('connections.defaultModelDefaultmodel', {
                          defaultModel: c.defaultModel,
                        })
                      : ''}{' '}
                    ·{' '}
                    {c.agents === 1
                      ? tr('connections.n1Agent')
                      : tr('connections.agentsAgents', { agents: c.agents })}
                  </p>
                  <p className="muted ai-url">{c.baseUrl}</p>
                </div>
                <div className="row-actions">
                  <button type="button" disabled={tests[c.id]?.busy} onClick={() => void test(c)}>
                    {tr('common.test')}
                  </button>
                  <button type="button" onClick={() => edit(c)}>
                    {tr('common.edit')}
                  </button>
                  <MoreMenu
                    name={c.name}
                    items={[
                      {
                        id: 'delete',
                        label: tr('common.delete'),
                        danger: true,
                        question: tr('connections.deleteTheConnectionC', { c: c.name }),
                        onSelect: () => remove(c),
                      },
                    ]}
                  />
                </div>
              </div>
              {tests[c.id] && (
                <p className={tests[c.id]?.ok ? 'notice' : 'error'} role="status">
                  {tests[c.id]?.text}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}

      {usage && (
        <section className="bot-box" aria-label={tr('connections.usage')}>
          <h2>{tr('connections.usageInMonth', { month: monthLabel(tr, usage.month) })}</h2>
          {usage.rows.length === 0 ? (
            <p className="muted">{tr('connections.noUsageThisMonth')}</p>
          ) : (
            <div className="scroll-x">
              <table>
                <thead>
                  <tr>
                    <th>{tr('common.company')}</th>
                    <th>{tr('common.connection')}</th>
                    <th>{tr('connections.calls')}</th>
                    <th>{tr('connections.inputTokens')}</th>
                    <th>{tr('connections.outputTokens')}</th>
                    <th>{tr('connections.ofTheLimit')}</th>
                    <th>{tr('connections.transcribedAudio')}</th>
                  </tr>
                </thead>
                <tbody>
                  {usage.rows.map((r) => (
                    <tr key={`${r.companyId}:${r.connectionId ?? '-'}`}>
                      <td data-label={tr('common.company')}>{r.companyName}</td>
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
    </BotArea>
  );
}

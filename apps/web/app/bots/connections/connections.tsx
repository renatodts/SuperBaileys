'use client';

import { ChipsInput, chipLabels, chipsOf } from '@superbaileys/ui';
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
import { TopBar } from '../../chrome';
import { useT } from '../../i18n';
import { ConfirmButton, ErrorLine, Hint } from '../../ui';
import { Icon } from '../../visual';
import { BotTabs } from '../tabs';
import { AgencyTools } from './agency-tools';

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

/** "Bots › Conexões de IA" (13-ai-agents S1, S4): masters only. */
export function Connections({ me }: { me: Me }) {
  const tr = useT();
  const [presets, setPresets] = useState<Preset[]>([]);
  const [list, setList] = useState<Connection[] | null>(null);
  const [usage, setUsage] = useState<{ month: string; rows: UsageRow[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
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

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setError(null);
    setNotice(null);
    const budget = parseBudget(tr, form.budget);
    if (budget === undefined) {
      setError(aiErrorText(tr, 'invalid_budget', {}, 'connection'));
      return;
    }
    // empty keeps the stored value (27-audio-transcription criterion 25)
    const audio = form.audioMinutes.trim() === '' ? undefined : parseBudget(tr, form.audioMinutes);
    if (form.audioMinutes.trim() !== '' && (audio === undefined || audio > 100_000)) {
      setError(aiErrorText(tr, 'invalid_audio_minutes', {}, 'connection'));
      return;
    }
    const audioPart = audio === undefined ? {} : { monthlyAudioMinutesPerCompany: audio };
    setBusy(true);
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
        setNotice(
          saved.keyDropped ? tr('connections.theKeyWasRemovedBecauseThe') : tr('common.saved'),
        );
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
    } catch (err) {
      setError(
        aiErrorText(
          tr,
          err instanceof ApiError ? err.code : undefined,
          err instanceof ApiError ? err.body : {},
          'connection',
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  async function removeKey(id: string) {
    setError(null);
    try {
      await api(`/ai-connections/${id}`, { method: 'PATCH', body: { apiKey: null } });
      setForm(null);
      setNotice(tr('connections.keyRemoved'));
      await load();
    } catch (err) {
      setError(aiErrorText(tr, err instanceof ApiError ? err.code : undefined, {}, 'connection'));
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
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className="page bots ai-page">
        <h1>{tr('common.bots')}</h1>
        <BotTabs me={me} current="connections">
          <p className="muted">{tr('connections.theAgencysAiProvidersWithThe')}</p>
          {!form && (
            <button
              type="button"
              className="primary"
              onClick={() => {
                setNotice(null);
                setForm(blank(tr, presetOf('openai')));
              }}
            >
              <Icon name="plus" />

              {tr('connections.newConnection')}
            </button>
          )}
          <ErrorLine error={error} />
          {notice && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}

          {form && (
            <form
              className="bot-box ai-form"
              onSubmit={save}
              aria-label={tr('connections.aiConnection')}
            >
              <h2>
                {form.id ? tr('connections.editConnection') : tr('connections.newConnection')}
              </h2>
              <div className="bot-grid">
                <label>
                  {tr('connections.provider')}
                  <select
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
                    aria-describedby={form.preset === 'cloudflare' ? 'api-key-help' : undefined}
                    type="password"
                    autoComplete="off"
                    value={form.apiKey}
                    maxLength={500}
                    placeholder={form.hasKey ? tr('connections.leaveBlankToKeepTheCurrent') : ''}
                    onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
                  />
                  {form.preset === 'cloudflare' && (
                    <Hint id="api-key-help">{tr('connections.useAnApiTokenWithThe')}</Hint>
                  )}
                </label>
                <label>
                  {tr('connections.defaultModel')}
                  <input
                    aria-describedby="default-model-help"
                    value={form.defaultModel}
                    maxLength={200}
                    onChange={(e) => setForm({ ...form, defaultModel: e.target.value })}
                  />
                  <Hint id="default-model-help">{tr('common.optional')}</Hint>
                </label>
                <label>
                  {tr('connections.monthlyTokenLimitPerCompany')}
                  <input
                    inputMode="numeric"
                    value={form.budget}
                    onChange={(e) => setForm({ ...form, budget: e.target.value })}
                  />
                </label>
                <label>
                  {tr('connections.audioMinutesPerCompanyAMonth')}
                  <input
                    inputMode="numeric"
                    value={form.audioMinutes}
                    onChange={(e) => setForm({ ...form, audioMinutes: e.target.value })}
                  />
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
              </div>
              <p className="muted">{lgpdNotice(tr)}</p>
              <div className="row-actions">
                <button type="submit" className="primary" disabled={busy}>
                  {tr('common.save')}
                </button>
                <button type="button" onClick={() => setForm(null)}>
                  {tr('common.cancel')}
                </button>
                {form.id && form.hasKey && (
                  <button type="button" onClick={() => void removeKey(form.id as string)}>
                    {tr('connections.removeKey')}
                  </button>
                )}
              </div>
            </form>
          )}

          {failed ? (
            <p className="empty">{tr('connections.couldntLoadTheConnections')}</p>
          ) : list === null ? (
            <p className="empty">{tr('common.loading')}</p>
          ) : list.length === 0 ? (
            <p className="empty">
              <Icon name="bot" size={28} />
              <strong>{tr('connections.noAiConnectionsYet')}</strong>
            </p>
          ) : (
            <ul className="ai-list">
              {list.map((c) => (
                <li key={c.id} className="bot-box">
                  <div className="ai-row">
                    <div>
                      <strong>{c.name}</strong>
                      <p className="muted">
                        {providerName(tr, presetOf(c.preset) ?? { id: c.preset, label: c.preset })}{' '}
                        · {keyLabel(tr, c)}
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
                      <button
                        type="button"
                        disabled={tests[c.id]?.busy}
                        onClick={() => void test(c)}
                      >
                        {tr('common.test')}
                      </button>
                      <button type="button" onClick={() => edit(c)}>
                        {tr('common.edit')}
                      </button>
                      <ConfirmButton
                        label={tr('common.delete')}
                        question={tr('connections.deleteTheConnectionC', { c: c.name })}
                        confirmLabel={tr('common.delete')}
                        onConfirm={() => remove(c)}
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

          <AgencyTools />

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
                                  formatTokens: formatTokens(
                                    tr,
                                    r.promptTokens + r.completionTokens,
                                  ),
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
        </BotTabs>
      </main>
    </div>
  );
}

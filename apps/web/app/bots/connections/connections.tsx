'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  aiErrorText,
  aiFailureText,
  type Connection,
  formatTokens,
  LGPD_NOTICE,
  monthLabel,
  type Preset,
  parseBudget,
  type TestResult,
  type UsageRow,
} from '../../../lib/ai';
import { ApiError, api } from '../../../lib/client';
import { minutesUsed } from '../../../lib/transcription';
import type { Me } from '../../../lib/types';
import { TopBar } from '../../chrome';
import { ConfirmButton, ErrorLine } from '../../ui';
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
  hasKey: boolean;
}

const blank = (preset?: Preset): Form => ({
  id: null,
  name: preset && preset.id !== 'custom' ? preset.label : '',
  preset: preset?.id ?? 'openai',
  baseUrl: preset?.baseUrl ?? '',
  apiKey: '',
  defaultModel: '',
  budget: formatTokens(2_000_000),
  audioMinutes: '300',
  hasKey: false,
});

const keyLabel = (c: Connection) =>
  c.keyState === 'unreadable'
    ? 'Chave ilegível, informe de novo'
    : c.keyState === 'ok'
      ? `Chave ••••${c.keyHint ?? ''}`
      : 'Sem chave';

/** "Bots › Conexões de IA" (13-ai-agents S1, S4): masters only. */
export function Connections({ me }: { me: Me }) {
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
      budget: formatTokens(c.monthlyTokensPerCompany),
      audioMinutes: String(c.monthlyAudioMinutesPerCompany),
      hasKey: c.keyState !== 'none',
    });
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setError(null);
    setNotice(null);
    const budget = parseBudget(form.budget);
    if (budget === undefined) {
      setError(aiErrorText('invalid_budget', {}, 'connection'));
      return;
    }
    // empty keeps the stored value (27-audio-transcription criterion 25)
    const audio = form.audioMinutes.trim() === '' ? undefined : parseBudget(form.audioMinutes);
    if (form.audioMinutes.trim() !== '' && (audio === undefined || audio > 100_000)) {
      setError(aiErrorText('invalid_audio_minutes', {}, 'connection'));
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
            ...audioPart,
          },
        });
        setNotice(
          saved.keyDropped
            ? 'A chave foi removida porque o endereço mudou. Informe a chave de novo.'
            : 'Salvo.',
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
            ...audioPart,
          },
        });
        setNotice('Conexão adicionada.');
      }
      setForm(null);
      await load();
    } catch (err) {
      setError(
        aiErrorText(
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
      setNotice('Chave removida.');
      await load();
    } catch (err) {
      setError(aiErrorText(err instanceof ApiError ? err.code : undefined, {}, 'connection'));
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
          err instanceof ApiError ? err.code : undefined,
          err instanceof ApiError ? err.body : {},
          'connection',
        ),
      );
    }
  }

  async function test(c: Connection) {
    setTests((t) => ({ ...t, [c.id]: { busy: true, text: 'Testando…', ok: true } }));
    try {
      const r = await api<TestResult>(`/ai-connections/${c.id}/test`, { method: 'POST' });
      const text = r.ok
        ? r.via === 'chat'
          ? 'Conectado (o provedor não lista modelos).'
          : `Conectado. ${r.count} modelos disponíveis.${r.models.length ? ` ${r.models.join(', ')}` : ''}`
        : aiFailureText(r);
      setTests((t) => ({ ...t, [c.id]: { busy: false, text, ok: r.ok } }));
    } catch (err) {
      setTests((t) => ({
        ...t,
        [c.id]: {
          busy: false,
          text: aiErrorText(err instanceof ApiError ? err.code : undefined, {}, 'connection'),
          ok: false,
        },
      }));
    }
  }

  return (
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className="page bots ai-page">
        <h1>Bots</h1>
        <BotTabs me={me} current="connections">
          <p className="muted">
            Provedores de IA da agência, com a chave da agência. Os agentes de IA de todas as
            empresas escolhem uma destas conexões.
          </p>
          {!form && (
            <button
              type="button"
              className="primary"
              onClick={() => {
                setNotice(null);
                setForm(blank(presetOf('openai')));
              }}
            >
              <Icon name="plus" />
              Nova conexão
            </button>
          )}
          <ErrorLine error={error} />
          {notice && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}

          {form && (
            <form className="bot-box ai-form" onSubmit={save} aria-label="Conexão de IA">
              <h2>{form.id ? 'Editar conexão' : 'Nova conexão'}</h2>
              <div className="bot-grid">
                <label>
                  Provedor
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
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Nome
                  <input
                    value={form.name}
                    maxLength={60}
                    required
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                  />
                </label>
                <label className="wide">
                  Endereço base (compatível com OpenAI)
                  <input
                    value={form.baseUrl}
                    maxLength={300}
                    required
                    placeholder={presetOf(form.preset)?.baseUrlHint ?? 'https://'}
                    onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
                  />
                  {form.preset === 'cloudflare' && (
                    <span className="muted">
                      O ID da conta aparece na página inicial da sua conta Cloudflare. A chave é um
                      token de API com permissão de Workers AI.
                    </span>
                  )}
                </label>
                <label className="wide">
                  Chave da API
                  <input
                    type="password"
                    autoComplete="off"
                    value={form.apiKey}
                    maxLength={500}
                    placeholder={form.hasKey ? 'Deixe vazio para manter a chave atual' : ''}
                    onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
                  />
                </label>
                <label>
                  Modelo padrão (opcional)
                  <input
                    value={form.defaultModel}
                    maxLength={200}
                    onChange={(e) => setForm({ ...form, defaultModel: e.target.value })}
                  />
                </label>
                <label>
                  Limite mensal de tokens por empresa
                  <input
                    inputMode="numeric"
                    value={form.budget}
                    onChange={(e) => setForm({ ...form, budget: e.target.value })}
                  />
                </label>
                <label>
                  Minutos de áudio por empresa/mês
                  <input
                    inputMode="numeric"
                    value={form.audioMinutes}
                    onChange={(e) => setForm({ ...form, audioMinutes: e.target.value })}
                  />
                </label>
              </div>
              <p className="muted">{LGPD_NOTICE}</p>
              <div className="row-actions">
                <button type="submit" className="primary" disabled={busy}>
                  Salvar
                </button>
                <button type="button" onClick={() => setForm(null)}>
                  Cancelar
                </button>
                {form.id && form.hasKey && (
                  <button type="button" onClick={() => void removeKey(form.id as string)}>
                    Remover chave
                  </button>
                )}
              </div>
            </form>
          )}

          {failed ? (
            <p className="empty">Não foi possível carregar as conexões.</p>
          ) : list === null ? (
            <p className="empty">Carregando…</p>
          ) : list.length === 0 ? (
            <p className="empty">
              <Icon name="bot" size={28} />
              <strong>Nenhuma conexão de IA ainda.</strong>
            </p>
          ) : (
            <ul className="ai-list">
              {list.map((c) => (
                <li key={c.id} className="bot-box">
                  <div className="ai-row">
                    <div>
                      <strong>{c.name}</strong>
                      <p className="muted">
                        {presetOf(c.preset)?.label ?? c.preset} · {keyLabel(c)}
                        {c.defaultModel ? ` · modelo padrão ${c.defaultModel}` : ''} ·{' '}
                        {c.agents === 1 ? '1 agente' : `${c.agents} agentes`}
                      </p>
                      <p className="muted ai-url">{c.baseUrl}</p>
                    </div>
                    <div className="row-actions">
                      <button
                        type="button"
                        disabled={tests[c.id]?.busy}
                        onClick={() => void test(c)}
                      >
                        Testar
                      </button>
                      <button type="button" onClick={() => edit(c)}>
                        Editar
                      </button>
                      <ConfirmButton
                        label="Excluir"
                        question={`Excluir a conexão ${c.name}?`}
                        confirmLabel="Excluir"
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
            <section className="bot-box" aria-label="Uso">
              <h2>Uso em {monthLabel(usage.month)}</h2>
              {usage.rows.length === 0 ? (
                <p className="muted">Nenhum uso neste mês.</p>
              ) : (
                <div className="scroll-x">
                  <table>
                    <thead>
                      <tr>
                        <th>Empresa</th>
                        <th>Conexão</th>
                        <th>Chamadas</th>
                        <th>Tokens de entrada</th>
                        <th>Tokens de saída</th>
                        <th>Do limite</th>
                        <th>Áudio transcrito</th>
                      </tr>
                    </thead>
                    <tbody>
                      {usage.rows.map((r) => (
                        <tr key={`${r.companyId}:${r.connectionId ?? '-'}`}>
                          <td data-label="Empresa">{r.companyName}</td>
                          <td data-label="Conexão">{r.connectionName ?? 'Conexão excluída'}</td>
                          <td data-label="Chamadas">{formatTokens(r.calls)}</td>
                          <td data-label="Entrada">{formatTokens(r.promptTokens)}</td>
                          <td data-label="Saída">{formatTokens(r.completionTokens)}</td>
                          <td data-label="Do limite">
                            {r.budget === null
                              ? '-'
                              : `${formatTokens(r.promptTokens + r.completionTokens)} de ${formatTokens(r.budget)}`}
                          </td>
                          <td data-label="Áudio transcrito">
                            {r.audioSeconds > 0 || r.audioLimitMinutes !== null
                              ? `${minutesUsed(r.audioSeconds)} de ${r.audioLimitMinutes ?? '-'} min`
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

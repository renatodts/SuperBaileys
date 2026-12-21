'use client';

import { Switch } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import {
  minutesUsed,
  servesTranscription,
  suggestedModel,
  transcriptionErrorText,
} from '../../../lib/transcription';
import type { Me } from '../../../lib/types';
import { TopBar } from '../../chrome';
import { useCompanyChoice } from '../../company-choice';
import { ErrorLine } from '../../ui';
import { Icon } from '../../visual';
import { BotTabs } from '../tabs';

interface Choice {
  id: string;
  name: string;
  preset: string;
}

interface Setting {
  companyId: string;
  enabled: boolean;
  connectionId: string | null;
  model: string;
  usedSeconds: number;
  limitMinutes: number | null;
}

interface Draft {
  enabled: boolean;
  connectionId: string;
  model: string;
}

/** "Bots › Transcrição" (27-audio-transcription criteria 1, 2, 25). */
export function TranscriptionSettings({ me }: { me: Me }) {
  const companies = me.companies
    .filter((c) => c.role === 'admin' || me.isMaster)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const [companyId, setCompanyId] = useCompanyChoice(me.user.id, companies);
  const [connections, setConnections] = useState<Choice[] | null>(null);
  const [setting, setSetting] = useState<Setting | null>(null);
  const [draft, setDraft] = useState<Draft>({ enabled: false, connectionId: '', model: '' });
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!companyId) return;
    try {
      const [list, s] = await Promise.all([
        api<Choice[]>('/ai-connections'),
        api<Setting>(`/companies/${companyId}/transcription`),
      ]);
      setConnections(list);
      setSetting(s);
      // no saved choice shows "Nenhuma" (46-aiconn-delete criterion 7)
      const connectionId = s.connectionId ?? '';
      const preset = list.find((c) => c.id === connectionId)?.preset ?? '';
      setDraft({
        enabled: s.enabled,
        connectionId,
        model: s.model && s.model !== '-' ? s.model : suggestedModel(preset),
      });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [companyId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await api<Setting>(`/companies/${companyId}/transcription`, {
        method: 'PUT',
        body: {
          enabled: draft.enabled,
          connectionId: draft.connectionId || null,
          model: draft.model,
        },
      });
      setSetting(saved);
      // only after the api said OK (ui-guidelines)
      setNotice('Salvo.');
    } catch (err) {
      setError(transcriptionErrorText(err instanceof ApiError ? err.code : undefined));
    } finally {
      setBusy(false);
    }
  }

  const chosen = connections?.find((c) => c.id === draft.connectionId);
  const none = connections !== null && connections.length === 0;

  return (
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className="page bots ai-page transcription-page">
        <h1>Bots</h1>
        <BotTabs me={me} current="transcription">
          <p className="muted">
            Áudios recebidos e enviados viram texto embaixo do player, e os agentes de IA leem o que
            o cliente falou.
          </p>
          {companies.length > 1 && (
            <label className="company-pick">
              Empresa
              <select
                value={companyId}
                onChange={(e) => {
                  setNotice(null);
                  setCompanyId(e.target.value);
                }}
              >
                {companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {failed && <ErrorLine error="Não foi possível carregar a transcrição." />}
          {!failed && (!connections || !setting) && <p className="muted">Carregando…</p>}
          {connections && setting && none && (
            // 48-screen-layout criterion 13: no form without a connection, only the empty state
            <section className="bot-box" aria-label="Transcrição de áudio">
              <h2>Transcrição de áudio</h2>
              <p className="empty">
                <Icon name="bot" size={28} />
                <strong>Nenhuma conexão de IA ainda.</strong>
                {me.isMaster ? (
                  <a href="/bots/connections">Adicionar conexão</a>
                ) : (
                  <span className="muted">Peça a um master para criar uma conexão de IA.</span>
                )}
              </p>
            </section>
          )}
          {connections && setting && !none && (
            <section className="bot-box" aria-label="Transcrição de áudio">
              <h2>Transcrição de áudio</h2>
              <div className="bot-grid">
                <Switch
                  className="wide"
                  label="Transcrever áudios"
                  checked={draft.enabled}
                  onChange={(on) => {
                    if (!on || draft.connectionId) {
                      setDraft({ ...draft, enabled: on });
                      return;
                    }
                    // ticked with "Nenhuma": the first connection that transcribes, else the
                    // first one, whose "não oferece transcrição" note then shows (criterion 8)
                    const pick =
                      connections.find((c) => servesTranscription(c.preset)) ?? connections[0];
                    if (!pick) return;
                    setDraft({
                      enabled: true,
                      connectionId: pick.id,
                      model: draft.model || suggestedModel(pick.preset),
                    });
                  }}
                />
                <label>
                  Conexão
                  <select
                    value={draft.connectionId}
                    disabled={none}
                    onChange={(e) => {
                      if (!e.target.value) {
                        setDraft({ ...draft, enabled: false, connectionId: '' });
                        return;
                      }
                      const preset = connections.find((c) => c.id === e.target.value)?.preset ?? '';
                      setDraft({
                        ...draft,
                        connectionId: e.target.value,
                        model: draft.model || suggestedModel(preset),
                      });
                    }}
                  >
                    <option value="">Nenhuma</option>
                    {connections.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                        {servesTranscription(c.preset) ? '' : ' (não transcreve áudio)'}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Modelo
                  <input
                    value={draft.model}
                    maxLength={200}
                    disabled={none}
                    placeholder="ex.: whisper-large-v3-turbo"
                    onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                  />
                </label>
              </div>
              {chosen && !servesTranscription(chosen.preset) && (
                <p className="muted">
                  Este provedor não oferece transcrição de áudio. Use OpenAI, Groq, Mistral AI,
                  Cloudflare Workers AI, LiteLLM ou um servidor compatível.
                </p>
              )}
              <p className="muted">
                Os áudios da empresa são enviados ao provedor da conexão escolhida para virar texto.
              </p>
              {setting.limitMinutes !== null && (
                <p className="muted">
                  Usados este mês: {minutesUsed(setting.usedSeconds)} de {setting.limitMinutes} min
                </p>
              )}
              <ErrorLine error={error} />
              {notice && (
                <p className="notice" role="status">
                  {notice}
                </p>
              )}
              <div className="row-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={busy || none}
                  onClick={() => void save()}
                >
                  Salvar
                </button>
              </div>
            </section>
          )}
        </BotTabs>
      </main>
    </div>
  );
}

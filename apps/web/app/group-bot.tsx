'use client';

import { ChipsInput, chipLabels, chipsOf, Switch } from '@superbaileys/ui';
import { type FormEvent, useEffect, useState } from 'react';
import type { AgentList } from '../lib/bots';
import { ApiError, api } from '../lib/client';
import { errorText } from '../lib/format';
import { groupBotLine, parseKeywords } from '../lib/groups';
import type { GroupBotSettings, GroupPanel } from '../lib/types';
import { ErrorLine } from './ui';

const MODE_LABEL: Record<GroupBotSettings['participantMode'], string> = {
  all: 'Todos',
  only: 'Só estes participantes',
  except: 'Todos menos estes',
};

/**
 * "Bot no grupo" in the group panel (25-group-bots criterion 31): who manages the CRM picks a
 * flow, keywords and who may call it; everyone else sees which flow answers. "Salvo." only
 * after the api said OK.
 */
export function GroupBotSection({
  conversationId,
  group,
  onSaved,
}: {
  conversationId: string;
  group: GroupPanel;
  onSaved: () => void;
}) {
  const bot = group.bot;
  const [agents, setAgents] = useState<AgentList['items'] | null>(null);
  const [agentId, setAgentId] = useState(bot.agentId ?? '');
  const [keywords, setKeywords] = useState<string[]>(bot.keywords);
  const [mode, setMode] = useState(bot.participantMode);
  const [picked, setPicked] = useState<string[]>(bot.participants);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // the saved settings win when they change elsewhere (realtime refresh of the panel)
  const saved = JSON.stringify(bot);
  useEffect(() => {
    const b = JSON.parse(saved) as GroupBotSettings;
    setAgentId(b.agentId ?? '');
    setKeywords(b.keywords);
    setMode(b.participantMode);
    setPicked(b.participants);
  }, [saved]);

  useEffect(() => {
    if (!group.canManageBot) return;
    let live = true;
    api<AgentList>(`/bot-agents?companyId=${group.companyId}`)
      .then((l) => live && setAgents(l.items))
      .catch(() => live && setAgents([]));
    return () => {
      live = false;
    };
  }, [group.canManageBot, group.companyId]);

  if (!group.canManageBot) {
    return (
      <section aria-label="Bot no grupo" className="group-bot">
        <h3>Bot no grupo</h3>
        <p className="muted">{groupBotLine(bot)}</p>
      </section>
    );
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api(`/conversations/${conversationId}/group/bot`, {
        method: 'PUT',
        body: {
          agentId: agentId || null,
          keywords: parseKeywords(keywords.join(',')),
          participantMode: mode,
          participants: mode === 'all' ? [] : picked,
        },
      });
      setNotice('Salvo.');
      onSaved();
    } catch (err) {
      setError(errorText(err instanceof ApiError ? err.code : undefined));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (jid: string) =>
    setPicked((p) => (p.includes(jid) ? p.filter((j) => j !== jid) : [...p, jid]));

  return (
    <section aria-label="Bot no grupo" className="group-bot">
      <h3>Bot no grupo</h3>
      <form onSubmit={submit}>
        <label>
          Fluxo
          <select value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            <option value="">Nenhum</option>
            {(agents ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.active ? a.name : `${a.name} (desligado)`}
              </option>
            ))}
            {bot.agentId && agents && !agents.some((a) => a.id === bot.agentId) && (
              <option value={bot.agentId}>{bot.agentName}</option>
            )}
          </select>
        </label>
        <p className="muted">
          Responde quando mencionarem o número no grupo ou escreverem uma palavra-chave, citando a
          mensagem de quem chamou. Em grupos, o fluxo não lê nem salva dados do CRM.
        </p>
        <div className="chips-field">
          <span className="field-label">Palavras-chave (opcional)</span>
          <ChipsInput
            label="Palavras-chave (opcional)"
            items={chipsOf(keywords)}
            placeholder="preço, horário"
            onChange={(items) => setKeywords(chipLabels(items))}
          />
        </div>
        <fieldset>
          <legend>Quem pode chamar o bot</legend>
          {(Object.keys(MODE_LABEL) as GroupBotSettings['participantMode'][]).map((m) => (
            <label key={m} className="check">
              <input
                type="radio"
                name={`group-bot-mode-${conversationId}`}
                checked={mode === m}
                onChange={() => setMode(m)}
              />
              {MODE_LABEL[m]}
            </label>
          ))}
          {mode !== 'all' && (
            <ul className="participants">
              {group.participants.map((p) => (
                <li key={p.jid}>
                  <Switch
                    label={p.name}
                    checked={picked.includes(p.jid)}
                    onChange={() => toggle(p.jid)}
                  />
                </li>
              ))}
            </ul>
          )}
        </fieldset>
        <ErrorLine error={error} />
        {notice && (
          <p className="muted" role="status">
            {notice}
          </p>
        )}
        <button type="submit" className="primary" disabled={busy}>
          Salvar
        </button>
      </form>
    </section>
  );
}

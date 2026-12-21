'use client';

import { useCallback, useEffect, useState } from 'react';
import { type AgentList, botErrorText, entrySummary } from '../../lib/bots';
import { ApiError, api } from '../../lib/client';
import type { Me } from '../../lib/types';
import { TopBar, useRealtime } from '../chrome';
import { useCompanyChoice } from '../company-choice';
import { ErrorLine } from '../ui';
import { Icon } from '../visual';
import { BuilderButton, BuilderHost } from './builder';
import { BotTabs } from './tabs';

/** "Bots" (11-bot criteria 1, 2): the company's flow agents. */
export function BotList({ me }: { me: Me }) {
  const companies = me.companies
    .filter((c) => c.role === 'admin' || me.isMaster)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const [companyId, setCompanyId] = useCompanyChoice(me.user.id, companies);
  const [list, setList] = useState<AgentList | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [builder, setBuilder] = useState(false);

  const load = useCallback(async () => {
    if (!companyId) return;
    try {
      setList(await api<AgentList>(`/bot-agents?companyId=${companyId}`));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [companyId]);

  useEffect(() => {
    void load();
  }, [load]);

  useRealtime(
    (e) => {
      if (e.kind === 'number' && e.companyId === companyId) void load();
    },
    () => void load(),
  );

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const { id } = await api<{ id: string }>('/bot-agents', {
        method: 'POST',
        body: { companyId, name },
      });
      window.location.href = `/bots/${id}`;
    } catch (err) {
      setError(botErrorText(err instanceof ApiError ? err.code : undefined));
    }
  }

  return (
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className="page bots">
        <h1>Bots</h1>
        <BotTabs me={me} current="flows">
          <BuilderHost
            me={me}
            companyId={companyId}
            open={builder && !!list?.canManage}
            onOpenChange={setBuilder}
            onStored={() => void load()}
          >
            <p className="muted">
              Agentes de fluxo que respondem quando nenhum atendente está com a conversa.
            </p>
            {companies.length > 1 && (
              <label className="company-pick">
                Empresa
                <select value={companyId} onChange={(e) => setCompanyId(e.target.value)}>
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {list?.canManage && (
              <p>
                <BuilderButton open={builder} onOpen={() => setBuilder(true)} />
              </p>
            )}
            {list?.canManage && (
              <form className="inline" onSubmit={create} aria-label="Novo agente">
                <label>
                  Nome do agente
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Ex.: Atendimento inicial"
                    maxLength={60}
                    required
                  />
                </label>
                <button className="primary" type="submit">
                  <Icon name="plus" />
                  Novo agente
                </button>
              </form>
            )}
            <ErrorLine error={error} />
            {failed ? (
              <p className="empty">Não foi possível carregar os bots.</p>
            ) : list === null ? (
              <p className="empty">Carregando…</p>
            ) : list.items.length === 0 ? (
              <p className="empty">
                <Icon name="bot" size={28} />
                <strong>Nenhum agente ainda.</strong>
                Crie um agente, monte o fluxo e ligue-o a um número.
              </p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Agente</th>
                    <th>Situação</th>
                    <th>Quando entra</th>
                    <th>Números</th>
                  </tr>
                </thead>
                <tbody>
                  {list.items.map((a) => (
                    <tr key={a.id}>
                      <td data-label="Agente">
                        <a href={`/bots/${a.id}`}>{a.name}</a>
                      </td>
                      <td data-label="Situação">
                        <span className={a.active ? 'badge' : 'badge neutral'}>
                          {a.active ? 'Ativo' : 'Inativo'}
                        </span>
                      </td>
                      <td data-label="Quando entra">{entrySummary(a.entry)}</td>
                      <td data-label="Números">
                        {a.numbers.length === 0 ? '-' : a.numbers.map((n) => n.label).join(', ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </BuilderHost>
        </BotTabs>
      </main>
    </div>
  );
}

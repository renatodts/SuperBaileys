'use client';

import { useCallback, useEffect, useState } from 'react';
import { type AiAgentItem, aiErrorText, type ConnectionChoice } from '../../../lib/ai';
import { ApiError, api } from '../../../lib/client';
import type { Me } from '../../../lib/types';
import { TopBar } from '../../chrome';
import { useCompanyChoice } from '../../company-choice';
import { ErrorLine } from '../../ui';
import { Icon } from '../../visual';
import { BotTabs } from '../tabs';
import { CompanyAutofill } from './autofill';

/** "Bots › Agentes de IA" (13-ai-agents criteria 16, 17): the company's AI agents. */
export function AiAgentList({ me }: { me: Me }) {
  const companies = me.companies
    .filter((c) => c.role === 'admin' || me.isMaster)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const [companyId, setCompanyId] = useCompanyChoice(me.user.id, companies);
  const [list, setList] = useState<AiAgentItem[] | null>(null);
  const [connections, setConnections] = useState<ConnectionChoice[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');

  const load = useCallback(async () => {
    if (!companyId) return;
    try {
      const [agents, conns] = await Promise.all([
        api<AiAgentItem[]>(`/ai-agents?companyId=${companyId}`),
        api<ConnectionChoice[]>('/ai-connections'),
      ]);
      setList(agents);
      setConnections(conns);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [companyId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const { id } = await api<{ id: string }>('/ai-agents', {
        method: 'POST',
        body: { companyId, name },
      });
      window.location.href = `/bots/ai/${id}`;
    } catch (err) {
      setError(
        aiErrorText(
          err instanceof ApiError ? err.code : undefined,
          err instanceof ApiError ? err.body : {},
          'agent',
        ),
      );
    }
  }

  const noConnection = connections !== null && connections.length === 0;

  return (
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className="page bots ai-page">
        <h1>Bots</h1>
        <BotTabs me={me} current="ai">
          <p className="muted">
            Agentes que conversam com um modelo de IA, com instruções próprias. Use-os na etapa Chat
            com IA dos fluxos.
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
          {companyId && <CompanyAutofill companyId={companyId} />}
          {noConnection ? (
            <p className="notice">
              {me.isMaster ? (
                <>
                  Nenhuma conexão de IA ainda. <a href="/bots/connections">Adicionar conexão</a>
                </>
              ) : (
                'Peça ao master da agência para adicionar uma conexão de IA.'
              )}
            </p>
          ) : (
            <form className="inline" onSubmit={create} aria-label="Novo agente de IA">
              <label>
                Nome do agente
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ex.: Vendas"
                  maxLength={60}
                  required
                />
              </label>
              <button className="primary" type="submit" disabled={connections === null}>
                <Icon name="plus" />
                Novo agente
              </button>
            </form>
          )}
          <ErrorLine error={error} />
          {failed ? (
            <p className="empty">Não foi possível carregar os agentes de IA.</p>
          ) : list === null ? (
            <p className="empty">Carregando…</p>
          ) : list.length === 0 ? (
            <p className="empty">
              <Icon name="bot" size={28} />
              <strong>Nenhum agente de IA ainda.</strong>
            </p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Agente</th>
                  <th>Conexão</th>
                  <th>Modelo</th>
                </tr>
              </thead>
              <tbody>
                {list.map((a) => (
                  <tr key={a.id}>
                    <td data-label="Agente">
                      <a href={`/bots/ai/${a.id}`}>{a.name}</a>
                    </td>
                    <td data-label="Conexão">{a.connection.name}</td>
                    <td data-label="Modelo">{a.model || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </BotTabs>
      </main>
    </div>
  );
}

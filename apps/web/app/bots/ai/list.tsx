'use client';

import { useCallback, useEffect, useState } from 'react';
import { type AiAgentItem, aiErrorText, type ConnectionChoice } from '../../../lib/ai';
import { ApiError, api } from '../../../lib/client';
import type { Me } from '../../../lib/types';
import { TopBar } from '../../chrome';
import { useCompanyChoice } from '../../company-choice';
import { rich, useT } from '../../i18n';
import { ErrorLine } from '../../ui';
import { Icon } from '../../visual';
import { BotTabs } from '../tabs';
import { CompanyAutofill } from './autofill';

/** "Bots › Agentes de IA" (13-ai-agents criteria 16, 17): the company's AI agents. */
export function AiAgentList({ me }: { me: Me }) {
  const tr = useT();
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
          tr,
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
        <h1>{tr('common.bots')}</h1>
        <BotTabs me={me} current="ai">
          <p className="muted">{tr('ai.agentsThatTalkUsingAnAi')}</p>
          {companies.length > 1 && (
            <label className="company-pick">
              {tr('common.company')}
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
                  {rich(
                    tr,
                    'ai.noAiConnectionsYetAddConnection',
                    {},
                    { a: (c) => <a href="/bots/connections">{c}</a> },
                  )}
                </>
              ) : (
                tr('ai.askTheAgencyMasterToAdd')
              )}
            </p>
          ) : (
            <form className="inline" onSubmit={create} aria-label={tr('ai.newAiAgent')}>
              <label>
                {tr('ai.agentName')}
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={tr('common.eGSales')}
                  maxLength={60}
                  required
                />
              </label>
              <button className="primary" type="submit" disabled={connections === null}>
                <Icon name="plus" />

                {tr('ai.newAgent')}
              </button>
            </form>
          )}
          <ErrorLine error={error} />
          {failed ? (
            <p className="empty">{tr('ai.couldntLoadTheAiAgents')}</p>
          ) : list === null ? (
            <p className="empty">{tr('common.loading')}</p>
          ) : list.length === 0 ? (
            <p className="empty">
              <Icon name="bot" size={28} />
              <strong>{tr('ai.noAiAgentsYet')}</strong>
            </p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>{tr('ai.agent')}</th>
                  <th>{tr('common.connection')}</th>
                  <th>{tr('common.model')}</th>
                </tr>
              </thead>
              <tbody>
                {list.map((a) => (
                  <tr key={a.id}>
                    <td data-label={tr('ai.agent')}>
                      <a href={`/bots/ai/${a.id}`}>{a.name}</a>
                    </td>
                    <td data-label={tr('common.connection')}>{a.connection.name}</td>
                    <td data-label={tr('common.model')}>{a.model || '-'}</td>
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

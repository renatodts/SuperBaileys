'use client';

import { useCallback, useEffect, useState } from 'react';
import { type AgentList, botErrorText, entrySummary } from '../../lib/bots';
import { ApiError, api } from '../../lib/client';
import type { Me } from '../../lib/types';
import { TopBar, useRealtime } from '../chrome';
import { useCompanyChoice } from '../company-choice';
import { useT } from '../i18n';
import { ErrorLine } from '../ui';
import { Icon } from '../visual';
import { BuilderButton, BuilderHost } from './builder';
import { BotTabs } from './tabs';

/** "Bots" (11-bot criteria 1, 2): the company's flow agents. */
export function BotList({ me }: { me: Me }) {
  const tr = useT();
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
      setError(botErrorText(tr, err instanceof ApiError ? err.code : undefined));
    }
  }

  return (
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className="page bots">
        <h1>{tr('common.bots')}</h1>
        <BotTabs me={me} current="flows">
          <BuilderHost
            me={me}
            companyId={companyId}
            open={builder && !!list?.canManage}
            onOpenChange={setBuilder}
            onStored={load}
          >
            <p className="muted">{tr('bots.flowAgentsThatAnswerWhenNo')}</p>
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
            {list?.canManage && (
              <p>
                <BuilderButton open={builder} onOpen={() => setBuilder(true)} />
              </p>
            )}
            {list?.canManage && (
              <form className="inline" onSubmit={create} aria-label={tr('bots.newAgent')}>
                <label>
                  {tr('bots.agentName')}
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={tr('bots.eGFirstContact')}
                    maxLength={60}
                    required
                  />
                </label>
                <button className="primary" type="submit">
                  <Icon name="plus" />

                  {tr('bots.newAgent')}
                </button>
              </form>
            )}
            <ErrorLine error={error} />
            {failed ? (
              <p className="empty">{tr('bots.couldntLoadTheBots')}</p>
            ) : list === null ? (
              <p className="empty">{tr('common.loading')}</p>
            ) : list.items.length === 0 ? (
              <p className="empty">
                <Icon name="bot" size={28} />
                <strong>{tr('bots.noAgentsYet')}</strong>

                {tr('bots.createAnAgentBuildTheFlow')}
              </p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>{tr('bots.agent')}</th>
                    <th>{tr('bots.state')}</th>
                    <th>{tr('bots.whenItStepsIn')}</th>
                    <th>{tr('common.numbers')}</th>
                    <th>{tr('team.queues')}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.items.map((a) => (
                    <tr key={a.id}>
                      <td data-label={tr('bots.agent')}>
                        <a href={`/bots/${a.id}`}>{a.name}</a>
                      </td>
                      <td data-label={tr('bots.state')}>
                        <span className={a.active ? 'badge' : 'badge neutral'}>
                          {a.active ? tr('common.active') : tr('common.inactive')}
                        </span>
                      </td>
                      <td data-label={tr('bots.whenItStepsIn')}>{entrySummary(tr, a.entry)}</td>
                      <td data-label={tr('common.numbers')}>
                        {a.numbers.length === 0 ? '-' : a.numbers.map((n) => n.label).join(', ')}
                      </td>
                      <td data-label={tr('team.queues')}>
                        {a.queues.length === 0 ? '-' : a.queues.map((q) => q.name).join(', ')}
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

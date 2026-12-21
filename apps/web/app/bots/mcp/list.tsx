'use client';

import { Switch } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { type McpLists, mcpErrorText, setHiddenItem } from '../../../lib/mcp';
import type { Me } from '../../../lib/types';
import { TopBar } from '../../chrome';
import { useCompanyChoice } from '../../company-choice';
import { McpServerPanel, McpStatus, McpToolList } from '../../mcp-servers';
import { ErrorLine } from '../../ui';
import { BotTabs } from '../tabs';

/** "Bots › MCPs" (35-mcp-servers criteria 1, 25, 26): the company's servers and the global ones. */
export function McpPage({ me }: { me: Me }) {
  const companies = me.companies
    .filter((c) => c.role === 'admin' || me.isMaster)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const [companyId, setCompanyId] = useCompanyChoice(me.user.id, companies);
  const [lists, setLists] = useState<McpLists | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!companyId) return;
    try {
      setLists(await api<McpLists>(`/mcp-servers?companyId=${companyId}`));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [companyId]);

  useEffect(() => {
    void load();
  }, [load]);

  // criterion 25: a master hides a global server for every company of the agency
  // 48-screen-layout criterion 3: one save at a time; the switch shows the server's value
  const [hiding, setHiding] = useState<string | null>(null);
  async function setHiddenServer(id: string, hide: boolean) {
    if (hiding) return;
    setError(null);
    setHiding(id);
    try {
      await setHiddenItem(api, 'mcp', id, hide);
      await load();
    } catch (err) {
      setError(mcpErrorText(err instanceof ApiError ? err.code : undefined));
    } finally {
      setHiding(null);
    }
  }

  return (
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className="page bots ai-page mcp-page">
        <h1>Bots</h1>
        <BotTabs me={me} current="mcp">
          <p className="muted">
            Servidores MCP dão ao agente de IA ferramentas de outros sistemas da empresa, como
            estoque, agenda ou pedidos. Cadastre o servidor, descubra as ferramentas e ligue as que
            cada agente pode usar na página do agente.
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
          {failed ? (
            <p className="empty">Não foi possível carregar os servidores MCP.</p>
          ) : lists === null ? (
            <p className="empty">Carregando…</p>
          ) : (
            <>
              <McpServerPanel
                key={companyId}
                items={lists.items}
                base="/mcp-servers"
                companyId={companyId}
                global={false}
                onChanged={load}
              />
              <h2>Servidores MCP globais</h2>
              <p className="muted">Oferecidos pela instalação a todas as agências.</p>
              <ErrorLine error={error} />
              {lists.globals.length === 0 ? (
                <p className="muted">Nenhum servidor MCP global na instalação.</p>
              ) : (
                <ul className="mcp-list" aria-label="Servidores MCP globais">
                  {lists.globals.map((s) => (
                    <li key={s.id} className="mcp-item">
                      <div className="mcp-head">
                        <div>
                          <strong>{s.name}</strong>
                          <McpStatus server={s} />
                          {s.hidden && <span className="muted">Escondido pela agência</span>}
                        </div>
                        <div className="row-actions">
                          <button
                            type="button"
                            aria-expanded={open === s.id}
                            onClick={() => setOpen(open === s.id ? null : s.id)}
                          >
                            {open === s.id
                              ? 'Ocultar ferramentas'
                              : `Ferramentas (${s.tools.length})`}
                          </button>
                          {lists.canHide && (
                            <Switch
                              label="Mostrar para a agência"
                              checked={!s.hidden}
                              busy={hiding === s.id}
                              onChange={(on) => void setHiddenServer(s.id, !on)}
                            />
                          )}
                        </div>
                      </div>
                      {open === s.id && <McpToolList server={s} />}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </BotTabs>
      </main>
    </div>
  );
}

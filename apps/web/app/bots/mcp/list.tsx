'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { type HiddenLists, type McpLists, mcpErrorText } from '../../../lib/mcp';
import type { Me } from '../../../lib/types';
import { TopBar } from '../../chrome';
import { McpServerPanel, McpStatus, McpToolList } from '../../mcp-servers';
import { ErrorLine } from '../../ui';
import { BotTabs } from '../tabs';

/** "Bots › MCPs" (35-mcp-servers criteria 1, 25, 26): the company's servers and the global ones. */
export function McpPage({ me }: { me: Me }) {
  const companies = me.companies
    .filter((c) => c.role === 'admin' || me.isMaster)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const [companyId, setCompanyId] = useState(companies[0]?.id ?? '');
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
  async function setHiddenServer(id: string, hide: boolean) {
    setError(null);
    try {
      const h = await api<HiddenLists>('/agency-ai-hidden');
      const mcp = hide ? [...new Set([...h.mcp, id])] : h.mcp.filter((x) => x !== id);
      await api('/agency-ai-hidden', { method: 'PUT', body: { ...h, mcp } });
      await load();
    } catch (err) {
      setError(mcpErrorText(err instanceof ApiError ? err.code : undefined));
    }
  }

  return (
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className="page bots ai-page mcp-page">
        <h1>Bots</h1>
        <BotTabs me={me} current="mcp" />
        <p className="muted">
          Servidores MCP dão ao agente de IA ferramentas de outros sistemas da empresa, como
          estoque, agenda ou pedidos. Cadastre o servidor, descubra as ferramentas e marque as que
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
                          <label className="check">
                            <input
                              type="checkbox"
                              checked={!s.hidden}
                              onChange={(e) => void setHiddenServer(s.id, !e.target.checked)}
                            />
                            Mostrar para a agência
                          </label>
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
      </main>
    </div>
  );
}

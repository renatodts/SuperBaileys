'use client';

import { Switch } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { type McpLists, mcpErrorText, setHiddenItem } from '../../../lib/mcp';
import type { Me } from '../../../lib/types';
import { useT } from '../../i18n';
import { McpServerPanel, McpStatus, McpToolList } from '../../mcp-servers';
import { ItemsSkeleton } from '../../skeletons';
import { ErrorLine } from '../../ui';
import { Icon } from '../../visual';
import { BotArea, useBotCompany } from '../area';

/** "Bots › MCPs" (35-mcp-servers criteria 1, 25, 26): the company's servers and the global ones. */
export function McpPage({ me }: { me: Me }) {
  const tr = useT();
  const company = useBotCompany(me);
  const companyId = company.id;
  const [lists, setLists] = useState<McpLists | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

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
      setError(mcpErrorText(tr, err instanceof ApiError ? err.code : undefined));
    } finally {
      setHiding(null);
    }
  }

  return (
    <BotArea
      me={me}
      page="mcp"
      company={company}
      className="mcp-page"
      action={
        <button
          type="button"
          className="primary"
          disabled={failed || lists === null}
          onClick={() => setAdding(true)}
        >
          <Icon name="plus" /> {tr('mcp.newServer')}
        </button>
      }
    >
      {failed ? (
        <p className="empty">{tr('mcp.couldntLoadTheMcpServers')}</p>
      ) : lists === null ? (
        <ItemsSkeleton />
      ) : (
        <>
          <McpServerPanel
            key={companyId}
            items={lists.items}
            base="/mcp-servers"
            companyId={companyId}
            global={false}
            onChanged={load}
            adding={adding}
            onAdding={setAdding}
          />
          {lists.globals.length > 0 && (
            <>
              <h2>{tr('mcp.globalMcpServers')}</h2>
              <ErrorLine error={error} />
              <ul className="mcp-list" aria-label={tr('mcp.globalMcpServers')}>
                {lists.globals.map((s) => (
                  <li key={s.id} className="mcp-item">
                    <div className="mcp-head">
                      <div>
                        <strong>{s.name}</strong>
                        <McpStatus server={s} />
                        {s.hidden && <span className="muted">{tr('mcp.hiddenByTheAgency')}</span>}
                      </div>
                      <div className="row-actions">
                        <button
                          type="button"
                          aria-expanded={open === s.id}
                          onClick={() => setOpen(open === s.id ? null : s.id)}
                        >
                          {open === s.id
                            ? tr('mcp.hideTools')
                            : tr('mcp.toolsTools', { tools: s.tools.length })}
                        </button>
                        {lists.canHide && (
                          <Switch
                            label={tr('mcp.showToTheAgency')}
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
            </>
          )}
        </>
      )}
    </BotArea>
  );
}

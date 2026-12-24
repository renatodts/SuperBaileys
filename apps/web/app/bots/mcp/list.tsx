'use client';

import { Switch, useToast } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { type McpLists, mcpErrorText, setHiddenItem } from '../../../lib/mcp';
import type { Me } from '../../../lib/types';
import { useT } from '../../i18n';
import { McpServerPanel, McpStatus, McpToolList } from '../../mcp-servers';
import { ItemsSkeleton } from '../../skeletons';
import { Icon } from '../../visual';
import { BotArea, useBotWorkspace } from '../area';

/** "Bots › MCPs" (35-mcp-servers criteria 1, 25, 26): the workspace's servers and the global ones. */
export function McpPage({ me }: { me: Me }) {
  const tr = useT();
  const workspace = useBotWorkspace(me);
  const workspaceId = workspace.id;
  const [lists, setLists] = useState<McpLists | null>(null);
  const [failed, setFailed] = useState(false);
  const setError = useToast('error');
  const say = useToast('success');
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    try {
      setLists(await api<McpLists>(`/mcp-servers?workspaceId=${workspaceId}`));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  // criterion 25: an admin hides a global server in the workspace
  // 48-screen-layout criterion 3: one save at a time; the switch shows the server's value
  const [hiding, setHiding] = useState<string | null>(null);
  async function setHiddenServer(id: string, hide: boolean) {
    if (hiding) return;
    setError(null);
    say(null);
    setHiding(id);
    try {
      await setHiddenItem(api, workspaceId, 'mcp', id, hide);
      say(tr('common.saved'));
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
      workspace={workspace}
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
            key={workspaceId}
            items={lists.items}
            base="/mcp-servers"
            workspaceId={workspaceId}
            global={false}
            onChanged={load}
            adding={adding}
            onAdding={setAdding}
          />
          {lists.globals.length > 0 && (
            <section className="bot-box offered" aria-label={tr('mcp.globalMcpServers')}>
              <h2>{tr('mcp.globalMcpServers')}</h2>
              <p className="muted">{tr('mcp.fromThePlatform')}</p>
              <div className="tool-list">
                {lists.globals.map((s) => (
                  <div key={s.id}>
                    <Switch
                      className="tool-row"
                      label={<b>{s.name}</b>}
                      description={
                        // off, whether it connects says nothing about the switch
                        s.hidden ? (
                          tr('mcp.toolsToolS', { tools: s.tools.length })
                        ) : (
                          <McpStatus server={s} />
                        )
                      }
                      checked={!s.hidden}
                      busy={hiding === s.id}
                      onChange={(on) => void setHiddenServer(s.id, !on)}
                    />
                    {s.tools.length > 0 && (
                      <button
                        type="button"
                        className="link"
                        aria-expanded={open === s.id}
                        onClick={() => setOpen(open === s.id ? null : s.id)}
                      >
                        {open === s.id
                          ? tr('mcp.hideTools')
                          : tr('mcp.toolsTools', { tools: s.tools.length })}
                      </button>
                    )}
                    {open === s.id && <McpToolList server={s} />}
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </BotArea>
  );
}

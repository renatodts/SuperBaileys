'use client';

import { Card, Skeleton, Switch } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import { api } from '../../../../lib/client';
import {
  MCP_TOOLS_PER_AGENT,
  type McpLists,
  type McpPick,
  type McpPickView,
  type McpRunMode,
  mcpStatusText,
  pickKey,
  setRunMode,
  togglePick,
  toolLabel,
} from '../../../../lib/mcp';
import { toolReason } from '../../../../lib/server-text';
import { rich, useT } from '../../../i18n';
import { ToolBones } from '../../../skeletons';
import { GlobalList, type GlobalListItem } from './global-list';

// "MCP tools" of the agent page (35-mcp-servers criteria 12, 19, 27): each workspace server
// and each global server the workspace did not hide, its tools as checkboxes. Rules stay in the api.

export function AgentMcpTools({
  workspaceId,
  value,
  saved,
  onChange,
}: {
  workspaceId: string;
  value: McpPick[];
  /** The stored picks with why each is unavailable, if it is. */
  saved: McpPickView[];
  onChange: (v: McpPick[]) => void;
}) {
  const tr = useT();
  const [lists, setLists] = useState<McpLists | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api<McpLists>(`/mcp-servers?workspaceId=${workspaceId}`)
      .then(setLists)
      .catch(() => setFailed(true));
  }, [workspaceId]);

  const ticked = new Set(value.map(pickKey));
  const modeOf = new Map(value.map((p) => [pickKey(p), p.runMode ?? 'after_send']));
  const servers = lists
    ? [
        ...lists.items.map((s) => ({ ...s, global: false })),
        // one the workspace hid is not listed; a tick on it shows below, to be taken out
        ...lists.globals.filter((s) => !s.hidden).map((s) => ({ ...s, global: true })),
      ]
    : [];
  const globals = servers.filter((s) => s.global);
  // "Right away" and "After sending" are explained once there is one to choose
  const writes = servers.some((s) =>
    s.tools.some(
      (t) => !t.readOnly && ticked.has(pickKey({ serverId: s.id, global: s.global, tool: t.name })),
    ),
  );
  const listed = new Set(
    servers.flatMap((s) =>
      s.tools.map((t) => pickKey({ serverId: s.id, global: s.global, tool: t.name })),
    ),
  );
  // ticks whose server or tool is no longer listed: shown so they can be unticked
  const orphans = saved.filter((p) => !listed.has(pickKey(p)) && ticked.has(pickKey(p)));

  const serverTools = (s: (typeof servers)[number]) => {
    const status = mcpStatusText(tr, s.status);
    return (
      <fieldset key={`${s.global}:${s.id}`} className="tool-group">
        <legend>{s.name}</legend>
        {status && s.status !== 'ok' && <p className="tool-reason">{status}</p>}
        {s.tools.length === 0 && <p className="muted">{tr('mcp.noToolsDiscovered')}</p>}
        <div className="tool-list">
          {s.tools.map((t) => {
            const p = { serverId: s.id, global: s.global, tool: t.name };
            const on = ticked.has(pickKey(p));
            const usable = t.usable;
            const mode = modeOf.get(pickKey(p)) ?? 'after_send';
            return (
              <div key={t.name} className="tool-pick">
                <Switch
                  className={`tool-row${usable ? '' : ' unavailable'}`}
                  label={
                    <>
                      <b>{toolLabel(t)}</b>
                      {t.readOnly && <span className="chip">{tr('mcp.readOnly')}</span>}
                    </>
                  }
                  description={
                    t.description || !t.usable ? (
                      <>
                        {t.description}
                        {!t.usable && <span className="tool-reason">{toolReason(tr, t)}</span>}
                      </>
                    ) : undefined
                  }
                  checked={on}
                  disabled={!on && (!usable || ticked.size >= MCP_TOOLS_PER_AGENT)}
                  onChange={(next) => onChange(togglePick(value, p, next))}
                />
                {on && !t.readOnly && (
                  <label className="run-mode">
                    {tr('mcp.run')}
                    <select
                      value={mode}
                      onChange={(e) => onChange(setRunMode(value, p, e.target.value as McpRunMode))}
                    >
                      <option value="now">{tr('mcp.rightAway')}</option>
                      <option value="after_send">{tr('mcp.afterSending')}</option>
                    </select>
                  </label>
                )}
              </div>
            );
          })}
        </div>
      </fieldset>
    );
  };
  const stateOf = (s: (typeof servers)[number]): GlobalListItem => {
    const n = s.tools.filter(
      (t) => t.usable && ticked.has(pickKey({ serverId: s.id, global: true, tool: t.name })),
    ).length;
    const status = s.status !== 'ok' && mcpStatusText(tr, s.status);
    const row = { id: s.id, name: s.name };
    if (status) return { ...row, state: status, tone: 'warn' };
    if (n > 0) return { ...row, state: tr('mcp.nToolsInUse', { n }), tone: 'on' };
    if (!s.tools.some((t) => t.usable))
      return { ...row, state: tr('mcp.noToolsDiscovered'), tone: 'warn' };
    return { ...row, state: tr('ai.available'), tone: 'off' };
  };

  return (
    <Card
      title={tr('mcp.mcpTools')}
      className="agent-card agent-mcp"
      description={tr('mcp.toolsOfTheMcpServersRegistered', {
        mcptoolsperagent: MCP_TOOLS_PER_AGENT,
      })}
    >
      {failed && <p className="muted">{tr('mcp.couldntLoadTheMcpServers')}</p>}
      {!lists && !failed && (
        <Skeleton>
          <ToolBones n={2} />
        </Skeleton>
      )}
      {lists && servers.length === 0 && (
        <p className="muted">
          {rich(tr, 'mcp.noMcpServersRegisterOneIn', {}, { a: (c) => <a href="/bots/mcp">{c}</a> })}
        </p>
      )}
      {servers.filter((s) => !s.global).map(serverTools)}
      {globals.length > 0 && (
        <GlobalList title={tr('mcp.globalMcpServers')} items={globals.map(stateOf)}>
          {globals.map(serverTools)}
        </GlobalList>
      )}
      {servers.length > 0 && <p className="muted">{tr('mcp.theServerReceives')}</p>}
      {writes && <p className="muted">{tr('mcp.withSimulateAnAttendantOnAn')}</p>}
      {orphans.length > 0 && (
        <fieldset className="tool-group">
          <legend>{tr('mcp.unavailable')}</legend>
          <div className="tool-list">
            {orphans.map((p) => (
              <Switch
                key={pickKey(p)}
                className="tool-row unavailable"
                label={<b>{p.label}</b>}
                description={<span className="tool-reason">{toolReason(tr, p)}</span>}
                checked
                onChange={(next) => onChange(togglePick(value, p, next))}
              />
            ))}
          </div>
        </fieldset>
      )}
    </Card>
  );
}

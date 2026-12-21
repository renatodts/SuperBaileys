'use client';

import { Card, Switch } from '@superbaileys/ui';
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

// "Ferramentas MCP" of the agent page (35-mcp-servers criteria 12, 19, 27): each company server
// and each global server the agency did not hide, its tools as checkboxes. Rules stay in the api.

export function AgentMcpTools({
  companyId,
  value,
  saved,
  onChange,
}: {
  companyId: string;
  value: McpPick[];
  /** The stored picks with why each is unavailable, if it is. */
  saved: McpPickView[];
  onChange: (v: McpPick[]) => void;
}) {
  const [lists, setLists] = useState<McpLists | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api<McpLists>(`/mcp-servers?companyId=${companyId}`)
      .then(setLists)
      .catch(() => setFailed(true));
  }, [companyId]);

  const ticked = new Set(value.map(pickKey));
  const modeOf = new Map(value.map((p) => [pickKey(p), p.runMode ?? 'after_send']));
  const servers = lists
    ? [
        ...lists.items.map((s) => ({ ...s, global: false })),
        ...lists.globals.map((s) => ({ ...s, global: true })),
      ]
    : [];
  const listed = new Set(
    servers.flatMap((s) =>
      s.tools.map((t) => pickKey({ serverId: s.id, global: s.global, tool: t.name })),
    ),
  );
  // ticks whose server or tool is no longer listed: shown so they can be unticked
  const orphans = saved.filter((p) => !listed.has(pickKey(p)) && ticked.has(pickKey(p)));

  return (
    <Card title="Ferramentas MCP" className="agent-card agent-mcp">
      <p className="muted">
        Ferramentas de servidores MCP cadastrados em <a href="/bots/mcp">Bots › MCPs</a>. Até{' '}
        {MCP_TOOLS_PER_AGENT}. O servidor recebe o que o agente enviar, inclusive dados que o
        cliente informou.
      </p>
      <p className="muted">
        Com Simular atendente ligado, uma ação “Depois do envio” só acontece se a resposta do bot
        for enviada; “Na hora” acontece mesmo se a resposta for reavaliada.
      </p>
      {failed && <p className="muted">Não foi possível carregar os servidores MCP.</p>}
      {lists && servers.length === 0 && (
        <p className="muted">
          Nenhum servidor MCP. Cadastre um na aba <a href="/bots/mcp">MCPs</a>.
        </p>
      )}
      {servers.map((s) => {
        const status = mcpStatusText(s.status);
        return (
          <fieldset key={`${s.global}:${s.id}`} className="tool-group">
            <legend>
              {s.name}
              {s.global && <span className="chip">global</span>}
            </legend>
            {s.hidden && <p className="tool-reason">Escondido pela agência</p>}
            {status && s.status !== 'ok' && <p className="tool-reason">{status}</p>}
            {s.tools.length === 0 && <p className="muted">Nenhuma ferramenta descoberta.</p>}
            {s.tools.map((t) => {
              const p = { serverId: s.id, global: s.global, tool: t.name };
              const on = ticked.has(pickKey(p));
              const usable = t.usable && !s.hidden;
              const mode = modeOf.get(pickKey(p)) ?? 'after_send';
              return (
                <div key={t.name} className="tool-pick">
                  <Switch
                    className={`tool-row${usable ? '' : ' unavailable'}`}
                    label={
                      <>
                        <b>{toolLabel(t)}</b>
                        {t.readOnly && <span className="chip">Somente leitura</span>}
                      </>
                    }
                    description={
                      t.description || !t.usable ? (
                        <>
                          {t.description}
                          {!t.usable && <span className="tool-reason">{t.reason}</span>}
                        </>
                      ) : undefined
                    }
                    checked={on}
                    disabled={!on && (!usable || ticked.size >= MCP_TOOLS_PER_AGENT)}
                    onChange={(next) => onChange(togglePick(value, p, next))}
                  />
                  {on && !t.readOnly && (
                    <label className="run-mode">
                      Executar
                      <select
                        value={mode}
                        onChange={(e) =>
                          onChange(setRunMode(value, p, e.target.value as McpRunMode))
                        }
                      >
                        <option value="now">Na hora</option>
                        <option value="after_send">Depois do envio</option>
                      </select>
                    </label>
                  )}
                </div>
              );
            })}
          </fieldset>
        );
      })}
      {orphans.length > 0 && (
        <fieldset className="tool-group">
          <legend>Indisponíveis</legend>
          {orphans.map((p) => (
            <Switch
              key={pickKey(p)}
              className="tool-row unavailable"
              label={<b>{p.label}</b>}
              description={<span className="tool-reason">{p.reason}</span>}
              checked
              onChange={(next) => onChange(togglePick(value, p, next))}
            />
          ))}
        </fieldset>
      )}
    </Card>
  );
}

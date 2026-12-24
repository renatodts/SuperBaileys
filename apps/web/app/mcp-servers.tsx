'use client';

import { useToast } from '@superbaileys/ui';
import { useState } from 'react';
import { ApiError, api } from '../lib/client';
import { dateTimeText } from '../lib/dates';
import type { Translate } from '../lib/i18n';
import {
  deleteServerQuestion,
  draftBody,
  type HeaderDraft,
  headerLine,
  MCP_DAILY_DEFAULT,
  MCP_HEADERS_MAX,
  MCP_NAME_MAX,
  type McpDraft,
  type McpServer,
  mcpErrorText,
  mcpStatusText,
  toolLabel,
} from '../lib/mcp';
import { toolReason } from '../lib/server-text';
import { FormDialog } from './form-dialog';
import { useT } from './i18n';
import { EmptyState, Hint, MoreMenu } from './ui';
import { Icon } from './visual';

// The MCP server list and form of Bots › MCPs and Platform › AI (35-mcp-servers criteria 1, 2,
// 8, 10, 11, 23): one component, `base` picks the workspace or the global routes.

const EMPTY: McpDraft = { name: '', url: '', headers: [], dailyPerWorkspace: '' };

function draftOf(s: McpServer): McpDraft {
  return {
    name: s.name,
    url: s.url ?? '',
    headers: (s.headers ?? []).map((h) => ({ name: h.name, value: '', hint: h.hint })),
    dailyPerWorkspace: s.dailyPerWorkspace === undefined ? '' : String(s.dailyPerWorkspace),
  };
}

const when = (tr: Translate, iso: string | null) => (iso ? dateTimeText(tr, iso) : null);

export function McpServerForm({
  title,
  initial,
  global,
  onSave,
  onClose,
}: {
  title: string;
  initial: McpDraft;
  global: boolean;
  onSave: (d: McpDraft) => Promise<void>;
  onClose: () => void;
}) {
  const tr = useT();
  const [draft, setDraft] = useState(initial);

  const rows = (d: McpDraft) => d.headers.map((h) => h.name).join();

  async function submit() {
    try {
      await onSave(draft);
      return null;
    } catch (err) {
      return mcpErrorText(tr, err instanceof ApiError ? err.code : undefined);
    }
  }

  const set = (p: Partial<McpDraft>) => setDraft((d) => ({ ...d, ...p }));
  const setHeader = (i: number, p: Partial<HeaderDraft>) =>
    setDraft((d) => ({ ...d, headers: d.headers.map((h, j) => (j === i ? { ...h, ...p } : h)) }));

  return (
    <FormDialog
      dirty={rows(draft) !== rows(initial) || draft.headers.length !== initial.headers.length}
      title={title}
      size="wide"
      savingLabel={tr('mcp.savingAndDiscovering')}
      onSave={submit}
      onClose={onClose}
    >
      <label>
        {tr('common.name')}
        <input
          value={draft.name}
          maxLength={MCP_NAME_MAX}
          onChange={(e) => set({ name: e.target.value })}
          placeholder={tr('mcp.eGStoreStock')}
          required
        />
      </label>
      <label>
        {tr('mcp.serverAddress')}
        <input
          aria-describedby="mcp-url-help"
          value={draft.url}
          maxLength={500}
          inputMode="url"
          onChange={(e) => set({ url: e.target.value })}
          placeholder={tr('mcp.httpsMcpExampleComMcp')}
          required
        />
        <Hint id="mcp-url-help">{tr('mcp.remoteMcpServersStreamableHttp')}</Hint>
      </label>
      <fieldset className="mcp-headers">
        <legend>{tr('mcp.headers')}</legend>
        {draft.headers.map((h, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id until saved
          <div className="mcp-header" key={i}>
            <input
              aria-label={tr('mcp.headerNameI', { i: i + 1 })}
              value={h.name}
              maxLength={100}
              onChange={(e) => setHeader(i, { name: e.target.value })}
              placeholder="Authorization"
            />
            <input
              aria-label={tr('mcp.headerValueI', { i: i + 1 })}
              type="password"
              autoComplete="off"
              value={h.value}
              maxLength={2000}
              onChange={(e) => setHeader(i, { value: e.target.value })}
              placeholder={
                h.hint !== undefined ? tr('mcp.storedHint', { hint: h.hint }) : 'Bearer …'
              }
            />
            <button
              type="button"
              aria-label={tr('mcp.removeHeaderI', { i: i + 1 })}
              onClick={() => set({ headers: draft.headers.filter((_, j) => j !== i) })}
            >
              <Icon name="close" />
            </button>
          </div>
        ))}
        {draft.headers.length < MCP_HEADERS_MAX && (
          <button
            type="button"
            onClick={() => set({ headers: [...draft.headers, { name: '', value: '' }] })}
          >
            <Icon name="plus" />

            {tr('mcp.addHeader')}
          </button>
        )}
        <span className="muted">
          {tr('mcp.valuesAreStoredEncryptedAndAre')}
          {draft.headers.some((h) => h.hint !== undefined) && ` ${tr('mcp.leaveBlankToKeep')}`}
        </span>
      </fieldset>
      {global && (
        <label>
          {tr('mcp.callsADayPerWorkspace')}
          <input
            aria-describedby="mcp-daily-help"
            inputMode="numeric"
            value={draft.dailyPerWorkspace ?? ''}
            onChange={(e) => set({ dailyPerWorkspace: e.target.value })}
            placeholder={String(MCP_DAILY_DEFAULT)}
          />
          <Hint id="mcp-daily-help">{tr('mcp.from0To1000000')}</Hint>
        </label>
      )}
    </FormDialog>
  );
}

/** The tool list of one server (criterion 11). */
export function McpToolList({ server }: { server: McpServer }) {
  const tr = useT();
  if (server.tools.length === 0) return <p className="muted">{tr('mcp.noTools')}</p>;
  return (
    <ul className="mcp-tools" aria-label={tr('mcp.toolsOfServer', { server: server.name })}>
      {server.tools.map((t) => (
        <li key={t.name}>
          <strong>{toolLabel(t)}</strong>
          {t.readOnly && <span className="chip">{tr('mcp.readOnly')}</span>}
          {!t.usable && <span className="chip warn">{toolReason(tr, t)}</span>}
          {t.description && <span className="muted">{t.description}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Status text and time of a server's last discovery (criterion 8). */
export function McpStatus({ server }: { server: McpServer }) {
  const tr = useT();
  const text = mcpStatusText(tr, server.status);
  const at = when(tr, server.statusAt);
  return (
    <span className={server.status === 'ok' ? 'muted' : 'mcp-status warn'}>
      {text ?? tr('mcp.toolsToolS', { tools: server.tools.length })}
      {at ? ` · ${tr('mcp.checkedAt', { at })}` : ''}
    </span>
  );
}

type Editing = { id: string | null; draft: McpDraft } | null;

export function McpServerPanel({
  items,
  base,
  workspaceId,
  global,
  onChanged,
  adding,
  onAdding,
}: {
  items: McpServer[];
  /** `/mcp-servers` or `/admin/ai/mcp`. */
  base: string;
  workspaceId?: string;
  global: boolean;
  onChanged: () => Promise<void>;
  /** The dialog of a new server; the button that opens it belongs to the page. */
  adding: boolean;
  onAdding: (open: boolean) => void;
}) {
  const tr = useT();
  const [changing, setChanging] = useState<Editing>(null);
  const editing: Editing = changing ?? (adding ? { id: null, draft: EMPTY } : null);
  const close = () => {
    setChanging(null);
    onAdding(false);
  };
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const setError = useToast('error');
  const warn = useToast('warning');

  async function save(d: McpDraft) {
    const body = draftBody(d, global);
    let saved: McpServer;
    if (editing?.id) {
      saved = await api<McpServer>(`${base}/${editing.id}`, { method: 'PATCH', body });
    } else {
      saved = await api<McpServer>(base, {
        method: 'POST',
        body: workspaceId ? { workspaceId, ...body } : body,
      });
    }
    close();
    setOpen(saved.id);
    const dropped = saved.headersDropped ?? [];
    if (dropped.length > 0)
      warn(
        tr('mcp.theAddressChangedToAnotherSite', { name: saved.name, dropped: dropped.join(', ') }),
        {
          label: tr('common.edit'),
          onPress: () => setChanging({ id: saved.id, draft: draftOf(saved) }),
        },
      );
    else warn(null);
    await onChanged();
  }

  async function discover(id: string) {
    setError(null);
    setBusy(id);
    try {
      await api(`${base}/${id}/discover`, { method: 'POST' });
      setOpen(id);
      await onChanged();
    } catch (err) {
      setError(mcpErrorText(tr, err instanceof ApiError ? err.code : undefined));
    } finally {
      setBusy(null);
    }
  }

  async function remove(id: string) {
    setError(null);
    try {
      await api(`${base}/${id}`, { method: 'DELETE' });
      await onChanged();
    } catch (err) {
      setError(mcpErrorText(tr, err instanceof ApiError ? err.code : undefined));
    }
  }

  return (
    <>
      {editing && (
        <McpServerForm
          key={editing.id ?? 'new'}
          title={editing.id ? tr('mcp.editServer') : tr('mcp.newServer')}
          initial={editing.draft}
          global={global}
          onSave={save}
          onClose={close}
        />
      )}
      {items.length === 0 ? (
        <EmptyState
          icon="settings"
          title={tr('mcp.noServersYet')}
          text={global ? undefined : tr('mcp.whatAServerDoes')}
        />
      ) : (
        <ul
          className="mcp-list"
          aria-label={global ? tr('mcp.globalMcpServers') : tr('mcp.mcpServers')}
        >
          {items.map((s) => (
            <li key={s.id} className="mcp-item">
              <div className="mcp-head">
                <div>
                  <strong>{s.name}</strong>
                  <span className="muted mcp-url">{s.url}</span>
                  {(s.headers ?? []).length > 0 && (
                    <span className="muted">{(s.headers ?? []).map(headerLine).join(', ')}</span>
                  )}
                  <McpStatus server={s} />
                  <span className="muted">
                    {tr('mcp.agentsAgentS', { agents: s.agents ?? 0 })}
                    {global
                      ? tr('mcp.dailyperworkspaceCallsADayPerWorkspace', {
                          dailyPerWorkspace: s.dailyPerWorkspace ?? MCP_DAILY_DEFAULT,
                        })
                      : ''}
                  </span>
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
                  <button
                    type="button"
                    disabled={busy === s.id}
                    onClick={() => void discover(s.id)}
                  >
                    {busy === s.id ? tr('mcp.discovering') : tr('mcp.discoverTools')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      warn(null);
                      setChanging({ id: s.id, draft: draftOf(s) });
                    }}
                  >
                    {tr('common.edit')}
                  </button>
                  <MoreMenu
                    name={s.name}
                    items={[
                      {
                        id: 'delete',
                        label: tr('common.delete'),
                        danger: true,
                        question: deleteServerQuestion(tr, s.name, s.agents ?? 0),
                        onSelect: () => remove(s.id),
                      },
                    ]}
                  />
                </div>
              </div>
              {open === s.id && <McpToolList server={s} />}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

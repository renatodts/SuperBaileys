'use client';

import { useEffect, useRef, useState } from 'react';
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
import { useT } from './i18n';
import { ConfirmButton, ErrorLine } from './ui';
import { Icon } from './visual';

// The MCP server list and form of Bots › MCPs and Platform › AI (35-mcp-servers criteria 1, 2,
// 8, 10, 11, 23): one component, `base` picks the company or the global routes.

const EMPTY: McpDraft = { name: '', url: '', headers: [], dailyPerCompany: '' };

function draftOf(s: McpServer): McpDraft {
  return {
    name: s.name,
    url: s.url ?? '',
    headers: (s.headers ?? []).map((h) => ({ name: h.name, value: '', hint: h.hint })),
    dailyPerCompany: s.dailyPerCompany === undefined ? '' : String(s.dailyPerCompany),
  };
}

const when = (tr: Translate, iso: string | null) => (iso ? dateTimeText(tr, iso) : null);

export function McpServerForm({
  title,
  initial,
  global,
  onSave,
  onCancel,
}: {
  title: string;
  initial: McpDraft;
  global: boolean;
  onSave: (d: McpDraft) => Promise<void>;
  onCancel: () => void;
}) {
  const tr = useT();
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (window.matchMedia?.('(pointer: coarse)').matches) return;
    nameRef.current?.focus();
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
    } catch (err) {
      setError(mcpErrorText(tr, err instanceof ApiError ? err.code : undefined));
    } finally {
      setSaving(false);
    }
  }

  const set = (p: Partial<McpDraft>) => setDraft((d) => ({ ...d, ...p }));
  const setHeader = (i: number, p: Partial<HeaderDraft>) =>
    setDraft((d) => ({ ...d, headers: d.headers.map((h, j) => (j === i ? { ...h, ...p } : h)) }));

  return (
    <form className="bot-box mcp-form" onSubmit={submit} aria-label={title}>
      <h2>{title}</h2>
      <label>
        {tr('common.name')}
        <input
          ref={nameRef}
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
          value={draft.url}
          maxLength={500}
          inputMode="url"
          onChange={(e) => set({ url: e.target.value })}
          placeholder={tr('mcp.httpsMcpExampleComMcp')}
          required
        />
        <span className="muted">{tr('mcp.remoteMcpServersStreamableHttp')}</span>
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
        <span className="muted">{tr('mcp.valuesAreStoredEncryptedAndAre')}</span>
      </fieldset>
      {global && (
        <label>
          {tr('mcp.callsADayPerCompany')}
          <input
            inputMode="numeric"
            value={draft.dailyPerCompany ?? ''}
            onChange={(e) => set({ dailyPerCompany: e.target.value })}
            placeholder={String(MCP_DAILY_DEFAULT)}
          />
          <span className="muted">{tr('mcp.from0To1000000')}</span>
        </label>
      )}
      <ErrorLine error={error} />
      <div className="row-actions">
        <button type="submit" className="primary">
          {saving ? tr('mcp.savingAndDiscovering') : tr('common.save')}
        </button>
        <button type="button" onClick={onCancel}>
          {tr('common.cancel')}
        </button>
      </div>
    </form>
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
      {at ? ` · ${at}` : ''}
    </span>
  );
}

type Editing = { id: string | null; draft: McpDraft } | null;

export function McpServerPanel({
  items,
  base,
  companyId,
  global,
  onChanged,
}: {
  items: McpServer[];
  /** `/mcp-servers` or `/admin/ai/mcp`. */
  base: string;
  companyId?: string;
  global: boolean;
  onChanged: () => Promise<void>;
}) {
  const tr = useT();
  const [editing, setEditing] = useState<Editing>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function save(d: McpDraft) {
    const body = draftBody(d, global);
    let saved: McpServer;
    if (editing?.id) {
      saved = await api<McpServer>(`${base}/${editing.id}`, { method: 'PATCH', body });
    } else {
      saved = await api<McpServer>(base, {
        method: 'POST',
        body: companyId ? { companyId, ...body } : body,
      });
    }
    setEditing(null);
    setOpen(saved.id);
    const dropped = saved.headersDropped ?? [];
    setNotice(
      dropped.length > 0
        ? tr('mcp.theAddressChangedToAnotherSite', { dropped: dropped.join(', ') })
        : null,
    );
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
      {editing ? (
        <McpServerForm
          key={editing.id ?? 'new'}
          title={editing.id ? tr('mcp.editServer') : tr('mcp.newMcpServer')}
          initial={editing.draft}
          global={global}
          onSave={save}
          onCancel={() => setEditing(null)}
        />
      ) : (
        <div className="row-actions">
          <button
            type="button"
            className="primary"
            onClick={() => {
              setNotice(null);
              setEditing({ id: null, draft: EMPTY });
            }}
          >
            <Icon name="plus" />

            {tr('mcp.addServer')}
          </button>
        </div>
      )}
      <ErrorLine error={error} />
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {items.length === 0 ? (
        <p className="empty">
          {global ? tr('mcp.noGlobalMcpServers') : tr('mcp.noMcpServersAddOneFor')}
        </p>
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
                      ? tr('mcp.dailypercompanyCallsADayPerCompany', {
                          dailyPerCompany: s.dailyPerCompany ?? MCP_DAILY_DEFAULT,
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
                      setNotice(null);
                      setEditing({ id: s.id, draft: draftOf(s) });
                    }}
                  >
                    {tr('common.edit')}
                  </button>
                  <ConfirmButton
                    label={tr('common.delete')}
                    question={deleteServerQuestion(tr, s.name, s.agents ?? 0)}
                    onConfirm={() => remove(s.id)}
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

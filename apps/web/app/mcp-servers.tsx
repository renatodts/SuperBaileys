'use client';

import { useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../lib/client';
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
import { ConfirmButton, ErrorLine } from './ui';
import { Icon } from './visual';

// The MCP server list and form of Bots › MCPs and Admin › IA (35-mcp-servers criteria 1, 2,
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

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : null;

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
      setError(mcpErrorText(err instanceof ApiError ? err.code : undefined));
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
        Nome
        <input
          ref={nameRef}
          value={draft.name}
          maxLength={MCP_NAME_MAX}
          onChange={(e) => set({ name: e.target.value })}
          placeholder="Ex.: Estoque da loja"
          required
        />
      </label>
      <label>
        Endereço do servidor
        <input
          value={draft.url}
          maxLength={500}
          inputMode="url"
          onChange={(e) => set({ url: e.target.value })}
          placeholder="https://mcp.exemplo.com.br/mcp"
          required
        />
        <span className="muted">Servidores MCP remotos (Streamable HTTP).</span>
      </label>
      <fieldset className="mcp-headers">
        <legend>Cabeçalhos (opcional)</legend>
        {draft.headers.map((h, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id until saved
          <div className="mcp-header" key={i}>
            <input
              aria-label={`Nome do cabeçalho ${i + 1}`}
              value={h.name}
              maxLength={100}
              onChange={(e) => setHeader(i, { name: e.target.value })}
              placeholder="Authorization"
            />
            <input
              aria-label={`Valor do cabeçalho ${i + 1}`}
              type="password"
              autoComplete="off"
              value={h.value}
              maxLength={2000}
              onChange={(e) => setHeader(i, { value: e.target.value })}
              placeholder={h.hint !== undefined ? `guardado (••••${h.hint})` : 'Bearer …'}
            />
            <button
              type="button"
              aria-label={`Remover cabeçalho ${i + 1}`}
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
            Adicionar cabeçalho
          </button>
        )}
        <span className="muted">
          Os valores ficam guardados criptografados e nunca aparecem de novo. Deixe em branco para
          manter o valor guardado.
        </span>
      </fieldset>
      {global && (
        <label>
          Chamadas por empresa por dia
          <input
            inputMode="numeric"
            value={draft.dailyPerCompany ?? ''}
            onChange={(e) => set({ dailyPerCompany: e.target.value })}
            placeholder={String(MCP_DAILY_DEFAULT)}
          />
          <span className="muted">De 0 a 100.000; 0 bloqueia o servidor.</span>
        </label>
      )}
      <ErrorLine error={error} />
      <div className="row-actions">
        <button type="submit" className="primary">
          {saving ? 'Salvando e descobrindo…' : 'Salvar'}
        </button>
        <button type="button" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

/** The tool list of one server (criterion 11). */
export function McpToolList({ server }: { server: McpServer }) {
  if (server.tools.length === 0) return <p className="muted">Nenhuma ferramenta.</p>;
  return (
    <ul className="mcp-tools" aria-label={`Ferramentas de ${server.name}`}>
      {server.tools.map((t) => (
        <li key={t.name}>
          <strong>{toolLabel(t)}</strong>
          {t.readOnly && <span className="chip">Somente leitura</span>}
          {!t.usable && <span className="chip warn">{t.reason}</span>}
          {t.description && <span className="muted">{t.description}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Status text and time of a server's last discovery (criterion 8). */
export function McpStatus({ server }: { server: McpServer }) {
  const text = mcpStatusText(server.status);
  const at = when(server.statusAt);
  return (
    <span className={server.status === 'ok' ? 'muted' : 'mcp-status warn'}>
      {text ?? `${server.tools.length} ferramenta(s)`}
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
        ? `O endereço mudou de site: informe de novo o valor de ${dropped.join(', ')}.`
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
      setError(mcpErrorText(err instanceof ApiError ? err.code : undefined));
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
      setError(mcpErrorText(err instanceof ApiError ? err.code : undefined));
    }
  }

  return (
    <>
      {editing ? (
        <McpServerForm
          key={editing.id ?? 'new'}
          title={editing.id ? 'Editar servidor' : 'Novo servidor MCP'}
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
            Adicionar servidor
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
          {global
            ? 'Nenhum servidor MCP global.'
            : 'Nenhum servidor MCP. Adicione um para o agente consultar sistemas da empresa.'}
        </p>
      ) : (
        <ul className="mcp-list" aria-label={global ? 'Servidores MCP globais' : 'Servidores MCP'}>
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
                    {s.agents ?? 0} agente(s)
                    {global
                      ? ` · ${s.dailyPerCompany ?? MCP_DAILY_DEFAULT} chamadas por empresa por dia`
                      : ''}
                  </span>
                </div>
                <div className="row-actions">
                  <button
                    type="button"
                    aria-expanded={open === s.id}
                    onClick={() => setOpen(open === s.id ? null : s.id)}
                  >
                    {open === s.id ? 'Ocultar ferramentas' : `Ferramentas (${s.tools.length})`}
                  </button>
                  <button
                    type="button"
                    disabled={busy === s.id}
                    onClick={() => void discover(s.id)}
                  >
                    {busy === s.id ? 'Descobrindo…' : 'Descobrir ferramentas'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setNotice(null);
                      setEditing({ id: s.id, draft: draftOf(s) });
                    }}
                  >
                    Editar
                  </button>
                  <ConfirmButton
                    label="Excluir"
                    question={deleteServerQuestion(s.name, s.agents ?? 0)}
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

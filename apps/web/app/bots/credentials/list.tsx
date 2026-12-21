'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import {
  CREDENTIAL_NAME_MAX,
  type Credential,
  type CredentialDraft,
  type CredentialKind,
  credentialBody,
  credentialErrorText,
  draftOfCredential,
  EMPTY_CREDENTIAL,
  KIND_LABEL,
  usesText,
} from '../../../lib/credentials';
import type { Me } from '../../../lib/types';
import { TopBar } from '../../chrome';
import { useCompanyChoice } from '../../company-choice';
import { ConfirmButton, ErrorLine } from '../../ui';
import { Icon } from '../../visual';
import { BotTabs } from '../tabs';

const errorOf = (err: unknown) =>
  credentialErrorText(
    err instanceof ApiError ? err.code : undefined,
    err instanceof ApiError ? err.body : {},
  );

function CredentialForm({
  current,
  onSave,
  onCancel,
}: {
  /** The credential being edited; null = a new one. */
  current: Credential | null;
  onSave: (d: CredentialDraft) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(current ? draftOfCredential(current) : EMPTY_CREDENTIAL);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (window.matchMedia?.('(pointer: coarse)').matches) return;
    nameRef.current?.focus();
  }, []);

  const set = (p: Partial<CredentialDraft>) => setDraft((d) => ({ ...d, ...p }));
  // a new type or site needs the secret again (criterion 3)
  const keeps = !!current && draft.kind === current.kind && draft.host.trim() === current.host;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
    } catch (err) {
      setError(errorOf(err));
      setSaving(false);
    }
  }

  const title = current ? 'Editar credencial' : 'Nova credencial';
  const secret = (label: string, key: 'value' | 'username' | 'password') => (
    <label>
      {label}
      <input
        type={key === 'username' ? 'text' : 'password'}
        autoComplete={key === 'username' ? 'off' : 'new-password'}
        value={draft[key]}
        maxLength={key === 'value' ? 4000 : 500}
        required={!keeps}
        onChange={(e) => set({ [key]: e.target.value })}
      />
    </label>
  );
  return (
    <form className="bot-box mcp-form" onSubmit={submit} aria-label={title}>
      <h2>{title}</h2>
      <label>
        Nome
        <input
          ref={nameRef}
          value={draft.name}
          maxLength={CREDENTIAL_NAME_MAX}
          onChange={(e) => set({ name: e.target.value })}
          placeholder="Ex.: Pedidos da loja"
          required
        />
      </label>
      <label>
        Tipo
        <select
          value={draft.kind}
          onChange={(e) =>
            set({ kind: e.target.value as CredentialKind, value: '', username: '', password: '' })
          }
        >
          {(Object.keys(KIND_LABEL) as CredentialKind[]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Endereço do sistema
        <input
          value={draft.host}
          maxLength={500}
          inputMode="url"
          onChange={(e) => set({ host: e.target.value })}
          placeholder="api.loja.com.br"
          required
        />
        <span className="muted">A credencial só é enviada para este endereço.</span>
      </label>
      {draft.kind === 'header' && (
        <label>
          Nome do cabeçalho
          <input
            value={draft.headerName}
            maxLength={100}
            onChange={(e) => set({ headerName: e.target.value })}
            placeholder="X-Api-Key"
            required
          />
        </label>
      )}
      {draft.kind === 'header' && secret('Chave', 'value')}
      {draft.kind === 'bearer' && secret('Token', 'value')}
      {draft.kind === 'basic' && (
        <>
          {secret('Usuário', 'username')}
          {secret('Senha', 'password')}
        </>
      )}
      <span className="muted">
        {keeps
          ? 'Deixe em branco para manter o atual.'
          : 'Depois de salvar, este valor não aparece mais.'}
      </span>
      <ErrorLine error={error} />
      <div className="row-actions">
        <button type="submit" className="primary" disabled={saving}>
          {saving ? 'Salvando…' : 'Salvar'}
        </button>
        <button type="button" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

/** "Bots › Credenciais" (51-http-integrations criteria 1-4): the company's vault. */
export function CredentialsPage({ me }: { me: Me }) {
  const companies = me.companies
    .filter((c) => c.role === 'admin' || me.isMaster)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const [companyId, setCompanyId] = useCompanyChoice(me.user.id, companies);
  const [items, setItems] = useState<Credential[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ current: Credential | null } | null>(null);
  const shown = useRef(companyId);
  shown.current = companyId;

  const load = useCallback(async () => {
    if (!companyId) return;
    try {
      const r = await api<{ items: Credential[] }>(`/http-credentials?companyId=${companyId}`);
      if (shown.current !== companyId) return;
      setItems(r.items);
      setFailed(false);
    } catch {
      if (shown.current === companyId) setFailed(true);
    }
  }, [companyId]);

  useEffect(() => {
    setItems(null);
    setEditing(null);
    setError(null);
    void load();
  }, [load]);

  async function save(d: CredentialDraft) {
    const body = credentialBody(d);
    if (editing?.current) {
      await api(`/http-credentials/${editing.current.id}`, { method: 'PATCH', body });
    } else await api('/http-credentials', { method: 'POST', body: { companyId, ...body } });
    setEditing(null);
    await load();
  }

  async function remove(id: string) {
    setError(null);
    try {
      await api(`/http-credentials/${id}`, { method: 'DELETE' });
    } catch (err) {
      setError(errorOf(err));
    }
    await load();
  }

  return (
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className="page bots ai-page">
        <h1>Bots</h1>
        <BotTabs me={me} current="credentials">
          <p className="muted">Guarde aqui os acessos aos sistemas que seus fluxos consultam.</p>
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
          {failed && <p className="empty">Não foi possível carregar as credenciais.</p>}
          {!failed && !items && <p className="empty">Carregando…</p>}
          {!failed && items && (
            <>
              {editing ? (
                <CredentialForm
                  key={editing.current?.id ?? 'new'}
                  current={editing.current}
                  onSave={save}
                  onCancel={() => setEditing(null)}
                />
              ) : (
                <div className="row-actions">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      setError(null);
                      setEditing({ current: null });
                    }}
                  >
                    <Icon name="plus" />
                    Nova credencial
                  </button>
                </div>
              )}
              <ErrorLine error={error} />
              {items.length === 0 ? (
                <p className="empty">Nenhuma credencial.</p>
              ) : (
                <ul className="mcp-list" aria-label="Credenciais">
                  {items.map((c) => (
                    <li key={c.id} className="mcp-item">
                      <div className="mcp-head">
                        <div>
                          <strong>{c.name}</strong>
                          <span className="muted mcp-url">
                            {KIND_LABEL[c.kind]} · {c.host}
                          </span>
                          <span className="muted">{usesText(c.flows.length)}</span>
                        </div>
                        <div className="row-actions">
                          <button
                            type="button"
                            onClick={() => {
                              setError(null);
                              setEditing({ current: c });
                            }}
                          >
                            Editar
                          </button>
                          <ConfirmButton
                            label="Excluir"
                            question={`Excluir "${c.name}"?`}
                            onConfirm={() => remove(c.id)}
                          />
                        </div>
                      </div>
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

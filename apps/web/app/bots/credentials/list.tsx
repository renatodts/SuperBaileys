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
  kindLabels,
  usesText,
} from '../../../lib/credentials';
import type { Translate } from '../../../lib/i18n';
import type { Me } from '../../../lib/types';
import { TopBar } from '../../chrome';
import { useCompanyChoice } from '../../company-choice';
import { useT } from '../../i18n';
import { ConfirmButton, EmptyState, ErrorLine } from '../../ui';
import { Icon } from '../../visual';
import { BotTabs } from '../tabs';

const errorOf = (tr: Translate, err: unknown) =>
  credentialErrorText(
    tr,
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
  const tr = useT();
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
      setError(errorOf(tr, err));
      setSaving(false);
    }
  }

  const title = current ? tr('credentials.editCredential') : tr('credentials.newCredential');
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
        {tr('common.name')}
        <input
          ref={nameRef}
          value={draft.name}
          maxLength={CREDENTIAL_NAME_MAX}
          onChange={(e) => set({ name: e.target.value })}
          placeholder={tr('credentials.eGStoreOrders')}
          required
        />
      </label>
      <label>
        {tr('common.type')}
        <select
          value={draft.kind}
          onChange={(e) =>
            set({ kind: e.target.value as CredentialKind, value: '', username: '', password: '' })
          }
        >
          {(Object.keys(kindLabels(tr)) as CredentialKind[]).map((k) => (
            <option key={k} value={k}>
              {kindLabels(tr)[k]}
            </option>
          ))}
        </select>
      </label>
      <label>
        {tr('credentials.systemAddress')}
        <input
          value={draft.host}
          maxLength={500}
          inputMode="url"
          onChange={(e) => set({ host: e.target.value })}
          placeholder={tr('credentials.apiStoreCom')}
          required
        />
        <span className="muted">{tr('credentials.theCredentialIsOnlySentTo')}</span>
      </label>
      {draft.kind === 'header' && (
        <label>
          {tr('credentials.headerName')}
          <input
            value={draft.headerName}
            maxLength={100}
            onChange={(e) => set({ headerName: e.target.value })}
            placeholder="X-Api-Key"
            required
          />
        </label>
      )}
      {draft.kind === 'header' && secret(tr('credentials.key'), 'value')}
      {draft.kind === 'bearer' && secret(tr('credentials.token'), 'value')}
      {draft.kind === 'basic' && (
        <>
          {secret(tr('credentials.user'), 'username')}
          {secret(tr('common.password'), 'password')}
        </>
      )}
      <span className="muted">
        {keeps
          ? tr('credentials.leaveBlankToKeepTheCurrent')
          : tr('credentials.afterYouSaveThisValueIsnt')}
      </span>
      <ErrorLine error={error} />
      <div className="row-actions">
        <button type="submit" className="primary" disabled={saving}>
          {saving ? tr('common.saving') : tr('common.save')}
        </button>
        <button type="button" onClick={onCancel}>
          {tr('common.cancel')}
        </button>
      </div>
    </form>
  );
}

/** "Bots › Credenciais" (51-http-integrations criteria 1-4): the company's vault. */
export function CredentialsPage({ me }: { me: Me }) {
  const tr = useT();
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
      setError(errorOf(tr, err));
    }
    await load();
  }

  return (
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className="page bots ai-page">
        <h1>{tr('common.bots')}</h1>
        <BotTabs me={me} current="credentials">
          <p className="muted">{tr('credentials.keepHereTheAccessToThe')}</p>
          {companies.length > 1 && (
            <label className="company-pick">
              {tr('common.company')}
              <select value={companyId} onChange={(e) => setCompanyId(e.target.value)}>
                {companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {failed && <p className="empty">{tr('credentials.couldntLoadTheCredentials')}</p>}
          {!failed && !items && <p className="empty">{tr('common.loading')}</p>}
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

                    {tr('credentials.newCredential')}
                  </button>
                </div>
              )}
              <ErrorLine error={error} />
              {items.length === 0 ? (
                <EmptyState icon="lock" title={tr('credentials.noCredentials')} />
              ) : (
                <ul className="mcp-list" aria-label={tr('common.credentials')}>
                  {items.map((c) => (
                    <li key={c.id} className="mcp-item">
                      <div className="mcp-head">
                        <div>
                          <strong>{c.name}</strong>
                          <span className="muted mcp-url">
                            {kindLabels(tr)[c.kind]} · {c.host}
                          </span>
                          <span className="muted">{usesText(tr, c.flows.length)}</span>
                        </div>
                        <div className="row-actions">
                          <button
                            type="button"
                            onClick={() => {
                              setError(null);
                              setEditing({ current: c });
                            }}
                          >
                            {tr('common.edit')}
                          </button>
                          <ConfirmButton
                            label={tr('common.delete')}
                            question={tr('credentials.deleteC', { c: c.name })}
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

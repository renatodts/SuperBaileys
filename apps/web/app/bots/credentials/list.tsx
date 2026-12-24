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
import { FormDialog } from '../../form-dialog';
import { useT } from '../../i18n';
import { ItemsSkeleton } from '../../skeletons';
import { EmptyState, ErrorLine, Hint, MoreMenu } from '../../ui';
import { Icon } from '../../visual';
import { BotArea, useBotWorkspace } from '../area';

const errorOf = (tr: Translate, err: unknown) =>
  credentialErrorText(
    tr,
    err instanceof ApiError ? err.code : undefined,
    err instanceof ApiError ? err.body : {},
  );

function CredentialForm({
  current,
  onSave,
  onClose,
}: {
  /** The credential being edited; null = a new one. */
  current: Credential | null;
  onSave: (d: CredentialDraft) => Promise<void>;
  onClose: () => void;
}) {
  const tr = useT();
  const [draft, setDraft] = useState(current ? draftOfCredential(current) : EMPTY_CREDENTIAL);

  const set = (p: Partial<CredentialDraft>) => setDraft((d) => ({ ...d, ...p }));
  // a new type or site needs the secret again (criterion 3)
  const keeps = !!current && draft.kind === current.kind && draft.host.trim() === current.host;

  async function submit() {
    try {
      await onSave(draft);
      return null;
    } catch (err) {
      return errorOf(tr, err);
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
        aria-describedby={key === 'username' ? undefined : `credential-${key}-help`}
        onChange={(e) => set({ [key]: e.target.value })}
      />
      {key !== 'username' && (
        <Hint id={`credential-${key}-help`}>
          {keeps
            ? tr('credentials.leaveBlankToKeepTheCurrent')
            : tr('credentials.afterYouSaveThisValueIsnt')}
        </Hint>
      )}
    </label>
  );
  return (
    <FormDialog title={title} onSave={submit} onClose={onClose}>
      <label>
        {tr('common.name')}
        <input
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
          aria-describedby="credential-host-help"
          value={draft.host}
          maxLength={500}
          inputMode="url"
          onChange={(e) => set({ host: e.target.value })}
          placeholder={tr('credentials.apiStoreCom')}
          required
        />
        <Hint id="credential-host-help">{tr('credentials.theCredentialIsOnlySentTo')}</Hint>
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
    </FormDialog>
  );
}

/** "Bots › Credentials" (51-http-integrations criteria 1-4): the workspace's vault. */
export function CredentialsPage({ me }: { me: Me }) {
  const tr = useT();
  const workspace = useBotWorkspace(me);
  const workspaceId = workspace.id;
  const [items, setItems] = useState<Credential[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ current: Credential | null } | null>(null);
  const shown = useRef(workspaceId);
  shown.current = workspaceId;

  const load = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const r = await api<{ items: Credential[] }>(`/http-credentials?workspaceId=${workspaceId}`);
      if (shown.current !== workspaceId) return;
      setItems(r.items);
      setFailed(false);
    } catch {
      if (shown.current === workspaceId) setFailed(true);
    }
  }, [workspaceId]);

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
    } else await api('/http-credentials', { method: 'POST', body: { workspaceId, ...body } });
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
    <BotArea
      me={me}
      page="credentials"
      workspace={workspace}
      action={
        <button
          type="button"
          className="primary"
          onClick={() => {
            setError(null);
            setEditing({ current: null });
          }}
        >
          <Icon name="plus" /> {tr('credentials.newCredential')}
        </button>
      }
    >
      {editing && (
        <CredentialForm
          key={editing.current?.id ?? 'new'}
          current={editing.current}
          onSave={save}
          onClose={() => setEditing(null)}
        />
      )}
      {failed && <p className="empty">{tr('credentials.couldntLoadTheCredentials')}</p>}
      {!failed && !items && <ItemsSkeleton />}
      {!failed && items && (
        <>
          <ErrorLine error={error} />
          {items.length === 0 ? (
            <EmptyState
              icon="lock"
              title={tr('credentials.noCredentials')}
              text={tr('credentials.keepHereTheAccessToThe')}
            />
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
                      <MoreMenu
                        name={c.name}
                        items={[
                          {
                            id: 'delete',
                            label: tr('common.delete'),
                            danger: true,
                            question: tr('credentials.deleteC', { c: c.name }),
                            onSelect: () => remove(c.id),
                          },
                        ]}
                      />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </BotArea>
  );
}

'use client';

import { Card } from '@superbaileys/ui';
import { useState } from 'react';
import { resetLink, resetNote, rolesText } from '../../lib/accounts';
import { api } from '../../lib/client';
import { useT } from '../i18n';
import { ErrorLine, useRunner } from '../ui';
import { useSettings } from './parts';

interface FoundUser {
  id: string;
  name: string;
  email: string;
  isSuperAdmin: boolean;
  agencies: { id: string; name: string; roles: string[] }[];
}

/** Platform › Accounts: one person by e-mail (05-accounts criterion 12). */
export function Accounts() {
  const tr = useT();
  const { showLink } = useSettings();
  const [found, setFound] = useState<FoundUser | null>(null);
  const { error, busy, run, setError } = useRunner();

  async function search(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setFound(null);
    const email = String(new FormData(e.currentTarget).get('email') ?? '');
    const r = await run(() => api<FoundUser>(`/admin/users?email=${encodeURIComponent(email)}`));
    if (r) setFound(r);
    else setError(tr('admin.noAccountWithThisEmail'));
  }
  async function reset(id: string) {
    const r = await run(() =>
      api<{ token: string }>(`/admin/users/${id}/password-reset`, { method: 'POST' }),
    );
    if (r)
      showLink({
        url: resetLink(window.location.origin, r.token),
        note: resetNote(tr),
        alt: null,
      });
  }

  return (
    <>
      <form className="ui-card" onSubmit={search} aria-label={tr('admin.findPerson')}>
        <div className="settings-fields">
          <label>
            {tr('common.email')}
            <input name="email" type="email" required />
          </label>
        </div>
        <ErrorLine error={error} />
        <div className="row-actions">
          <button className="primary" type="submit" disabled={busy}>
            {tr('admin.search')}
          </button>
        </div>
      </form>
      {found && (
        <Card
          title={found.name}
          description={found.email}
          actions={found.isSuperAdmin && <span className="badge">{tr('admin.superAdmin')}</span>}
        >
          <p>{found.agencies.length === 0 ? tr('common.none') : rolesText(tr, found.agencies)}</p>
          <div className="row-actions">
            <button type="button" onClick={() => void reset(found.id)} disabled={busy}>
              {tr('admin.generateNewPasswordLink')}
            </button>
          </div>
        </Card>
      )}
    </>
  );
}

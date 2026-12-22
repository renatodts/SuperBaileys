'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/client';
import { BrandMark } from '../brand';
import { rich, useT } from '../i18n';
import { ErrorLine, Hint, useRunner } from '../ui';

/**
 * First install (05-accounts criteria 1, 2, 8): creates the super-admin with the log's code, and
 * with it the installation's agency and company (45-default-org criteria 1, 4).
 */
export default function SetupPage() {
  const tr = useT();
  const [needed, setNeeded] = useState<boolean | null>(null);
  const { error, busy, run } = useRunner();

  useEffect(() => {
    api<{ needed: boolean }>('/setup')
      .then((r) => {
        if (!r.needed) window.location.href = '/login';
        else setNeeded(true);
      })
      .catch(() => setNeeded(true));
  }, []);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const ok = await run(() =>
      api('/setup', {
        method: 'POST',
        body: {
          code: String(f.get('code') ?? ''),
          name: String(f.get('name') ?? ''),
          email: String(f.get('email') ?? ''),
          password: String(f.get('password') ?? ''),
          companyName: String(f.get('companyName') ?? ''),
        },
      }),
    );
    // 45-default-org criterion 4: the super-admin can work right away
    if (ok) window.location.href = '/';
  }

  if (!needed) return null;
  return (
    <main className="login">
      <form onSubmit={submit}>
        <BrandMark size="login" />
        <h1>{tr('auth.firstInstallation')}</h1>
        <p className="muted">
          {rich(tr, 'auth.createTheSuperAdminAccountOf', {}, { code: (c) => <code>{c}</code> })}
        </p>
        <label>
          {tr('auth.installationCode')}
          <input name="code" required autoComplete="off" />
        </label>
        <label>
          {tr('auth.yourName')}
          <input name="name" required maxLength={80} />
        </label>
        <label>
          {tr('auth.yourCompanysName')}
          <input name="companyName" required maxLength={80} autoComplete="organization" />
        </label>
        <label>
          {tr('common.email')}
          <input name="email" type="email" required autoComplete="username" />
        </label>
        <label>
          {tr('common.password')}
          <input
            name="password"
            type="password"
            required
            minLength={12}
            autoComplete="new-password"
            aria-describedby="password-help"
          />
          <Hint id="password-help">{tr('auth.atLeast12Characters')}</Hint>
        </label>
        <ErrorLine error={error} />
        <button className="primary" type="submit" disabled={busy}>
          {busy ? tr('auth.creating') : tr('auth.createSuperAdmin')}
        </button>
      </form>
    </main>
  );
}

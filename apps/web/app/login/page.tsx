'use client';

import { toast } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import { safeNext } from '../../lib/accounts';
import { ApiError, api } from '../../lib/client';
import { BrandMark } from '../brand';
import { useT } from '../i18n';
import { PoweredBy } from '../powered-by';

export default function LoginPage() {
  const tr = useT();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [setupNeeded, setSetupNeeded] = useState(false);

  // 05-accounts criteria 8, 26, 30: first-install link, back to an invite, after a reset.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('reset') === '1') {
      toast.success(tr('auth.passwordChangedSignInWithThe'));
      // reading the page again does not change the password again
      window.history.replaceState(null, '', '/login');
    }
    api<{ needed: boolean }>('/setup')
      .then((r) => setSetupNeeded(r.needed))
      .catch(() => undefined);
  }, [tr]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await api('/auth/login', {
        method: 'POST',
        body: {
          email: String(form.get('email') ?? ''),
          password: String(form.get('password') ?? ''),
        },
      });
      window.location.href = safeNext(new URLSearchParams(window.location.search).get('next'));
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiError && err.status === 429) {
        setError(tr('auth.tooManyAttemptsTryAgainIn'));
      } else if (err instanceof ApiError && (err.status === 401 || err.status === 400)) {
        setError(tr('auth.incorrectEmailOrPassword'));
      } else {
        setError(tr('auth.couldntSignInRightNowTry'));
      }
    }
  }

  return (
    <main className="login">
      <form onSubmit={submit}>
        <BrandMark size="login" />
        <h1>{tr('auth.signIn')}</h1>
        <label>
          {tr('common.email')}
          <input name="email" type="email" autoComplete="username" required />
        </label>
        <label>
          {tr('common.password')}
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="primary" type="submit" disabled={busy}>
          {busy ? tr('auth.signingIn') : tr('auth.signIn')}
        </button>
        {setupNeeded && <a href="/setup">{tr('auth.firstInstallationSetUpTheSuper')}</a>}
      </form>
      <PoweredBy />
    </main>
  );
}

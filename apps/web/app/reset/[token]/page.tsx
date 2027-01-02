'use client';

import { Bone, Skeleton } from '@superbaileys/ui';
import { use, useEffect, useState } from 'react';
import { accountErrorText } from '../../../lib/accounts';
import { ApiError, api } from '../../../lib/client';
import { BrandMark } from '../../brand';
import { rich, useT } from '../../i18n';
import { PoweredBy } from '../../powered-by';
import { FieldBones } from '../../skeletons';
import { ErrorLine, Hint, useRunner } from '../../ui';

/** Password reset link (05-accounts criterion 30). */
export default function ResetPage({ params }: { params: Promise<{ token: string }> }) {
  const tr = useT();
  const { token } = use(params);
  const [email, setEmail] = useState<string | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const { error, busy, run } = useRunner();

  useEffect(() => {
    api<{ email: string }>(`/password-resets/${encodeURIComponent(token)}`)
      .then((r) => setEmail(r.email))
      .catch((err) =>
        setGone(
          err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 429
            ? tr('auth.thisLinkHasExpiredOrWas')
            : accountErrorText(tr, undefined),
        ),
      );
  }, [token, tr]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const password = String(f.get('password') ?? '');
    const done = await run(async () => {
      await api(`/password-resets/${encodeURIComponent(token)}`, {
        method: 'POST',
        body: { password },
      });
      return true;
    });
    if (done) window.location.href = '/login?reset=1';
  }

  return (
    <main className="login">
      <form onSubmit={submit}>
        <BrandMark size="login" />
        <h1>{tr('auth.newPassword')}</h1>
        {gone && (
          <>
            <p>{gone}</p>
            <a className="button" href="/login">
              {tr('auth.goToSignIn')}
            </a>
          </>
        )}
        {!email && !gone && (
          <Skeleton>
            <p>
              <Bone w="70%" />
            </p>
            <FieldBones n={1} />
            <Bone kind="button" w="100%" />
          </Skeleton>
        )}
        {email && (
          <>
            <p>{rich(tr, 'auth.accountEmail', { email }, { b: (c) => <strong>{c}</strong> })}</p>
            <label>
              {tr('auth.newPassword')}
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
              {tr('auth.savePassword')}
            </button>
          </>
        )}
      </form>
      <PoweredBy />
    </main>
  );
}

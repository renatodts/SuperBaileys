'use client';

import { use, useEffect, useState } from 'react';
import { accountErrorText } from '../../../lib/accounts';
import { ApiError, api } from '../../../lib/client';
import { BrandMark } from '../../brand';
import { ErrorLine, useRunner } from '../../ui';

/** Password reset link (05-accounts criterion 30). */
export default function ResetPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [email, setEmail] = useState<string | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const { error, busy, run } = useRunner();

  useEffect(() => {
    api<{ email: string }>(`/password-resets/${encodeURIComponent(token)}`)
      .then((r) => setEmail(r.email))
      .catch((err) =>
        setGone(
          err instanceof ApiError && err.status !== 404
            ? 'Este link expirou ou já foi usado. Peça um novo.'
            : accountErrorText('not_found'),
        ),
      );
  }, [token]);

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
        <h1>Nova senha</h1>
        {gone && <p>{gone}</p>}
        {email && (
          <>
            <p>
              Conta: <strong>{email}</strong>
            </p>
            <label>
              Nova senha (mínimo 12 caracteres)
              <input
                name="password"
                type="password"
                required
                minLength={12}
                autoComplete="new-password"
              />
            </label>
            <ErrorLine error={error} />
            <button className="primary" type="submit" disabled={busy}>
              Salvar senha
            </button>
          </>
        )}
      </form>
    </main>
  );
}

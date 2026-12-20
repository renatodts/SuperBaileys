'use client';

import { useEffect, useState } from 'react';
import { safeNext } from '../../lib/accounts';
import { ApiError, api } from '../../lib/client';
import { BrandMark } from '../brand';

export default function LoginPage() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [setupNeeded, setSetupNeeded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // 05-accounts criteria 8, 26, 30: first-install link, back to an invite, after a reset.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('reset') === '1') {
      setNotice('Senha alterada. Entre com a nova senha.');
    }
    api<{ needed: boolean }>('/setup')
      .then((r) => setSetupNeeded(r.needed))
      .catch(() => undefined);
  }, []);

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
        setError('Muitas tentativas. Tente de novo em alguns minutos.');
      } else if (err instanceof ApiError && (err.status === 401 || err.status === 400)) {
        setError('E-mail ou senha incorretos.');
      } else {
        setError('Não foi possível entrar agora. Tente de novo.');
      }
    }
  }

  return (
    <main className="login">
      <form onSubmit={submit}>
        <BrandMark size="login" />
        <h1>Entrar</h1>
        {notice && (
          <p className="ok" role="status">
            {notice}
          </p>
        )}
        <label>
          E-mail
          <input name="email" type="email" autoComplete="username" required />
        </label>
        <label>
          Senha
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="primary" type="submit" disabled={busy}>
          {busy ? 'Entrando…' : 'Entrar'}
        </button>
        {setupNeeded && <a href="/setup">Primeira instalação? Configure o super-admin</a>}
      </form>
    </main>
  );
}

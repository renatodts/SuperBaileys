'use client';

import { useState } from 'react';
import { ApiError, api } from '../../lib/client';

export default function LoginPage() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
      window.location.href = '/';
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
        <h1>Entrar</h1>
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
      </form>
    </main>
  );
}

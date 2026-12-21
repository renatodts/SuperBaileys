'use client';

import { use, useEffect, useState } from 'react';
import { accountErrorText, INVITE_GONE, type InviteRole, ROLE_LABEL } from '../../../lib/accounts';
import { type Brand, brandOrDefault, brandVars } from '../../../lib/brand';
import { clearSessions } from '../../../lib/builder';
import { ApiError, api } from '../../../lib/client';
import { BrandMark } from '../../brand';
import { ErrorLine, useRunner } from '../../ui';

interface InvitationView {
  /** 06-white-label criterion 23: the invited agency's brand. */
  brand?: Brand;
  agencyName: string;
  companyName: string | null;
  role: InviteRole;
  email: string;
  accountExists: boolean;
}

interface MeLite {
  user: { email: string };
}

/** The invite page (05-accounts criteria 6, 25, 26). */
export default function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [view, setView] = useState<InvitationView | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const [me, setMe] = useState<MeLite | null | undefined>(undefined);
  const { error, busy, run } = useRunner();

  useEffect(() => {
    api<InvitationView>(`/invitations/${encodeURIComponent(token)}`)
      .then(setView)
      .catch((err) => {
        setGone(
          err instanceof ApiError && err.status === 404
            ? INVITE_GONE
            : accountErrorText(err instanceof ApiError ? err.code : undefined),
        );
      });
    // a plain fetch: a 401 here only means "not logged in"
    fetch('/api/me', { cache: 'no-store' })
      .then(async (r) => setMe(r.ok ? ((await r.json()) as MeLite) : null))
      .catch(() => setMe(null));
  }, [token]);

  async function accept(body: Record<string, string>) {
    const ok = await run(() =>
      api(`/invitations/${encodeURIComponent(token)}/accept`, { method: 'POST', body }),
    );
    if (ok) window.location.href = '/';
  }

  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    clearSessions(window.sessionStorage);
    window.location.reload();
  }

  if (gone) {
    return (
      <main className="login">
        <form onSubmit={(e) => e.preventDefault()}>
          <BrandMark size="login" />
          <h1>Convite</h1>
          <p>{gone}</p>
        </form>
      </main>
    );
  }
  if (!view || me === undefined) return null;

  const brand = brandOrDefault(view.brand);
  const style = brandVars(brand);
  const where = view.companyName ? `${view.companyName} (${view.agencyName})` : view.agencyName;
  const header = (
    <>
      <BrandMark brand={brand} size="login" />
      <h1>Convite para {where}</h1>
      <p>
        Papel: <strong>{ROLE_LABEL[view.role]}</strong>
        <br />
        E-mail: <strong>{view.email}</strong>
      </p>
    </>
  );

  if (view.accountExists) {
    const sameAccount = me && me.user.email.toLowerCase() === view.email.toLowerCase();
    return (
      <main className="login" style={style}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void accept({});
          }}
        >
          {header}
          {!me && (
            <>
              <p>Você já tem uma conta. Entre para aceitar.</p>
              <a href={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}>Entrar</a>
            </>
          )}
          {me && !sameAccount && (
            <>
              <p className="error">
                Este convite é para {view.email}. Saia e entre com essa conta.
              </p>
              <button type="button" onClick={() => void logout()}>
                Sair
              </button>
            </>
          )}
          {sameAccount && (
            <button className="primary" type="submit" disabled={busy}>
              Aceitar convite
            </button>
          )}
          <ErrorLine error={error} />
        </form>
      </main>
    );
  }

  return (
    <main className="login" style={style}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          void accept({
            name: String(f.get('name') ?? ''),
            password: String(f.get('password') ?? ''),
          });
        }}
      >
        {header}
        {me && (
          <p className="error">
            Este convite é para {view.email}. Saia e entre com essa conta.{' '}
            <button type="button" onClick={() => void logout()}>
              Sair
            </button>
          </p>
        )}
        <label>
          Seu nome
          <input name="name" required maxLength={80} autoComplete="name" />
        </label>
        <label>
          Crie uma senha (mínimo 12 caracteres)
          <input
            name="password"
            type="password"
            required
            minLength={12}
            autoComplete="new-password"
          />
        </label>
        <ErrorLine error={error} />
        <button className="primary" type="submit" disabled={busy || !!me}>
          {busy ? 'Entrando…' : 'Aceitar convite'}
        </button>
      </form>
    </main>
  );
}

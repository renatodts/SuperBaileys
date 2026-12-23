'use client';

import { Bone, Skeleton } from '@superbaileys/ui';
import { use, useEffect, useState } from 'react';
import { accountErrorText, type InviteRole, inviteGone, roleLabels } from '../../../lib/accounts';
import { type Brand, brandOrDefault, brandVars } from '../../../lib/brand';
import { clearSessions } from '../../../lib/builder';
import { ApiError, api } from '../../../lib/client';
import { type Mode, severalAgencies } from '../../../lib/mode';
import { BrandMark } from '../../brand';
import { rich, useT } from '../../i18n';
import { FieldBones } from '../../skeletons';
import { ErrorLine, Hint, useRunner } from '../../ui';

interface InvitationView {
  /** 06-white-label criterion 23: the invited agency's brand. */
  brand?: Brand;
  agencyName: string;
  companyName: string | null;
  mode?: Mode;
  role: InviteRole;
  email: string;
  accountExists: boolean;
  /** On a company's or agency's domain the account's password goes here (80-company-brand). */
  passwordHere?: boolean;
}

interface MeLite {
  user: { email: string };
}

/** The invite page (05-accounts criteria 6, 25, 26). */
export default function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const tr = useT();
  const { token } = use(params);
  const [view, setView] = useState<InvitationView | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const [me, setMe] = useState<MeLite | null | undefined>(undefined);
  const { error, setError, busy, run } = useRunner();

  useEffect(() => {
    api<InvitationView>(`/invitations/${encodeURIComponent(token)}`)
      .then(setView)
      .catch((err) => {
        setGone(
          err instanceof ApiError && err.status === 404
            ? inviteGone(tr)
            : accountErrorText(tr, err instanceof ApiError ? err.code : undefined),
        );
      });
    // a plain fetch: a 401 here only means "not logged in"
    fetch('/api/me', { cache: 'no-store' })
      .then(async (r) => setMe(r.ok ? ((await r.json()) as MeLite) : null))
      .catch(() => setMe(null));
  }, [token, tr]);

  async function accept(body: Record<string, string>) {
    let wrongPassword = false;
    const ok = await run(() =>
      api(`/invitations/${encodeURIComponent(token)}/accept`, { method: 'POST', body }).catch(
        (err) => {
          wrongPassword = err instanceof ApiError && err.code === 'invalid_credentials';
          throw err;
        },
      ),
    );
    if (wrongPassword) setError(tr('auth.incorrectEmailOrPassword'));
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
          <h1>{tr('auth.invitation')}</h1>
          <p>{gone}</p>
          <a className="button" href="/login">
            {tr('auth.goToSignIn')}
          </a>
        </form>
      </main>
    );
  }
  if (!view || me === undefined) {
    return (
      <main className="login">
        <Skeleton>
          <form>
            <BrandMark size="login" />
            <h1>
              <Bone w="80%" />
            </h1>
            <p>
              <Bone w="45%" />
              <br />
              <Bone w="60%" />
            </p>
            <FieldBones n={2} />
            <Bone kind="button" w="100%" />
          </form>
        </Skeleton>
      </main>
    );
  }

  const brand = brandOrDefault(view.brand);
  const style = brandVars(brand);
  const several = severalAgencies(view);
  const where = !view.companyName
    ? view.agencyName
    : several
      ? `${view.companyName} (${view.agencyName})`
      : view.companyName;
  const header = (
    <>
      <BrandMark brand={brand} size="login" />
      <h1>{tr('auth.invitationToWhere', { where })}</h1>
      <p>
        {rich(
          tr,
          'auth.roleRolelabel',
          {
            rolelabel:
              view.role === 'master' && !several ? tr('team.master') : roleLabels(tr)[view.role],
          },
          { b: (c) => <strong>{c}</strong> },
        )}
        <br />

        {rich(tr, 'auth.emailEmail', { email: view.email }, { b: (c) => <strong>{c}</strong> })}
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
            const password = new FormData(e.currentTarget).get('password');
            void accept(password ? { password: String(password) } : {});
          }}
        >
          {header}
          {!me && view.passwordHere && (
            <>
              <p>{tr('auth.youAlreadyHaveAnAccountPassword')}</p>
              <label>
                {tr('common.password')}
                <input name="password" type="password" required autoComplete="current-password" />
              </label>
              <button className="primary" type="submit" disabled={busy}>
                {busy ? tr('auth.signingIn') : tr('auth.acceptInvitation')}
              </button>
            </>
          )}
          {!me && !view.passwordHere && (
            <>
              <p>{tr('auth.youAlreadyHaveAnAccountSign')}</p>
              <a href={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}>
                {tr('auth.signIn')}
              </a>
            </>
          )}
          {me && !sameAccount && (
            <>
              <p className="error">
                {tr('auth.thisInvitationIsForEmailSign', { email: view.email })}
              </p>
              <button type="button" onClick={() => void logout()}>
                {tr('common.signOut')}
              </button>
            </>
          )}
          {sameAccount && (
            <button className="primary" type="submit" disabled={busy}>
              {tr('auth.acceptInvitation')}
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
            {tr('auth.thisInvitationIsForEmailSign', { email: view.email })}{' '}
            <button type="button" onClick={() => void logout()}>
              {tr('common.signOut')}
            </button>
          </p>
        )}
        <label>
          {tr('auth.yourName')}
          <input name="name" required maxLength={80} autoComplete="name" />
        </label>
        <label>
          {tr('auth.createAPassword')}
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
        <button className="primary" type="submit" disabled={busy || !!me}>
          {busy ? tr('auth.signingIn') : tr('auth.acceptInvitation')}
        </button>
      </form>
    </main>
  );
}

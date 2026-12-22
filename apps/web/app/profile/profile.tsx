'use client';

import { Switch } from '@superbaileys/ui';
import { useState } from 'react';
import { api } from '../../lib/client';
import type { Locale } from '../../lib/i18n/locale';
import type { Me } from '../../lib/types';
import { TopBar } from '../chrome';
import { useT } from '../i18n';
import { ErrorLine, Hint, useRunner } from '../ui';
import { Avatar } from '../visual';

/** "Meu perfil" (05-accounts criterion 31). */
export function Profile({ me: initial }: { me: Me }) {
  const tr = useT();
  const [me, setMe] = useState(initial);
  const [done, setDone] = useState<string | null>(null);
  const nameRun = useRunner();
  const passRun = useRunner();
  const signRun = useRunner();
  const localeRun = useRunner();
  const prefs = me.preferences;
  const [signature, setSignature] = useState(prefs?.signature ?? '');

  // 57-inbox-replies criteria 10, 14
  async function saveSignature(body: { signMessages?: boolean; signature?: string | null }) {
    if (signRun.busy) return;
    setDone(null);
    const r = await signRun.run(() => api<Me>('/me/preferences', { method: 'PATCH', body }));
    if (!r) return;
    setMe(r);
    setSignature(r.preferences?.signature ?? '');
    setDone(tr('profile.signatureSaved'));
  }

  // 65-i18n-web criterion 3: the page is drawn again, so the server's part follows the choice too
  async function saveLocale(locale: Locale | null) {
    setDone(null);
    const r = await localeRun.run(() =>
      api<Me>('/me/preferences', { method: 'PATCH', body: { locale } }),
    );
    if (r) window.location.reload();
  }

  async function saveName(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setDone(null);
    const name = String(new FormData(e.currentTarget).get('name') ?? '');
    const r = await nameRun.run(() => api<Me>('/me', { method: 'PATCH', body: { name } }));
    if (r) {
      setMe(r);
      setDone(tr('profile.nameSaved'));
    }
  }

  async function savePassword(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setDone(null);
    const form = e.currentTarget;
    const f = new FormData(form);
    const ok = await passRun.run(async () => {
      await api('/me/password', {
        method: 'POST',
        body: {
          currentPassword: String(f.get('currentPassword') ?? ''),
          newPassword: String(f.get('newPassword') ?? ''),
        },
      });
      return true;
    });
    if (ok) {
      form.reset();
      setDone(tr('profile.passwordChangedYourOtherSessionsWere'));
    }
  }

  return (
    <div className="app">
      <TopBar me={me} current="profile" />
      <main className="page profile">
        <div className="identity">
          <Avatar name={me.user.name} />
          <div>
            <h1>{tr('profile.myProfile')}</h1>
            <p className="muted">{me.user.email}</p>
          </div>
        </div>
        {done && (
          <p className="ok" role="status">
            {done}
          </p>
        )}
        <h2>{tr('profile.identity')}</h2>
        <form className="inline" onSubmit={saveName}>
          <label>
            {tr('profile.displayName')}
            <input name="name" defaultValue={me.user.name} required maxLength={80} />
          </label>
          <button type="submit" className="primary" disabled={nameRun.busy}>
            {tr('profile.saveName')}
          </button>
        </form>
        <ErrorLine error={nameRun.error} />
        <h2>{tr('profile.language')}</h2>
        <select
          className="profile-language"
          aria-label={tr('profile.language')}
          aria-describedby="language-help"
          value={prefs?.locale ?? ''}
          disabled={localeRun.busy}
          onChange={(e) => void saveLocale((e.target.value || null) as Locale | null)}
        >
          <option value="">{tr('profile.automatic')}</option>
          <option value="en" lang="en">
            {tr('profile.english')}
          </option>
          <option value="pt-BR" lang="pt-BR">
            {tr('profile.portuguese')}
          </option>
        </select>
        <Hint id="language-help">{tr('profile.automaticFollowsYourBrowser')}</Hint>
        <ErrorLine error={localeRun.error} />
        <h2>{tr('profile.signature')}</h2>
        <Switch
          label={tr('profile.signMyMessages')}
          description={tr('profile.theCustomerSeesWhoIsAnswering')}
          checked={!!prefs?.signMessages}
          busy={signRun.busy}
          onChange={(on) => void saveSignature({ signMessages: on })}
        />
        {prefs?.signMessages && (
          <>
            <form
              className="inline"
              onSubmit={(e) => {
                e.preventDefault();
                void saveSignature({ signature: signature.trim() || null });
              }}
            >
              <label>
                {tr('profile.howToSign')}
                <input
                  name="signature"
                  value={signature}
                  maxLength={40}
                  placeholder={me.user.name}
                  onChange={(e) => setSignature(e.target.value)}
                />
              </label>
              <button type="submit" className="primary" disabled={signRun.busy}>
                {tr('profile.saveSignature')}
              </button>
            </form>
            <figure className="signature-preview" aria-label={tr('profile.howTheCustomerReadsIt')}>
              <strong>{signature.trim() || me.user.name}:</strong>
              <br />

              {tr('profile.helloHowCanIHelp')}
            </figure>
          </>
        )}
        <ErrorLine error={signRun.error} />
        <h2>{tr('common.password')}</h2>
        <form className="inline hinted" onSubmit={savePassword}>
          <label>
            {tr('profile.currentPassword')}
            <input
              name="currentPassword"
              type="password"
              required
              autoComplete="current-password"
            />
          </label>
          <label>
            {tr('profile.newPassword')}
            <input
              name="newPassword"
              type="password"
              required
              minLength={12}
              autoComplete="new-password"
              aria-describedby="password-help"
            />
            <Hint id="password-help">{tr('profile.atLeast12Characters')}</Hint>
          </label>
          <button type="submit" className="primary" disabled={passRun.busy}>
            {tr('profile.changePassword')}
          </button>
        </form>
        <ErrorLine error={passRun.error} />
      </main>
    </div>
  );
}

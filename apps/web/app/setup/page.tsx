'use client';

import { Bone, Skeleton } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import { type Mode, setupNameLabel } from '../../lib/mode';
import { currencyOptions } from '../../lib/money';
import { BrandMark } from '../brand';
import { rich, useT } from '../i18n';
import { ModeCards } from '../mode-cards';
import { FieldBones, ModeBones } from '../skeletons';
import { ErrorLine, Hint, useRunner } from '../ui';

/**
 * First install (05-accounts criteria 1, 2, 8): creates the super-admin with the log's code, and
 * with it the installation's agency and company (45-default-org criteria 1, 4), in the
 * operation mode and the currency they pick (91-operation-mode criterion 7, 103-platform-currency 2).
 */
export default function SetupPage() {
  const tr = useT();
  const [needed, setNeeded] = useState<boolean | null>(null);
  const [mode, setMode] = useState<Mode | null>(null);
  // organizations made by the command line before the setup fit only the mode for several
  const [several, setSeveral] = useState(false);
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
          mode,
          currency: String(f.get('currency') ?? ''),
        },
      }).catch((err: unknown) => {
        if (err instanceof ApiError && err.code === 'mode_too_small') setSeveral(true);
        throw err;
      }),
    );
    // 45-default-org criterion 4: the super-admin can work right away
    if (ok) window.location.href = '/';
  }

  if (!needed)
    return (
      <main className="login">
        <Skeleton>
          <form className="setup">
            <BrandMark size="login" />
            <h1>
              <Bone w="60%" />
            </h1>
            <p className="muted">
              <Bone w="95%" />
              <Bone w="40%" />
            </p>
            <ModeBones />
            <div className="setup-fields">
              <FieldBones n={6} />
            </div>
            <Bone kind="button" w="100%" />
          </form>
        </Skeleton>
      </main>
    );
  return (
    <main className="login">
      <form className="setup" onSubmit={submit}>
        <BrandMark size="login" />
        <h1>{tr('auth.firstInstallation')}</h1>
        <p className="muted">
          {rich(tr, 'auth.createTheSuperAdminAccountOf', {}, { code: (c) => <code>{c}</code> })}
        </p>
        <ModeCards
          legend={tr('mode.howWillYouUse')}
          several={several}
          value={mode}
          onChange={setMode}
        />
        <div className="setup-fields">
          <label>
            {setupNameLabel(tr, mode)}
            <input
              name="companyName"
              required
              maxLength={80}
              autoComplete="organization"
              aria-describedby={mode === 'individual' ? 'name-help' : undefined}
            />
            {mode === 'individual' && <Hint id="name-help">{tr('mode.itCanBeYourName')}</Hint>}
          </label>
          <label>
            {tr('currency.currency')}
            <select name="currency" defaultValue={tr.locale === 'pt-BR' ? 'BRL' : 'USD'}>
              {currencyOptions(tr).map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            {tr('auth.installationCode')}
            <input name="code" required autoComplete="off" />
          </label>
          <label>
            {tr('auth.yourName')}
            <input name="name" required maxLength={80} />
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
        </div>
        <ErrorLine error={error} />
        <button className="primary" type="submit" disabled={busy}>
          {busy ? tr('auth.creating') : tr('auth.createSuperAdmin')}
        </button>
      </form>
    </main>
  );
}

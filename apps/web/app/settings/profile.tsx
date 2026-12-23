'use client';

import { Card, Fields, Switch, useToast } from '@superbaileys/ui';
import { useRef, useState } from 'react';
import { botOnResolveLabels } from '../../lib/bots';
import { canWork } from '../../lib/brand';
import { api } from '../../lib/client';
import type { BotOnResolve, Me } from '../../lib/types';
import { useT } from '../i18n';
import { ErrorLine, Hint, useRunner } from '../ui';
import { useSettings } from './parts';

// My profile (05-accounts criterion 31; 82-settings-page criterion 17).

/** The person's name and the language of the panel. */
export function Details() {
  const tr = useT();
  const { me, setMe } = useSettings();
  const setNotice = useToast('success');
  const { error, busy, run } = useRunner();
  const saved = me.preferences?.locale ?? '';

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setNotice(null);
    const f = new FormData(e.currentTarget);
    const name = String(f.get('name') ?? '');
    const locale = String(f.get('locale') ?? '');
    const r = await run(async () => {
      const named = await api<Me>('/me', { method: 'PATCH', body: { name } });
      if (locale === saved) return named;
      await api<Me>('/me/preferences', { method: 'PATCH', body: { locale: locale || null } });
      return null;
    });
    // 65-i18n-web criterion 3: the page is drawn again, so the server's part follows the choice too
    if (r === undefined) return;
    setNotice(tr('common.saved'));
    if (r === null) window.location.reload();
    else setMe(r);
  }

  return (
    <>
      <form className="ui-card" onSubmit={save} aria-label={tr('settings.details')}>
        <Fields>
          <label>
            {tr('profile.displayName')}
            <input name="name" defaultValue={me.user.name} required maxLength={80} />
          </label>
          <label>
            {tr('profile.language')}
            <select name="locale" defaultValue={saved} aria-describedby="language-help">
              <option value="">{tr('profile.automatic')}</option>
              <option value="en" lang="en">
                {tr('profile.english')}
              </option>
              <option value="pt-BR" lang="pt-BR">
                {tr('profile.portuguese')}
              </option>
            </select>
            <Hint id="language-help">{tr('profile.automaticFollowsYourBrowser')}</Hint>
          </label>
          <div className="field">
            <span className="field-label">{tr('common.email')}</span>
            <p className="muted">{me.user.email}</p>
          </div>
        </Fields>
        <ErrorLine error={error} />
        <div className="row-actions">
          <button type="submit" className="primary" disabled={busy}>
            {busy ? tr('common.saving') : tr('common.save')}
          </button>
        </div>
      </form>
      {canWork(me) && me.preferences?.onboarding && (
        <Card
          title={tr('onboarding.tourOfThePanel')}
          description={tr('onboarding.seeWhereEverythingIs')}
          actions={
            <a className="button" href="/?tour=1">
              {tr('onboarding.takeTheTourAgain')}
            </a>
          }
        />
      )}
    </>
  );
}

/** What the person chose for every conversation they answer (113-read-in-profile). */
export function Conversations() {
  return (
    <>
      <Preferences />
      <Signature />
    </>
  );
}

type Choice = { markReadOnWhatsApp?: boolean; botOnResolve?: BotOnResolve };

/** Read receipts (AD-027) and the bot after resolving (AD-033): each control saves at once. */
function Preferences() {
  const tr = useT();
  const { me, setMe } = useSettings();
  const setNotice = useToast('success');
  const { busy, run } = useRunner('toast');
  // what is being saved shows at once, and goes back if the api refuses it
  const [saving, setSaving] = useState<Choice | null>(null);
  const now = { markReadOnWhatsApp: false, botOnResolve: 'ask', ...me.preferences, ...saving };

  // one save at a time, in order: a list moved fast with the arrows ends on the last choice
  const queue = useRef({ last: Promise.resolve(), waiting: 0 });
  function save(choice: Choice) {
    setSaving((s) => ({ ...s, ...choice }));
    queue.current.waiting += 1;
    queue.current.last = queue.current.last.then(() => send(choice));
  }
  async function send(choice: Choice) {
    setNotice(null);
    const r = await run(() => api<Me>('/me/preferences', { method: 'PATCH', body: choice }));
    queue.current.waiting -= 1;
    if (queue.current.waiting === 0) setSaving(null);
    if (!r) return;
    setMe(r);
    setNotice(tr('common.saved'));
  }

  return (
    <>
      <div className="ui-card">
        <Switch
          label={tr('profile.markMessagesAsRead')}
          description={tr('profile.theTicksTurnBlue')}
          checked={now.markReadOnWhatsApp}
          busy={busy}
          onChange={(on) => save({ markReadOnWhatsApp: on })}
        />
      </div>
      <div className="ui-card">
        <Fields>
          <label>
            {tr('profile.botAfterIResolve')}
            <select
              value={now.botOnResolve}
              aria-describedby="bot-after-help"
              onChange={(e) => save({ botOnResolve: e.target.value as BotOnResolve })}
            >
              {Object.entries(botOnResolveLabels(tr)).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <Hint id="bot-after-help">{tr('profile.whetherTheBotAnswers')}</Hint>
          </label>
        </Fields>
      </div>
    </>
  );
}

/** How the person signs messages (57-inbox-replies criteria 10, 14). */
function Signature() {
  const tr = useT();
  const { me, setMe } = useSettings();
  const prefs = me.preferences;
  const [signature, setSignature] = useState(prefs?.signature ?? '');
  const setNotice = useToast('success');
  const { error, busy, run } = useRunner();

  async function save(body: { signMessages?: boolean; signature?: string | null }) {
    if (busy) return;
    setNotice(null);
    const r = await run(() => api<Me>('/me/preferences', { method: 'PATCH', body }));
    if (!r) return;
    setMe(r);
    // the switch saves alone: a name being typed stays
    if (body.signature !== undefined) setSignature(r.preferences?.signature ?? '');
    setNotice(tr('profile.signatureSaved'));
  }

  return (
    <section className="ui-card" aria-label={tr('settings.signature')}>
      <Switch
        label={tr('profile.signMyMessages')}
        description={tr('profile.theCustomerSeesWhoIsAnswering')}
        checked={!!prefs?.signMessages}
        busy={busy}
        onChange={(on) => void save({ signMessages: on })}
      />
      {prefs?.signMessages && (
        <form
          className="settings-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save({ signature: signature.trim() || null });
          }}
        >
          <Fields>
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
            <figure className="signature-preview" aria-label={tr('profile.howTheCustomerReadsIt')}>
              <strong>{signature.trim() || me.user.name}:</strong>
              <br />
              {tr('profile.helloHowCanIHelp')}
            </figure>
          </Fields>
          <div className="row-actions">
            <button type="submit" className="primary" disabled={busy}>
              {tr('common.save')}
            </button>
          </div>
        </form>
      )}
      <ErrorLine error={error} />
    </section>
  );
}

export function Password() {
  const tr = useT();
  const setNotice = useToast('success');
  const { error, busy, run } = useRunner();

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setNotice(null);
    const form = e.currentTarget;
    const f = new FormData(form);
    const ok = await run(async () => {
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
      setNotice(tr('profile.passwordChangedYourOtherSessionsWere'));
    }
  }

  return (
    <form className="ui-card" onSubmit={save} aria-label={tr('common.password')}>
      <Fields>
        <label>
          {tr('profile.currentPassword')}
          <input name="currentPassword" type="password" required autoComplete="current-password" />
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
      </Fields>
      <ErrorLine error={error} />
      <div className="row-actions">
        <button type="submit" className="primary" disabled={busy}>
          {tr('profile.changePassword')}
        </button>
      </div>
    </form>
  );
}

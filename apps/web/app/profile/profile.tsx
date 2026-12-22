'use client';

import { Switch } from '@superbaileys/ui';
import { useState } from 'react';
import { api } from '../../lib/client';
import type { Me } from '../../lib/types';
import { TopBar } from '../chrome';
import { ErrorLine, useRunner } from '../ui';
import { Avatar } from '../visual';

/** "Meu perfil" (05-accounts criterion 31). */
export function Profile({ me: initial }: { me: Me }) {
  const [me, setMe] = useState(initial);
  const [done, setDone] = useState<string | null>(null);
  const nameRun = useRunner();
  const passRun = useRunner();
  const signRun = useRunner();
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
    setDone('Assinatura salva.');
  }

  async function saveName(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setDone(null);
    const name = String(new FormData(e.currentTarget).get('name') ?? '');
    const r = await nameRun.run(() => api<Me>('/me', { method: 'PATCH', body: { name } }));
    if (r) {
      setMe(r);
      setDone('Nome salvo.');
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
      setDone('Senha alterada. Suas outras sessões foram encerradas.');
    }
  }

  return (
    <div className="app">
      <TopBar me={me} current="profile" />
      <main className="page profile">
        <div className="identity">
          <Avatar name={me.user.name} />
          <div>
            <h1>Meu perfil</h1>
            <p className="muted">{me.user.email}</p>
          </div>
        </div>
        {done && (
          <p className="ok" role="status">
            {done}
          </p>
        )}
        <h2>Identidade</h2>
        <form className="inline" onSubmit={saveName}>
          <label>
            Nome de exibição
            <input name="name" defaultValue={me.user.name} required maxLength={80} />
          </label>
          <button type="submit" className="primary" disabled={nameRun.busy}>
            Salvar nome
          </button>
        </form>
        <ErrorLine error={nameRun.error} />
        <h2>Assinatura</h2>
        <Switch
          label="Assinar minhas mensagens"
          description="O cliente vê quem está atendendo."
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
                Como assinar
                <input
                  name="signature"
                  value={signature}
                  maxLength={40}
                  placeholder={me.user.name}
                  onChange={(e) => setSignature(e.target.value)}
                />
              </label>
              <button type="submit" className="primary" disabled={signRun.busy}>
                Salvar assinatura
              </button>
            </form>
            <figure className="signature-preview" aria-label="Como o cliente lê">
              <strong>{signature.trim() || me.user.name}:</strong>
              <br />
              Olá! Como posso ajudar?
            </figure>
          </>
        )}
        <ErrorLine error={signRun.error} />
        <h2>Senha</h2>
        <form className="inline" onSubmit={savePassword}>
          <label>
            Senha atual
            <input
              name="currentPassword"
              type="password"
              required
              autoComplete="current-password"
            />
          </label>
          <label>
            Nova senha (mínimo 12 caracteres)
            <input
              name="newPassword"
              type="password"
              required
              minLength={12}
              autoComplete="new-password"
            />
          </label>
          <button type="submit" className="primary" disabled={passRun.busy}>
            Alterar senha
          </button>
        </form>
        <ErrorLine error={passRun.error} />
      </main>
    </div>
  );
}

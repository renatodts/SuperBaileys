'use client';

import { useState } from 'react';
import { accountErrorText } from '../lib/accounts';
import { ApiError, api } from '../lib/client';
import type { Me } from '../lib/types';

/** Criterion 7: someone with no agency or company left. */
export function NoAccess({ me }: { me: Me }) {
  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    window.location.href = '/login';
  }
  return (
    <main className="login">
      <form onSubmit={(e) => e.preventDefault()}>
        <h1>Olá, {me.user.name}</h1>
        <p>
          Você ainda não tem acesso a nenhuma empresa. Peça um convite ao responsável pela sua
          agência.
        </p>
        <button type="button" onClick={() => void logout()}>
          Sair
        </button>
      </form>
    </main>
  );
}

/** A link shown once, with "Copiar link" (criteria 5, 19, 30). */
export function OnceLink({
  url,
  note,
  onClose,
}: {
  url: string;
  note: string;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="once" role="status">
      <code>{url}</code>
      <p className="muted">{note}</p>
      <div className="row-actions">
        <button type="button" className="primary" onClick={() => void copy()}>
          {copied ? 'Copiado' : 'Copiar link'}
        </button>
        <button type="button" onClick={onClose}>
          Fechar
        </button>
      </div>
    </div>
  );
}

/** A button that asks before a destructive action (criteria 10, 18, 24). */
export function ConfirmButton({
  label,
  question,
  confirmLabel,
  onConfirm,
}: {
  label: string;
  question: string;
  confirmLabel?: string;
  onConfirm: () => Promise<void> | void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        {label}
      </button>
      {open && (
        <div className="modal-backdrop">
          <div className="modal" role="dialog" aria-modal="true" aria-label={label}>
            <p>{question}</p>
            <div className="row-actions">
              <button
                type="button"
                className="primary"
                onClick={() => {
                  setOpen(false);
                  void onConfirm();
                }}
              >
                {confirmLabel ?? label}
              </button>
              <button type="button" onClick={() => setOpen(false)}>
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** Runs an api call, turning its error into the screen's message. */
export function useRunner() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setError(null);
    setBusy(true);
    try {
      return await fn();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? accountErrorText(err.code, err.body)
          : accountErrorText(undefined),
      );
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { error, setError, busy, run };
}

export function ErrorLine({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p className="error" role="alert">
      {error}
    </p>
  );
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { id: T; label: string }[];
  value: T;
  onChange: (t: T) => void;
}) {
  return (
    <div className="tabs">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          aria-pressed={value === t.id}
          onClick={() => onChange(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

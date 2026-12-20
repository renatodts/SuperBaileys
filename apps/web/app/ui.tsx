'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';
import { accountErrorText } from '../lib/accounts';
import { DOMAIN_LINK_LABEL } from '../lib/brand';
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
  altUrl,
}: {
  url: string;
  note: string;
  onClose: () => void;
  /** The same link on the agency's own domain (06-white-label criteria 20, 24). */
  altUrl?: string | null;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(value);
    } catch {
      setCopied(null);
    }
  }
  return (
    <div className="once" role="status">
      <code>{url}</code>
      {altUrl && (
        <>
          <p className="muted">{DOMAIN_LINK_LABEL}</p>
          <code>{altUrl}</code>
        </>
      )}
      <p className="muted">{note}</p>
      <div className="row-actions">
        <button type="button" className="primary" onClick={() => void copy(url)}>
          {copied === url ? 'Copiado' : 'Copiar link'}
        </button>
        {altUrl && (
          <button type="button" onClick={() => void copy(altUrl)}>
            {copied === altUrl ? 'Copiado' : 'Copiar link do domínio'}
          </button>
        )}
        <button type="button" onClick={onClose}>
          Fechar
        </button>
      </div>
    </div>
  );
}

export function Modal({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    // Avoid focusing a destructive action or the first transfer target on open.
    dialog?.focus();
    return () => dialog?.close();
  }, []);
  return (
    <dialog className="modal" ref={ref} aria-label={label} onCancel={onClose}>
      {children}
    </dialog>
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
        <Modal label={label} onClose={() => setOpen(false)}>
          <h2>{label}</h2>
          <p>{question}</p>
          <div className="row-actions">
            <button
              type="button"
              className="danger"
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
        </Modal>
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

'use client';

import { Menu, Modal, skeletonsNavigated, useToast } from '@superbaileys/ui';
import { type ReactNode, useEffect, useInsertionEffect, useRef, useState } from 'react';
import { accountErrorText } from '../lib/accounts';
import { domainLinkLabel } from '../lib/brand';
import { clearSessions } from '../lib/builder';
import { ApiError, api } from '../lib/client';
import { WORKSPACES_HREF } from '../lib/mode';
import type { Me } from '../lib/types';
import { useT } from './i18n';
import { PoweredBy } from './powered-by';
import { Icon, type IconName } from './visual';

/** Criterion 7: someone with no workspace left. */
export function NoAccess({ me }: { me: Me }) {
  const tr = useT();
  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    clearSessions(window.sessionStorage);
    window.location.href = '/login';
  }
  return (
    <main className="login">
      <form onSubmit={(e) => e.preventDefault()}>
        <h1>{tr('shell.helloUser', { user: me.user.name })}</h1>
        <p>{tr('shell.youDontHaveAccessToAny')}</p>
        <button type="button" onClick={() => void logout()}>
          {tr('common.signOut')}
        </button>
      </form>
      <PoweredBy />
    </main>
  );
}

/** What a page of a workspace shows to who has none (`lacksWorkspace`); only a super-admin gets there. */
export function NoWorkspace() {
  const tr = useT();
  return (
    <EmptyState
      icon="workspace"
      title={tr('team.noActiveWorkspace')}
      text={tr('team.createOrUnarchiveAWorkspace')}
    >
      <a className="button primary" href={WORKSPACES_HREF}>
        {tr('team.goToWorkspaces')}
      </a>
    </EmptyState>
  );
}

/** A list with nothing in it (95-ux-review criterion 8): what it is, one line, and what to do. */
export function EmptyState({
  icon = 'box',
  title,
  text,
  children,
}: {
  icon?: IconName;
  title: string;
  text?: ReactNode;
  /** The one action, when there is one. */
  children?: ReactNode;
}) {
  return (
    <div className="empty empty-state" role="status">
      <span className="empty-icon">
        <Icon name={icon} size={24} />
      </span>
      <strong>{title}</strong>
      {text && <p>{text}</p>}
      {children}
    </div>
  );
}

/**
 * Copies a value and says so in itself for two seconds, always as wide as the longer of its two words
 * (106-toasts); what could not be copied is said in a toast.
 */
export function CopyButton({
  value,
  label,
  className,
  name,
  waiting,
  failed,
}: {
  value: string;
  label: string;
  /** Its accessible name, where several on screen have the same label. */
  name?: string;
  className?: string | undefined;
  /** What it copies is changing: it keeps the focus, and does nothing. */
  waiting?: boolean;
  /** What to say when it could not be copied, where the value can also be selected by hand. */
  failed?: string;
}) {
  const tr = useT();
  const [copied, setCopied] = useState(false);
  const refuse = useToast('error');
  useEffect(() => {
    if (!copied) return;
    const later = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(later);
  }, [copied]);
  return (
    <button
      type="button"
      className={`copy-button${className ? ` ${className}` : ''}`}
      aria-live="polite"
      aria-label={name && (copied ? tr('common.copied') : name)}
      aria-disabled={waiting || undefined}
      onClick={async () => {
        if (waiting) return;
        refuse(null);
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
        } catch {
          refuse(failed ?? tr('chat.couldntCopy'));
        }
      }}
    >
      <span aria-hidden={copied}>{label}</span>
      <span aria-hidden={!copied}>{tr('common.copied')}</span>
    </button>
  );
}

/** A link shown once, with "Copy link" (criteria 5, 19, 30). */
export function OnceLink({
  url,
  title,
  note,
  onClose,
  altUrl,
}: {
  url: string;
  title?: string;
  note: string;
  onClose: () => void;
  /** The same link on the workspace's own domain (06-white-label criteria 20, 24). */
  altUrl?: string | null;
}) {
  const tr = useT();
  return (
    <div className="once" role="status">
      {title && <strong>{title}</strong>}
      <code>{url}</code>
      {altUrl && (
        <>
          <p className="muted">{domainLinkLabel(tr)}</p>
          <code>{altUrl}</code>
        </>
      )}
      <p className="muted">{note}</p>
      <div className="row-actions">
        <CopyButton className="primary" value={url} label={tr('shell.copyLink')} />
        {altUrl && <CopyButton value={altUrl} label={tr('shell.copyDomainLink')} />}
        <button type="button" onClick={onClose}>
          {tr('common.close')}
        </button>
      </div>
    </div>
  );
}

/** `Modal` lives in `@superbaileys/ui` since 41-base-components (AD-057); re-exported for the screens. */
export { Modal };

/** Asks before a destructive action (criteria 10, 18, 24). */
export function ConfirmDialog({
  label,
  question,
  confirmLabel,
  onConfirm,
  onClose,
}: {
  label: string;
  question: string;
  confirmLabel?: string;
  onConfirm: () => Promise<void> | void;
  onClose: () => void;
}) {
  const tr = useT();
  return (
    <Modal label={label} size="small" onClose={onClose}>
      <h2>{label}</h2>
      <p>{question}</p>
      <div className="row-actions">
        <button
          type="button"
          className="danger"
          onClick={() => {
            onClose();
            void onConfirm();
          }}
        >
          {confirmLabel ?? label}
        </button>
        <button type="button" onClick={onClose}>
          {tr('common.cancel')}
        </button>
      </div>
    </Modal>
  );
}

export interface MoreItem {
  id: string;
  label: string;
  disabled?: boolean;
  /** Removes or undoes something: red, with the bin unless it has its own icon; the last one. */
  danger?: boolean;
  icon?: ReactNode;
  /** The keys that do the same. */
  hint?: ReactNode;
  /** An option that is on or off. */
  checked?: boolean;
  /** Runs at once, or after the answer when there is a `question`. */
  onSelect: () => Promise<void> | void;
  question?: string;
  confirmLabel?: string;
}

/** "More options" of one item (ui-guidelines Components 8): what is seldom used, and removing it. */
export function MoreMenu({
  name,
  items,
}: {
  /** The item, for a screen reader. */ name: string;
  items: MoreItem[];
}) {
  const tr = useT();
  const [asking, setAsking] = useState<string | null>(null);
  const asked = items.find((i) => i.id === asking);
  if (items.length === 0) return null;
  return (
    <>
      <Menu
        label={tr('common.moreOptionsOf', { name })}
        items={items.map((i) => ({
          id: i.id,
          label: i.label,
          disabled: i.disabled,
          danger: i.danger,
          hint: i.hint,
          checked: i.checked,
          icon: i.icon ?? (i.danger ? <Icon name="trash" size={16} /> : undefined),
          onSelect: () => (i.question ? setAsking(i.id) : void i.onSelect()),
        }))}
      />
      {asked?.question && (
        <ConfirmDialog
          label={asked.label}
          question={asked.question}
          confirmLabel={asked.confirmLabel}
          onConfirm={asked.onSelect}
          onClose={() => setAsking(null)}
        />
      )}
    </>
  );
}

/** The line between two groups of actions in one row; decoration only. */
export function Sep() {
  return <span className="action-sep" aria-hidden="true" />;
}

/** A button that asks first. */
export function ConfirmButton({
  className,
  name,
  ...ask
}: {
  label: string;
  question: string;
  confirmLabel?: string;
  onConfirm: () => Promise<void> | void;
  className?: string;
  /** What a screen reader says, when the label alone does not tell which item it is of. */
  name?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" aria-label={name} className={className} onClick={() => setOpen(true)}>
        {ask.label}
      </button>
      {open && <ConfirmDialog {...ask} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * Runs an api call, turning its error into the screen's message: beside the form it is of (`ErrorLine`),
 * or, for an action with no form (`'toast'`), in a toast.
 */
export function useRunner(place: 'form' | 'toast' = 'form') {
  const tr = useT();
  const [error, setLine] = useState<string | null>(null);
  const setToast = useToast('error');
  const setError = place === 'toast' ? setToast : setLine;
  const [busy, setBusy] = useState(false);
  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setError(null);
    setBusy(true);
    try {
      return await fn();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? accountErrorText(tr, err.code, err.body)
          : accountErrorText(tr, undefined),
      );
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { error, setError, busy, run };
}

/**
 * What helps to fill a field, under it: the field points here with `aria-describedby`, which reads it
 * even though it is hidden; hidden, it stays out of the name of the label it sits in.
 */
export function Hint({ id, children }: { id: string; children: ReactNode }) {
  return (
    <small id={id} className="muted" aria-hidden="true">
      {children}
    </small>
  );
}

/** "Showing 1-25 of 132", with Previous and Next when there is more than one page. */
export function Pager({
  data,
  current = data.page,
  onPage,
}: {
  data: { page: number; pageSize: number; total: number };
  /** The page asked for, when it may be ahead of the one on screen. */
  current?: number;
  onPage: (page: number) => void;
}) {
  const tr = useT();
  const { page, pageSize, total } = data;
  const from = total > 0 ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(total, page * pageSize);
  return (
    <div className="pager">
      <span className="muted">{tr('contacts.showingFromToOfTotal', { from, to, total })}</span>
      {total > pageSize && (
        <span className="row-actions">
          <button type="button" disabled={current <= 1} onClick={() => onPage(current - 1)}>
            {tr('contacts.previous')}
          </button>
          <button type="button" disabled={to >= total} onClick={() => onPage(current + 1)}>
            {tr('contacts.next')}
          </button>
        </span>
      )}
    </div>
  );
}

export function ErrorLine({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p className="error" role="alert">
      {error}
    </p>
  );
}

/** The tabs of a page. A filter that looks like tabs is not one: what it loads is never held (AD-119). */
export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { id: T; label: string }[];
  value: T;
  onChange: (t: T) => void;
}) {
  const shown = useRef(value);
  // before the skeletons of the new tab, whoever changed it
  useInsertionEffect(() => {
    if (shown.current === value) return;
    shown.current = value;
    skeletonsNavigated('tab');
  }, [value]);
  // on a phone the row scrolls: the open tab may be out of sight
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const at = row.current;
    const open = at?.querySelector<HTMLElement>(`[data-tab="${value}"]`);
    if (!at || !open) return;
    const by = open.getBoundingClientRect();
    const box = at.getBoundingClientRect();
    if (by.left < box.left || by.right > box.right)
      at.scrollLeft += by.left - box.left - (box.width - by.width) / 2;
  }, [value]);
  return (
    <div className="tabs" ref={row}>
      {tabs.map((t) => (
        <button
          key={t.id}
          data-tab={t.id}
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

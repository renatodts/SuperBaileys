'use client';

import { Card, SidePanel, Switch } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import {
  inviteLink,
  onceNote,
  parseLimitInput,
  resetLink,
  resetNote,
  rolesText,
  slugify,
} from '../../lib/accounts';
import { domainLink } from '../../lib/brand';
import { api } from '../../lib/client';
import type { Translate } from '../../lib/i18n';
import { useT } from '../i18n';
import { ConfirmButton, ErrorLine, Modal, useRunner } from '../ui';
import { AddButton, Rows, useNotice, useSettings } from './parts';

type Limits = { companies?: number; numbers?: number; users?: number };
interface Agency {
  id: string;
  name: string;
  slug: string;
  status: 'active' | 'blocked';
  limits: Limits;
  usage: { companies: number; numbers: number; users: number };
  domain: string | null;
  isDefault: boolean;
}
interface FoundUser {
  id: string;
  name: string;
  email: string;
  isSuperAdmin: boolean;
  agencies: { id: string; name: string; roles: string[] }[];
}

const limitFields = (tr: Translate) =>
  [
    ['companies', tr('admin.companies')],
    ['numbers', tr('common.numbers')],
    ['users', tr('admin.users')],
  ] as const;

/** Reads the three limit inputs of a form; null when one is not a whole number. */
function limitsFrom(tr: Translate, f: FormData): Record<string, number | null> | null {
  const out: Record<string, number | null> = {};
  for (const [k] of limitFields(tr)) {
    const v = parseLimitInput(String(f.get(k) ?? ''));
    if (v === 'invalid') return null;
    out[k] = v;
  }
  return out;
}

function LimitInputs({ limits }: { limits?: Limits }) {
  const tr = useT();
  return (
    <>
      {limitFields(tr).map(([k, label]) => (
        <label key={k}>
          {label}
          <input
            name={k}
            placeholder={tr('admin.noLimit')}
            inputMode="numeric"
            pattern="[0-9]*"
            size={6}
            defaultValue={limits?.[k] ?? ''}
          />
        </label>
      ))}
    </>
  );
}

/** "3 companies · 2 of 5 numbers · 12 people" */
function usageLine(tr: Translate, a: Agency): string {
  const part = (n: number, max: number | undefined, text: (n: string) => string) =>
    text(max === undefined ? String(n) : tr('settings.nOfMax', { n, max }));
  return [
    a.isDefault ? tr('common.primary') : '',
    part(a.usage.companies, a.limits.companies, (n) =>
      tr('settings.usedCompanies', { n, count: a.limits.companies ?? a.usage.companies }),
    ),
    part(a.usage.numbers, a.limits.numbers, (n) =>
      tr('settings.usedNumbers', { n, count: a.limits.numbers ?? a.usage.numbers }),
    ),
    part(a.usage.users, a.limits.users, (n) =>
      tr('settings.usedPeople', { n, count: a.limits.users ?? a.usage.users }),
    ),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Platform › Agencies (05-accounts criteria 4, 5, 9-11; 79-settings-page criterion 16). */
export function Agencies() {
  const tr = useT();
  const { showLink } = useSettings();
  const [list, setList] = useState<Agency[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useNotice();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setList(await api<Agency[]>('/admin/agencies'));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const current = list?.find((a) => a.id === editing) ?? null;
  const invited = (url: string, alt: string | null) => showLink({ url, alt, note: onceNote(tr) });

  return (
    <div className="side-panel-host">
      <div>
        <AddButton
          label={tr('admin.newAgency')}
          onClick={() => {
            setNotice(null);
            setAdding(true);
          }}
        />
        {notice}
        <Rows
          label={tr('settings.agencies')}
          head={[tr('common.agency'), tr('common.status')]}
          empty={tr('admin.noAgenciesYet')}
          failed={failed && tr('admin.couldntLoadTheAgencies')}
          onRetry={() => void load()}
          items={
            list &&
            list.map((a) => ({
              id: a.id,
              name: a.name,
              sub: usageLine(tr, a),
              state: <StatusBadge status={a.status} />,
              open: {
                label: tr('admin.editA', { a: a.name }),
                expanded: editing === a.id,
                onOpen: () => setEditing(editing === a.id ? null : a.id),
              },
            }))
          }
        />
      </div>
      <SidePanel
        open={current !== null}
        onClose={() => setEditing(null)}
        title={current?.name ?? tr('common.agency')}
        label={current ? tr('admin.editA', { a: current.name }) : tr('admin.editAgency')}
      >
        {current && (
          <EditAgency
            key={current.id}
            agency={current}
            onSaved={async () => {
              setEditing(null);
              // a success line only after the api said OK (05 criteria 12-16)
              setNotice(tr('admin.agencySaved'));
              await load();
            }}
            onLink={(url, alt) => {
              setNotice(null);
              setEditing(null);
              invited(url, alt);
            }}
            onStatus={async () => {
              setNotice(null);
              await load();
            }}
          />
        )}
      </SidePanel>
      {adding && (
        <NewAgency
          onClose={() => setAdding(false)}
          onCreated={async (url) => {
            setAdding(false);
            setNotice(tr('admin.agencyCreated'));
            if (url) invited(url, null);
            await load();
          }}
        />
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: Agency['status'] }) {
  const tr = useT();
  return (
    <span className={status === 'active' ? 'badge' : 'badge warn'}>
      {status === 'active' ? tr('admin.active') : tr('admin.blocked')}
    </span>
  );
}

/** "Nova agência" (05-accounts criterion 4; 45-default-org criteria 8, 12, 16). */
function NewAgency({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (inviteUrl: string | null) => Promise<void>;
}) {
  const tr = useT();
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [self, setSelf] = useState(false);
  const { error, setError, busy, run } = useRunner();

  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const limits = limitsFrom(tr, f);
    if (!limits) return setError(tr('admin.limitsMustBeWholeNumbers'));
    const r = await run(() =>
      api<{ invitation: { token: string } | null }>('/admin/agencies', {
        method: 'POST',
        body: {
          name: String(f.get('name') ?? ''),
          slug,
          limits,
          ...(self ? { masterSelf: true } : { masterEmail: String(f.get('masterEmail') ?? '') }),
        },
      }),
    );
    if (!r) return;
    await onCreated(r.invitation ? inviteLink(window.location.origin, r.invitation.token) : null);
  }

  return (
    <Modal
      label={tr('admin.newAgency')}
      title={tr('admin.newAgency')}
      onClose={onClose}
      footer={
        <>
          <button className="primary" type="submit" form="new-agency" disabled={busy}>
            {busy ? tr('admin.creating') : tr('admin.createAgency')}
          </button>
          <button type="button" onClick={onClose}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      <form id="new-agency" className="stack" onSubmit={create} aria-label={tr('admin.newAgency')}>
        <label>
          {tr('common.name')}
          <input
            name="name"
            required
            maxLength={80}
            onChange={(e) => {
              if (!slugTouched) setSlug(slugify(e.target.value));
            }}
          />
        </label>
        <label>
          {tr('admin.identifier')}
          <input
            name="slug"
            required
            pattern="[a-z0-9-]{2,60}"
            value={slug}
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(e.target.value);
            }}
          />
        </label>
        <Switch label={tr('admin.iWillBeTheMasterOf')} checked={self} onChange={setSelf} />
        {!self && (
          <label>
            {tr('admin.emailOfTheFirstMaster')}
            <input name="masterEmail" type="email" required />
          </label>
        )}
        <div className="limits">
          <LimitInputs />
        </div>
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

/** "Editar" in the side panel (05-accounts criteria 9-11; 06 criteria 15, 16; 43 criterion 13). */
function EditAgency({
  agency: a,
  onSaved,
  onLink,
  onStatus,
}: {
  agency: Agency;
  onSaved: () => Promise<void>;
  onLink: (url: string, alt: string | null) => void;
  /** After block or unblock the page reloads the list; feedback stays in the panel (review F3). */
  onStatus: () => Promise<void>;
}) {
  const tr = useT();
  const { error, setError, busy, run } = useRunner();
  const [domainsOn, setDomainsOn] = useState(false);
  useEffect(() => {
    api<{ enabled: boolean }>('/admin/domains')
      .then((r) => setDomainsOn(r.enabled))
      .catch(() => undefined);
  }, []);

  async function setStatus(path: string) {
    const r = await run(() => api(path, { method: 'POST' }));
    if (r) await onStatus();
  }

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const limits = limitsFrom(tr, f);
    if (!limits) return setError(tr('admin.limitsMustBeWholeNumbers'));
    const r = await run(() =>
      api(`/admin/agencies/${a.id}`, {
        method: 'PATCH',
        body: {
          name: String(f.get('name') ?? ''),
          limits,
          domain: String(f.get('domain') ?? '').trim() || null,
        },
      }),
    );
    if (r) await onSaved();
  }

  async function newMasterLink(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const email = String(new FormData(form).get('email') ?? '');
    const r = await run(() =>
      api<{ token: string }>(`/admin/agencies/${a.id}/invitations`, {
        method: 'POST',
        body: { email },
      }),
    );
    if (r) {
      const url = inviteLink(window.location.origin, r.token);
      onLink(url, domainLink(a.domain, url));
      form.reset();
    }
  }

  return (
    <div className="stack">
      <p className="muted">
        {tr('admin.identifier')}: {a.slug}
      </p>
      <form className="stack" onSubmit={(e) => void save(e)} aria-label={tr('admin.editAgency')}>
        <label>
          {tr('common.name')}
          <input name="name" defaultValue={a.name} required maxLength={80} />
        </label>
        <div className="limits">
          <LimitInputs limits={a.limits} />
        </div>
        <label>
          {tr('admin.customDomain')}
          <input name="domain" defaultValue={a.domain ?? ''} maxLength={253} />
          <span className="muted">
            {domainsOn
              ? tr('admin.eGPanelYouragencyComThe')
              : tr('admin.eGPanelYouragencyComAfter')}
          </span>
        </label>
        <div className="row-actions">
          <button type="submit" className="primary" disabled={busy}>
            {busy ? tr('common.saving') : tr('common.save')}
          </button>
        </div>
      </form>
      <ErrorLine error={error} />
      <form
        className="stack"
        onSubmit={(e) => void newMasterLink(e)}
        aria-label={tr('admin.newMasterLink')}
      >
        <label>
          {tr('admin.mastersEmail')}
          <input name="email" type="email" required />
        </label>
        <div className="row-actions">
          <button type="submit" disabled={busy}>
            {tr('admin.generateMasterLink')}
          </button>
        </div>
      </form>
      <div className="row-actions danger-zone">
        <StatusBadge status={a.status} />
        {a.status === 'active' ? (
          <ConfirmButton
            className="danger-quiet"
            label={tr('admin.block')}
            question={tr('admin.blockAThePeopleInThe', { a: a.name })}
            onConfirm={() => setStatus(`/admin/agencies/${a.id}/block`)}
          />
        ) : (
          <button type="button" onClick={() => void setStatus(`/admin/agencies/${a.id}/unblock`)}>
            {tr('admin.unblock')}
          </button>
        )}
      </div>
    </div>
  );
}

/** Platform › Accounts: one person by e-mail (05-accounts criterion 12). */
export function Accounts() {
  const tr = useT();
  const { showLink } = useSettings();
  const [found, setFound] = useState<FoundUser | null>(null);
  const { error, busy, run, setError } = useRunner();

  async function search(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setFound(null);
    const email = String(new FormData(e.currentTarget).get('email') ?? '');
    const r = await run(() => api<FoundUser>(`/admin/users?email=${encodeURIComponent(email)}`));
    if (r) setFound(r);
    else setError(tr('admin.noAccountWithThisEmail'));
  }
  async function reset(id: string) {
    const r = await run(() =>
      api<{ token: string }>(`/admin/users/${id}/password-reset`, { method: 'POST' }),
    );
    if (r)
      showLink({
        url: resetLink(window.location.origin, r.token),
        note: resetNote(tr),
        alt: null,
      });
  }

  return (
    <>
      <form className="ui-card" onSubmit={search} aria-label={tr('admin.findPerson')}>
        <div className="settings-fields">
          <label>
            {tr('common.email')}
            <input name="email" type="email" required />
          </label>
        </div>
        <ErrorLine error={error} />
        <div className="row-actions">
          <button className="primary" type="submit" disabled={busy}>
            {tr('admin.search')}
          </button>
        </div>
      </form>
      {found && (
        <Card
          title={found.name}
          description={found.email}
          actions={found.isSuperAdmin && <span className="badge">{tr('admin.superAdmin')}</span>}
        >
          <p>{found.agencies.length === 0 ? tr('common.none') : rolesText(tr, found.agencies)}</p>
          <div className="row-actions">
            <button type="button" onClick={() => void reset(found.id)} disabled={busy}>
              {tr('admin.generateNewPasswordLink')}
            </button>
          </div>
        </Card>
      )}
    </>
  );
}

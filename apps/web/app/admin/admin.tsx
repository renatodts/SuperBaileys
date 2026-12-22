'use client';

import { Card, SidePanel, Switch } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import {
  inviteLink,
  levelLayout,
  onceNote,
  parseLimitInput,
  resetLink,
  resetNote,
  rolesText,
  slugify,
  usageText,
} from '../../lib/accounts';
import { domainLink } from '../../lib/brand';
import { api } from '../../lib/client';
import type { Translate } from '../../lib/i18n';
import type { Me } from '../../lib/types';
import { AuditList } from '../audit';
import { TopBar } from '../chrome';
import { useT } from '../i18n';
import { ConfirmButton, ErrorLine, Modal, OnceLink, Tabs, useRunner } from '../ui';
import { AdminAiTab } from './ai';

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

/** The super-admin panel (05-accounts S1, S2, criteria 4, 5, 9-12, 30, 33). */
export function Admin({ me, version }: { me: Me; version: string | null }) {
  const tr = useT();
  const [tab, setTab] = useState<'agencies' | 'people' | 'ai' | 'audit'>('agencies');
  return (
    <div className="app">
      <TopBar me={me} current="admin" />
      <main className="page">
        <h1>{tr('admin.platformAdministration')}</h1>
        <Tabs
          tabs={[
            { id: 'agencies', label: tr('admin.agencies') },
            { id: 'people', label: tr('common.people') },
            { id: 'ai', label: tr('admin.ai') },
            { id: 'audit', label: tr('common.audit') },
          ]}
          value={tab}
          onChange={setTab}
        />
        {tab === 'agencies' && <Agencies />}
        {tab === 'people' && <People />}
        {tab === 'ai' && <AdminAiTab />}
        {tab === 'audit' && <AuditList path="/admin/audit" showAgency />}
        {version && <p className="muted">{tr('admin.version', { version })}</p>}
      </main>
    </div>
  );
}

function Agencies() {
  const tr = useT();
  const [list, setList] = useState<Agency[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [link, setLink] = useState<{ url: string; alt: string | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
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

  /** A success line, shown only after the api said OK (criteria 12-16). */
  function done(text: string) {
    setNotice(text);
    setLink(null);
  }

  const layout = levelLayout(list?.length ?? 0);
  const current = list?.find((a) => a.id === editing) ?? null;
  const addButton = (
    <button
      type="button"
      onClick={() => {
        setNotice(null);
        setAdding(true);
      }}
    >
      {tr('admin.addAgency')}
    </button>
  );

  return (
    <section>
      {notice && (
        <p className="ok" role="status">
          {notice}
        </p>
      )}
      {link && (
        <OnceLink
          url={link.url}
          altUrl={link.alt}
          note={onceNote(tr)}
          onClose={() => setLink(null)}
        />
      )}
      {!list && !failed && <p className="muted">{tr('admin.loadingAgencies')}</p>}
      {failed && <p className="error">{tr('admin.couldntLoadTheAgencies')}</p>}
      <div className="side-panel-host">
        <div>
          {list && layout === 'single' && list[0] && (
            // 45-default-org criterion 9: one agency is a card, not a table
            <>
              <AgencyCard
                agency={list[0]}
                editing={editing === list[0].id}
                onEdit={(id) => setEditing(editing === id ? null : id)}
              />
              <p className="add-level">{addButton}</p>
            </>
          )}
          {list && layout !== 'single' && (
            <Card title={tr('admin.agencies')} actions={addButton}>
              {layout === 'empty' ? (
                <p className="empty">{tr('admin.noAgenciesYet')}</p>
              ) : (
                <table className="agencies">
                  <thead>
                    <tr>
                      <th>{tr('common.agency')}</th>
                      <th>{tr('admin.domain')}</th>
                      <th>{tr('common.status')}</th>
                      <th>{tr('admin.companies')}</th>
                      <th>{tr('common.numbers')}</th>
                      <th>{tr('admin.users')}</th>
                      <th>{tr('common.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((a) => (
                      <tr key={a.id} className={editing === a.id ? 'editing' : undefined}>
                        <td data-label={tr('common.agency')}>
                          {a.name}{' '}
                          {a.isDefault && <span className="badge">{tr('common.primary')}</span>}
                          <br />
                          <span className="muted">{a.slug}</span>
                        </td>
                        <td data-label={tr('admin.domain')}>{a.domain ?? '—'}</td>
                        <td data-label={tr('common.status')}>
                          <StatusBadge status={a.status} />
                        </td>
                        <td data-label={tr('admin.companies')}>
                          {usageText(tr, a.usage.companies, a.limits.companies)}
                        </td>
                        <td data-label={tr('common.numbers')}>
                          {usageText(tr, a.usage.numbers, a.limits.numbers)}
                        </td>
                        <td data-label={tr('admin.users')}>
                          {usageText(tr, a.usage.users, a.limits.users)}
                        </td>
                        <td data-label={tr('common.actions')}>
                          <button
                            type="button"
                            aria-label={tr('admin.editA', { a: a.name })}
                            aria-expanded={editing === a.id}
                            onClick={() => setEditing(editing === a.id ? null : a.id)}
                          >
                            {tr('common.edit')}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
          )}
        </div>
        <SidePanel
          open={current !== null}
          onClose={() => setEditing(null)}
          title={current?.name ?? tr('common.agency')}
          label={
            current ? tr('admin.editCurrent', { current: current.name }) : tr('admin.editAgency')
          }
        >
          {current && (
            <EditAgency
              key={current.id}
              agency={current}
              onSaved={async () => {
                setEditing(null);
                done(tr('admin.agencySaved'));
                await load();
              }}
              onLink={(url, alt) => {
                setNotice(null);
                setLink({ url, alt });
              }}
              onStatus={async () => {
                setNotice(null);
                await load();
              }}
            />
          )}
        </SidePanel>
      </div>
      {adding && (
        <NewAgency
          onClose={() => setAdding(false)}
          onCreated={async (url) => {
            setAdding(false);
            done(tr('admin.agencyCreated'));
            if (url) setLink({ url, alt: null });
            await load();
          }}
        />
      )}
    </section>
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

/** The only agency, as one card (45-default-org criterion 9). */
function AgencyCard({
  agency: a,
  editing,
  onEdit,
}: {
  agency: Agency;
  editing: boolean;
  onEdit: (id: string) => void;
}) {
  const tr = useT();
  return (
    <Card
      title={a.name}
      label={tr('admin.agencyA', { a: a.name })}
      actions={
        <button type="button" aria-expanded={editing} onClick={() => onEdit(a.id)}>
          {tr('common.edit')}
        </button>
      }
    >
      <dl className="facts">
        <div>
          <dt>{tr('common.status')}</dt>
          <dd>
            <StatusBadge status={a.status} />
          </dd>
        </div>
        <div>
          <dt>{tr('admin.domain')}</dt>
          <dd>{a.domain ?? '—'}</dd>
        </div>
        <div>
          <dt>{tr('admin.companies')}</dt>
          <dd>{usageText(tr, a.usage.companies, a.limits.companies)}</dd>
        </div>
        <div>
          <dt>{tr('common.numbers')}</dt>
          <dd>{usageText(tr, a.usage.numbers, a.limits.numbers)}</dd>
        </div>
        <div>
          <dt>{tr('admin.users')}</dt>
          <dd>{usageText(tr, a.usage.users, a.limits.users)}</dd>
        </div>
      </dl>
    </Card>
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

function People() {
  const tr = useT();
  const [found, setFound] = useState<FoundUser | null>(null);
  const [link, setLink] = useState<string | null>(null);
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
    if (r) setLink(resetLink(window.location.origin, r.token));
  }

  return (
    <section>
      <form className="inline" onSubmit={search} aria-label={tr('admin.findPerson')}>
        <label>
          {tr('common.email')}
          <input name="email" type="email" required />
        </label>
        <button className="primary" type="submit" disabled={busy}>
          {tr('admin.search')}
        </button>
      </form>
      <ErrorLine error={error} />
      {link && <OnceLink url={link} note={resetNote(tr)} onClose={() => setLink(null)} />}
      {found && (
        <table>
          <tbody>
            <tr>
              <th>{tr('common.name')}</th>
              <td>
                {found.name}{' '}
                {found.isSuperAdmin && <span className="badge">{tr('admin.superAdmin')}</span>}
              </td>
            </tr>
            <tr>
              <th>{tr('common.email')}</th>
              <td>{found.email}</td>
            </tr>
            <tr>
              <th>{tr('admin.agencies')}</th>
              <td>
                {found.agencies.length === 0 ? tr('common.none') : rolesText(tr, found.agencies)}
              </td>
            </tr>
            <tr>
              <th />
              <td>
                <button type="button" onClick={() => void reset(found.id)} disabled={busy}>
                  {tr('admin.generateNewPasswordLink')}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      )}
    </section>
  );
}

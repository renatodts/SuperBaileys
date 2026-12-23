'use client';

import { Bone, Skeleton, Switch } from '@superbaileys/ui';
import { useRef, useState } from 'react';
import { inviteLink, onceNote, parseLimitInput, slugify } from '../../lib/accounts';
import { domainLink } from '../../lib/brand';
import { api } from '../../lib/client';
import type { Translate } from '../../lib/i18n';
import { severalAgencies, severalCompanies } from '../../lib/mode';
import { AGENCY_DOMAIN } from '../../lib/settings';
import { useT } from '../i18n';
import { CardBones, FieldBones } from '../skeletons';
import { ConfirmDialog, ErrorLine, Modal, MoreMenu, useRunner } from '../ui';
import { Icon } from '../visual';
import { openAgency, openAgencyBrand } from './agency-choice';
import { useSettings } from './parts';

type Limits = { companies?: number; numbers?: number; users?: number };
export interface Agency {
  id: string;
  name: string;
  slug: string;
  status: 'active' | 'blocked';
  limits: Limits;
  usage: { companies: number; numbers: number; users: number };
  domain: string | null;
  isDefault: boolean;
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

/** "New agency", beside the picker of agencies in every tab (82-settings-page criterion 19). */
export function NewAgencyButton() {
  const tr = useT();
  const { agencies, showLink } = useSettings();
  const [adding, setAdding] = useState(false);
  return (
    <>
      <button
        className="primary"
        type="button"
        disabled={agencies.busy}
        onClick={() => {
          agencies.setNotice(null);
          setAdding(true);
        }}
      >
        {tr('admin.newAgency')}
      </button>
      {adding && (
        <NewAgency
          onClose={() => setAdding(false)}
          onCreated={async ({ id, name }, url) => {
            setAdding(false);
            agencies.setNotice({ id, text: tr('admin.agencyCreated') });
            if (url) showLink({ url, alt: null, note: `${name}: ${onceNote(tr)}` });
            await agencies.reload();
            // with no invitation the person is its master
            await agencies.pick(id, !url);
          }}
        />
      )}
    </>
  );
}

/**
 * Agency › Details, for the super-admin (05-accounts criteria 4, 5, 9-11; 82-settings-page
 * criteria 19 to 22): the agency picked at the top.
 */
export function AgencyDetails() {
  const tr = useT();
  const { agencies } = useSettings();
  const { list, failed, picked, reload, notice, setNotice } = agencies;

  return (
    <>
      {notice && notice.id === picked?.id && (
        <p className="ok" role="status">
          {notice.text}
        </p>
      )}
      {picked ? (
        // the server's values come back into the fields only for another agency
        <EditAgency
          key={picked.id}
          agency={picked}
          setNotice={(text) => setNotice(text ? { id: picked.id, text } : null)}
        />
      ) : failed ? (
        <div className="empty">
          <p>{tr('admin.couldntLoadTheAgencies')}</p>
          <button type="button" onClick={() => void reload()}>
            {tr('common.tryAgain')}
          </button>
        </div>
      ) : list ? (
        <p className="empty">{tr('admin.noAgenciesYet')}</p>
      ) : (
        <Skeleton>
          <div className="agency-head">
            <h2>
              <Bone w={160} />
            </h2>
            <Bone w={56} />
          </div>
          <CardBones>
            <FieldBones n={4} />
          </CardBones>
        </Skeleton>
      )}
    </>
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

/** "New agency" (05-accounts criterion 4; 45-default-org criteria 8, 12, 16). */
function NewAgency({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (agency: { id: string; name: string }, inviteUrl: string | null) => Promise<void>;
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
      api<{ agency: { id: string; name: string }; invitation: { token: string } | null }>(
        '/admin/agencies',
        {
          method: 'POST',
          body: {
            name: String(f.get('name') ?? ''),
            slug,
            limits,
            ...(self ? { masterSelf: true } : { masterEmail: String(f.get('masterEmail') ?? '') }),
          },
        },
      ),
    );
    if (!r) return;
    await onCreated(
      r.agency,
      r.invitation ? inviteLink(window.location.origin, r.invitation.token) : null,
    );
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

/** The agency's name, limits, domain and access (05-accounts criteria 9-11; 06 criteria 15, 16). */
function EditAgency({
  agency: a,
  setNotice,
}: {
  agency: Agency;
  setNotice: (text: string | null) => void;
}) {
  const tr = useT();
  const { me, setMe, agencies, openTab, showLink } = useSettings();
  const { error, setError, busy, run } = useRunner();
  const master = useRunner();
  const form = useRef<HTMLFormElement>(null);
  const [leaving, setLeaving] = useState(false);
  /** Its own Masters tab is here, which invites them. */
  const managed = me.isMaster && me.activeAgencyId === a.id;
  // 91-operation-mode criteria 9, 10: with one agency, only what no other screen has
  const several = severalAgencies(me);
  const named = severalCompanies(me);
  const domain = several || !managed;
  const limited = named || Object.keys(a.limits).length > 0;
  const blocked = a.status !== 'active';

  async function setStatus(to: 'block' | 'unblock') {
    setNotice(null);
    const r = await run(() => api(`/admin/agencies/${a.id}/${to}`, { method: 'POST' }));
    if (!r) return;
    // it was the active one: the session is now of another agency, or of none
    if (to === 'block' && me.activeAgencyId === a.id) return openAgency(a.id);
    await agencies.reload();
    // back to an agency of theirs, with every tab; anybody else's is refused and stays as it is
    await agencies.pick(a.id, to === 'unblock');
  }

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setNotice(null);
    const f = new FormData(e.currentTarget);
    const limits = limited ? limitsFrom(tr, f) : undefined;
    if (limits === null) return setError(tr('admin.limitsMustBeWholeNumbers'));
    // only what is on screen: the rest stays as it is
    const r = await run(() =>
      api(`/admin/agencies/${a.id}`, {
        method: 'PATCH',
        body: {
          ...(named ? { name: String(f.get('name') ?? '') } : {}),
          ...(limits ? { limits } : {}),
        },
      }),
    );
    // a success line only after the api said OK (05 criteria 12-16)
    if (!r) return;
    setNotice(several ? tr('admin.agencySaved') : tr('common.saved'));
    if (named) {
      const name = String(f.get('name') ?? '').trim();
      setMe({ ...me, agencies: me.agencies.map((x) => (x.id === a.id ? { ...x, name } : x)) });
    }
    await agencies.reload();
  }

  /** The one place that changes a domain (104-one-domain-place): Brand and domain, or its tab here. */
  const openDomain = () =>
    managed ? run(() => openAgencyBrand(a.id, 'domain')) : openTab(AGENCY_DOMAIN);
  /** Anything typed on the tab, the e-mail of a new master too. */
  const edited = () =>
    [...(form.current?.parentElement?.querySelectorAll('input') ?? [])].some(
      (i) => i.value !== i.defaultValue,
    );

  async function newMasterLink(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setNotice(null);
    const form = e.currentTarget;
    const email = String(new FormData(form).get('email') ?? '');
    const r = await master.run(() =>
      api<{ token: string }>(`/admin/agencies/${a.id}/invitations`, {
        method: 'POST',
        body: { email },
      }),
    );
    if (r) {
      const url = inviteLink(window.location.origin, r.token);
      showLink({ url, alt: domainLink(a.domain, url), note: `${a.name}: ${onceNote(tr)}` });
      form.reset();
    }
  }

  if (!named && !domain && !limited && !blocked) return null;
  return (
    <>
      <form
        ref={form}
        className="ui-card"
        onSubmit={(e) => void save(e)}
        aria-label={tr('admin.editA', { a: a.name })}
      >
        <div className="agency-head">
          <h2>{a.name}</h2>
          {(several || blocked) && <StatusBadge status={a.status} />}
          {several && !blocked && (
            <div className="agency-menu">
              <MoreMenu
                name={a.name}
                items={[
                  {
                    id: 'block',
                    label: tr('admin.block'),
                    danger: true,
                    question: tr('admin.blockAThePeopleInThe', { a: a.name }),
                    icon: <Icon name="lock" size={16} />,
                    onSelect: () => setStatus('block'),
                  },
                ]}
              />
            </div>
          )}
          <p className="muted">
            {usageLine(tr, several ? a : { ...a, isDefault: false })}
            {several && (
              <>
                <br />
                {tr('admin.identifier')}: {a.slug}
              </>
            )}
          </p>
        </div>
        {named && (
          <div className="settings-fields">
            <label>
              {tr('common.name')}
              <input name="name" defaultValue={a.name} required maxLength={80} />
            </label>
          </div>
        )}
        {domain && (
          <div className="agency-domain">
            <div>
              <span className="field-label">{tr('admin.customDomain')}</span>
              <p className={a.domain ? undefined : 'muted'}>{a.domain ?? tr('admin.noDomain')}</p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => (edited() ? setLeaving(true) : void openDomain())}
            >
              {tr('admin.manageDomain')}
            </button>
          </div>
        )}
        {limited && (
          <fieldset className="agency-limits">
            <legend>{tr('settings.limits')}</legend>
            <div className="settings-fields">
              <LimitInputs limits={a.limits} />
            </div>
          </fieldset>
        )}
        <ErrorLine error={error} />
        <div className="row-actions">
          {(named || limited) && (
            <button type="submit" className="primary" disabled={busy}>
              {busy ? tr('common.saving') : tr('common.save')}
            </button>
          )}
          {blocked && (
            <button type="button" disabled={busy} onClick={() => void setStatus('unblock')}>
              {tr('admin.unblock')}
            </button>
          )}
        </div>
      </form>
      {leaving && (
        <ConfirmDialog
          label={tr('admin.leaveWithoutSavingAsk')}
          question={tr('admin.unsavedIsLost')}
          confirmLabel={tr('admin.leaveWithoutSaving')}
          onConfirm={() => void openDomain()}
          onClose={() => setLeaving(false)}
        />
      )}
      {!managed && (
        <form
          className="ui-card"
          onSubmit={(e) => void newMasterLink(e)}
          aria-label={tr('admin.newMasterLink')}
        >
          <h2>{tr('admin.inviteMaster')}</h2>
          <div className="settings-form">
            <label>
              {tr('admin.mastersEmail')}
              <input name="email" type="email" required />
            </label>
          </div>
          <ErrorLine error={master.error} />
          <div className="row-actions">
            <button type="submit" disabled={master.busy}>
              {tr('admin.generateMasterLink')}
            </button>
          </div>
        </form>
      )}
    </>
  );
}

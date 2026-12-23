'use client';

import { SidePanel, Switch } from '@superbaileys/ui';
import { useRouter } from 'next/navigation';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import {
  companiesToAdd,
  type InviteRole,
  invitableRoles,
  inviteLink,
  onceNote,
  resetLink,
  resetNote,
  roleLabels,
} from '../../lib/accounts';
import { domainLink } from '../../lib/brand';
import { api } from '../../lib/client';
import { dateText } from '../../lib/dates';
import { severalAgencies, severalCompanies } from '../../lib/mode';
import { managedCompanies } from '../../lib/quick-replies';
import {
  canEdit,
  invitationsOf,
  linkCompany,
  listedCompany,
  type Member,
  peopleOf,
  standing,
} from '../../lib/settings';
import { useT } from '../i18n';
import { ConfirmButton, ConfirmDialog, ErrorLine, Modal, MoreMenu, useRunner } from '../ui';
import { AddButton, Rows, useSettings } from './parts';

// People (its team and its invitations) and Agency › Masters (82-settings-page criteria 8-10, 12).

interface Invitation {
  id: string;
  email: string;
  role: InviteRole;
  company: { id: string; name: string } | null;
  invitedBy: string | null;
  expiresAt: string;
  state: 'pending' | 'expired';
}

/** A list of the account routes, with its reload. */
function useList<T>(path: string) {
  const [list, setList] = useState<T[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      setList(await api<T[]>(path));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [path]);
  useEffect(() => {
    void load();
  }, [load]);
  return { list, failed, load };
}

/** Shows an invitation's or a new password's link, with its copy on the domain it also opens on. */
function useOneTimeLink() {
  const tr = useT();
  const { companies, agencyDomain, showLink } = useSettings();
  /** A company's people sign in at its own domain; with no company, at the agency's. */
  const domainOf = (companyId: string | null) =>
    companyId
      ? (companies?.find((c) => c.id === companyId)?.linkDomain ?? agencyDomain)
      : agencyDomain;
  return {
    invite: (token: string, companyId: string | null) => {
      const url = inviteLink(window.location.origin, token);
      showLink({ url, note: onceNote(tr), alt: domainLink(domainOf(companyId), url) });
    },
    reset: (token: string, m: Member) => {
      const url = resetLink(window.location.origin, token);
      const domain = domainOf(linkCompany(m, companies ?? []));
      showLink({ url, note: resetNote(tr), alt: domainLink(domain, url) });
    },
  };
}

/** The members of the page, and the panel of the one that is open. */
function usePeople(shown: (list: Member[]) => Member[]) {
  const tr = useT();
  const router = useRouter();
  const { me, companyId } = useSettings();
  const removal = useRunner();
  const { list: all, failed, load } = useList<Member>('/account/members');
  // who leaves the list also closes their panel
  const list = all && shown(all);
  const [editing, setEditing] = useState<string | null>(null);
  const current = list?.find((m) => m.id === editing) ?? null;
  const openerOf = (m: Member) => ({
    label: tr('admin.editA', { a: m.name }),
    expanded: editing === m.id,
    onOpen: () => {
      removal.setError(null);
      setEditing(editing === m.id ? null : m.id);
    },
  });
  const here = current?.companies.find((c) => c.id === companyId);
  const leaving = current?.id === me.user.id && !me.isMaster;
  function changed(id: string) {
    // the menu and the pickers follow the person's own access
    if (id === me.user.id) router.refresh();
    void load();
  }
  async function takeOut(company: string, id: string) {
    const ok = await removal.run(async () => {
      await api(`/account/companies/${company}/members/${id}`, { method: 'DELETE' });
      return true;
    });
    if (ok) changed(id);
  }
  const panel = (
    <SidePanel
      open={current !== null}
      onClose={() => setEditing(null)}
      title={current?.name ?? ''}
      label={current ? tr('admin.editA', { a: current.name }) : undefined}
      actions={
        current &&
        here && (
          <MoreMenu
            key={current.id}
            name={current.name}
            items={[
              {
                id: 'delete',
                label: leaving ? tr('team.leaveTheCompany') : tr('team.removeFromTheCompany'),
                danger: true,
                question: leaving
                  ? tr('team.leaveCYouLoseAccessTo', { c: here.name })
                  : tr('team.removeMFromCTheConversations', { m: current.name, c: here.name }),
                confirmLabel: leaving ? tr('team.leave') : tr('team.remove'),
                onSelect: () => takeOut(here.id, current.id),
              },
            ]}
          />
        )
      }
    >
      <ErrorLine error={removal.error} />
      {current && (
        <PersonPanel
          key={current.id}
          member={current}
          onChanged={() => changed(current.id)}
          onClose={() => setEditing(null)}
        />
      )}
    </SidePanel>
  );
  return { list, failed: failed && tr('settings.couldntLoadTheList'), load, openerOf, panel };
}

/** People › Team (criterion 8). */
export function Team() {
  const tr = useT();
  const { me, companyId } = useSettings();
  const { list, failed, load, openerOf, panel } = usePeople((all) =>
    peopleOf(all, listedCompany(me, companyId)),
  );
  const [inviting, setInviting] = useState(false);
  const canInvite = managedCompanies(me).length > 0;

  const state = (m: Member): ReactNode => {
    // someone only of an archived company shows the role they have there
    const here =
      listedCompany(me, companyId) !== null || m.companies.some((c) => c.id === companyId);
    const at = standing(m, here ? companyId : null);
    return typeof at === 'number'
      ? tr('settings.nCompanies', { n: at })
      : at === 'master'
        ? severalAgencies(me)
          ? tr('accounts.agencyMaster')
          : tr('team.master')
        : roleLabels(tr)[at];
  };
  return (
    <div className="side-panel-host">
      <div>
        {canInvite && (
          <AddButton label={tr('team.invitePerson')} onClick={() => setInviting(true)} />
        )}
        <Rows
          label={tr('settings.team')}
          head={[tr('team.person'), tr('team.role')]}
          empty={tr('team.nobodyInTheTeamYetUse')}
          failed={failed}
          onRetry={() => void load()}
          items={
            list &&
            list.map((m) => ({
              id: m.id,
              name: m.name,
              sub: m.email,
              state: state(m),
              open: canEdit(me, m, companyId) ? openerOf(m) : undefined,
            }))
          }
        />
        {inviting && <InviteDialog companyId={companyId} onClose={() => setInviting(false)} />}
      </div>
      {panel}
    </div>
  );
}

/** Agency › Masters (criterion 12): who they are and who was invited to be one. */
export function Masters() {
  const tr = useT();
  const { list, failed, load, openerOf, panel } = usePeople((all) => all.filter((m) => m.master));
  const invitations = useInvitations('masters');
  const [inviting, setInviting] = useState(false);
  return (
    <div className="side-panel-host">
      <div>
        <AddButton label={tr('settings.addMaster')} onClick={() => setInviting(true)} />
        <ErrorLine error={invitations.error} />
        <Rows
          label={tr('settings.masters')}
          head={[tr('team.person'), tr('common.status')]}
          empty={tr('settings.noMasters')}
          failed={failed || invitations.failed}
          onRetry={() => {
            void load();
            void invitations.load();
          }}
          items={
            list &&
            invitations.items && [
              ...list.map((m) => ({
                id: m.id,
                name: m.name,
                sub: m.email,
                state: <span className="badge">{tr('common.active')}</span>,
                open: openerOf(m),
              })),
              ...invitations.items,
            ]
          }
        />
        {inviting && (
          <InviteDialog
            master
            companyId={null}
            onClose={() => setInviting(false)}
            onDone={() => void invitations.load()}
          />
        )}
      </div>
      {panel}
    </div>
  );
}

/** What can be changed of a person: their roles, the agency's master, a new password (criterion 8). */
function PersonPanel({
  member: m,
  onChanged,
  onClose,
}: {
  member: Member;
  onChanged: () => void;
  onClose: () => void;
}) {
  const tr = useT();
  const { me, companyId, companies, companiesFailed, reloadCompanies } = useSettings();
  const { error, busy, run } = useRunner();
  const links = useOneTimeLink();
  const [asking, setAsking] = useState<{ id: string; name: string } | 'master' | null>(null);
  const [adding, setAdding] = useState('');
  const demoting = asking === 'master';
  const self = m.id === me.user.id;
  const here = m.companies.find((c) => c.id === companyId);

  async function call(method: 'PUT' | 'DELETE' | 'POST', path: string, body?: unknown) {
    const ok = await run(async () => {
      await api(path, { method, ...(body ? { body } : {}) });
      return true;
    });
    if (ok) onChanged();
  }
  const seat = (id: string) => `/account/companies/${id}/members/${m.id}`;
  async function reset() {
    const r = await run(() =>
      api<{ token: string }>(`/account/members/${m.id}/password-reset`, { method: 'POST' }),
    );
    if (!r) return;
    onClose();
    links.reset(r.token, m);
  }

  if (!me.isMaster)
    return (
      <div className="stack">
        {m.email && <p className="muted">{m.email}</p>}
        <ErrorLine error={error} />
        {here && (
          <p>
            {tr('team.role')}: {roleLabels(tr)[here.role]}
          </p>
        )}
        {self && here?.role === 'admin' && (
          <ConfirmButton
            label={tr('team.changeToAttendant')}
            question={tr('team.changeToAttendantInCYou', { c: here.name })}
            confirmLabel={tr('team.changeToAttendant')}
            onConfirm={() => call('PUT', seat(here.id), { role: 'agent' })}
          />
        )}
      </div>
    );

  const more = companiesToAdd(
    (companies ?? []).filter((c) => c.status === 'active'),
    m,
  );
  return (
    <div className="stack">
      {m.email && <p className="muted">{m.email}</p>}
      <ErrorLine error={error} />
      {m.companies.map((c) => (
        <label key={c.id}>
          {tr('settings.roleInC', { c: c.name })}
          <select
            value={c.role}
            disabled={busy}
            onChange={(e) => {
              const role = e.target.value;
              if (role === 'none') setAsking(c);
              else void call('PUT', seat(c.id), { role });
            }}
          >
            <option value="none">{tr('settings.noAccess')}</option>
            <option value="agent">{roleLabels(tr).agent}</option>
            <option value="admin">{roleLabels(tr).admin}</option>
          </select>
        </label>
      ))}
      {companiesFailed && !companies && (
        <p className="error" role="alert">
          {tr('settings.couldntLoadTheList')}{' '}
          <button type="button" onClick={() => void reloadCompanies()}>
            {tr('common.tryAgain')}
          </button>
        </p>
      )}
      {more.length > 0 && (
        <div className="field">
          <label htmlFor="add-company">{tr('team.addToCompany')}</label>
          <span className="with-button">
            <select
              id="add-company"
              value={adding}
              disabled={busy}
              onChange={(e) => setAdding(e.target.value)}
            >
              <option value="" disabled>
                {tr('settings.choose')}
              </option>
              {more.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={busy || !more.some((c) => c.id === adding)}
              onClick={() => void call('PUT', seat(adding), { role: 'agent' })}
            >
              {tr('settings.add')}
            </button>
          </span>
        </div>
      )}
      <Switch
        label={severalAgencies(me) ? tr('accounts.agencyMaster') : tr('team.master')}
        description={severalCompanies(me) ? tr('settings.managesEveryCompany') : undefined}
        checked={m.master}
        busy={busy}
        onChange={(on) =>
          on ? void call('POST', `/account/masters/${m.id}`) : setAsking('master')
        }
      />
      <button type="button" disabled={busy} onClick={() => void reset()}>
        {tr('team.generateNewPasswordLink')}
      </button>
      {asking && (
        <ConfirmDialog
          label={demoting ? tr('team.removeAsMaster') : tr('team.removeFromTheCompany')}
          question={
            demoting
              ? severalAgencies(me)
                ? tr('team.removeMAsAnAgencyMaster', { m: m.name })
                : tr('mode.removeAsMasterAsk', { m: m.name })
              : tr('team.removeMFromCTheConversations', { m: m.name, c: asking.name })
          }
          confirmLabel={tr('team.remove')}
          onConfirm={() => call('DELETE', demoting ? `/account/masters/${m.id}` : seat(asking.id))}
          onClose={() => setAsking(null)}
        />
      )}
    </div>
  );
}

/** Invites to the picked company (criterion 9) or, with `master`, to manage the agency (12). */
function InviteDialog({
  companyId,
  master = false,
  onClose,
  onDone,
}: {
  /** Null asks for the company. */
  companyId: string | null;
  master?: boolean;
  onClose: () => void;
  onDone?: () => void;
}) {
  const tr = useT();
  const { me } = useSettings();
  const links = useOneTimeLink();
  const { error, busy, run } = useRunner();
  const options = managedCompanies(me);
  const company = options.find((c) => c.id === companyId);
  const title = master
    ? tr('settings.addMaster')
    : company && options.length > 1
      ? tr('settings.inviteToC', { c: company.name })
      : tr('team.invitePerson');
  const roles = invitableRoles(me.isMaster).filter((r) => r !== 'master');

  async function invite(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const to = master ? null : (company?.id ?? String(f.get('companyId') ?? ''));
    const r = await run(() =>
      api<{ token: string }>('/account/invitations', {
        method: 'POST',
        body: {
          email: String(f.get('email') ?? ''),
          role: master ? 'master' : String(f.get('role') ?? 'agent'),
          ...(to === null ? {} : { companyId: to }),
        },
      }),
    );
    if (!r) return;
    onClose();
    links.invite(r.token, to);
    onDone?.();
  }

  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="submit" form="invite-form" className="primary" disabled={busy}>
            {busy ? tr('team.inviting') : tr('team.invite')}
          </button>
          <button type="button" onClick={onClose}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      <form id="invite-form" className="stack" onSubmit={invite} aria-label={tr('team.invite')}>
        <label>
          {tr('common.email')}
          <input name="email" type="email" required />
        </label>
        {!master && !company && (
          <label>
            {tr('common.company')}
            <select name="companyId" required>
              {options.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {!master && (
          <label>
            {tr('team.role')}
            <select name="role" defaultValue="agent">
              {roles.map((r) => (
                <option key={r} value={r}>
                  {roleLabels(tr)[r]}
                </option>
              ))}
            </select>
          </label>
        )}
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

/** The invitations of a list as rows, with their one action (criteria 10, 12). */
function useInvitations(of: { companyId: string | null; home: string | null } | 'masters') {
  const tr = useT();
  const links = useOneTimeLink();
  const { list, failed, load } = useList<Invitation>('/account/invitations');
  const { error, run } = useRunner();

  async function revoke(id: string) {
    await run(() => api(`/account/invitations/${id}`, { method: 'DELETE' }));
    await load();
  }
  async function renew(i: Invitation) {
    const r = await run(() =>
      api<{ token: string }>('/account/invitations', {
        method: 'POST',
        body: { email: i.email, role: i.role, ...(i.company ? { companyId: i.company.id } : {}) },
      }),
    );
    if (r) links.invite(r.token, i.company?.id ?? null);
    await load();
  }
  const items =
    list &&
    invitationsOf(list, of).map((i) => ({
      id: i.id,
      name: i.email,
      sub: [
        of === 'masters' ? tr('settings.invitation') : roleLabels(tr)[i.role],
        of !== 'masters' && of.companyId === null && i.company?.id !== of.home && i.company?.name,
        tr('settings.invitedByWho', { who: i.invitedBy ?? tr('team.platform') }),
      ]
        .filter(Boolean)
        .join(' · '),
      state:
        i.state === 'expired' ? (
          <span className="badge warn">{tr('team.expired')}</span>
        ) : (
          tr('settings.validUntilDate', { date: dateText(tr, i.expiresAt) })
        ),
      action:
        i.state === 'expired' ? (
          <button
            type="button"
            aria-label={tr('settings.newLinkFor', { email: i.email })}
            onClick={() => void renew(i)}
          >
            {tr('settings.newLink')}
          </button>
        ) : (
          <MoreMenu
            name={i.email}
            items={[
              {
                id: 'cancel',
                label: tr('team.cancelInvitation'),
                danger: true,
                question: tr('team.cancelTheInvitationForEmailThe', { email: i.email }),
                onSelect: () => revoke(i.id),
              },
            ]}
          />
        ),
    }));
  return { items, error, failed: failed && tr('settings.couldntLoadTheList'), load };
}

/** People › Invitations (criterion 10). */
export function Invitations() {
  const tr = useT();
  const { me, companyId } = useSettings();
  const { items, error, failed, load } = useInvitations({
    companyId: listedCompany(me, companyId),
    home: companyId,
  });
  const [inviting, setInviting] = useState(false);
  return (
    <>
      {managedCompanies(me).length > 0 && (
        <AddButton label={tr('team.invitePerson')} onClick={() => setInviting(true)} />
      )}
      <ErrorLine error={error} />
      <Rows
        label={tr('settings.invitations')}
        head={[tr('common.email'), tr('common.status')]}
        empty={tr('team.noPendingInvitations')}
        failed={failed}
        onRetry={() => void load()}
        items={items}
      />
      {inviting && (
        <InviteDialog
          companyId={companyId}
          onClose={() => setInviting(false)}
          onDone={() => void load()}
        />
      )}
    </>
  );
}

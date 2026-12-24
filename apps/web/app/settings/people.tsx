'use client';

import { SidePanel } from '@superbaileys/ui';
import { useRouter } from 'next/navigation';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import {
  companiesToAdd,
  INVITE_ROLES,
  type InviteRole,
  inviteLink,
  onceNote,
  roleLabels,
} from '../../lib/accounts';
import { domainLink } from '../../lib/brand';
import { api } from '../../lib/client';
import { dateText } from '../../lib/dates';
import { managedCompanies } from '../../lib/quick-replies';
import { invitationsOf, type Member, peopleOf, standing } from '../../lib/settings';
import { useT } from '../i18n';
import { ConfirmDialog, ErrorLine, Hint, Modal, MoreMenu, useRunner } from '../ui';
import { AddButton, Rows, useSettings } from './parts';

// People: its team and its invitations (82-settings-page criteria 8-10).

interface Invitation {
  id: string;
  email: string;
  role: InviteRole;
  company: { id: string; name: string };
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

/** Shows an invitation's link, with its copy on the domain it also opens on. */
function useInviteLink() {
  const tr = useT();
  const { me, companies, showLink } = useSettings();
  /** A company's people sign in at its own domain. */
  const domainOf = (companyId: string) =>
    companies?.find((c) => c.id === companyId)?.linkDomain ?? null;
  return (token: string, companyId: string, email: string) => {
    const url = inviteLink(window.location.origin, token);
    const name = me.companies.find((c) => c.id === companyId)?.name ?? '';
    showLink({
      url,
      title: tr('settings.linkToInvite', { email, name }),
      note: onceNote(tr),
      alt: domainLink(domainOf(companyId), url),
    });
  };
}

/** The members of the page, and the panel of the one that is open. */
function usePeople() {
  const tr = useT();
  const router = useRouter();
  const { me, companyId } = useSettings();
  const removal = useRunner('toast');
  const { list: all, failed, load } = useList<Member>('/account/members');
  // who leaves the list also closes their panel
  const list = all && peopleOf(all, companyId);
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
  const leaving = current?.id === me.user.id;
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
      {current && (
        <PersonPanel key={current.id} member={current} onChanged={() => changed(current.id)} />
      )}
    </SidePanel>
  );
  return { list, failed: failed && tr('settings.couldntLoadTheList'), load, openerOf, panel };
}

/** People › Team (criterion 8). */
export function Team() {
  const tr = useT();
  const { me, companyId } = useSettings();
  const { list, failed, load, openerOf, panel } = usePeople();
  const [inviting, setInviting] = useState(false);
  const canInvite = managedCompanies(me).length > 0;

  const state = (m: Member): ReactNode => {
    const at = standing(m, companyId);
    return typeof at === 'number' ? tr('settings.nCompanies', { n: at }) : roleLabels(tr)[at];
  };
  return (
    <div className="side-panel-host">
      <div>
        {canInvite && (
          <AddButton label={tr('team.invitePerson')} onClick={() => setInviting(true)} />
        )}
        <Rows
          label={tr('settings.team')}
          head={[tr('team.person'), companyId ? tr('team.role') : tr('admin.access')]}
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
              open: openerOf(m),
            }))
          }
        />
        {inviting && <InviteDialog companyId={companyId} onClose={() => setInviting(false)} />}
      </div>
      {panel}
    </div>
  );
}

/** What can be changed of a person: their role in each company the admin manages (criterion 8). */
function PersonPanel({ member: m, onChanged }: { member: Member; onChanged: () => void }) {
  const tr = useT();
  const { me, companies, companiesFailed, reloadCompanies } = useSettings();
  const { error, busy, run } = useRunner();
  /** The access that is about to be lost: `agent` is one's own step down from admin. */
  const [asking, setAsking] = useState<{ id: string; name: string; to: 'agent' | null } | null>(
    null,
  );
  const [adding, setAdding] = useState('');
  const self = m.id === me.user.id;

  async function call(method: 'PUT' | 'DELETE', path: string, body?: unknown) {
    const ok = await run(async () => {
      await api(path, { method, ...(body ? { body } : {}) });
      return true;
    });
    if (ok) onChanged();
  }
  const seat = (id: string) => `/account/companies/${id}/members/${m.id}`;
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
              if (role === 'none') setAsking({ ...c, to: null });
              else if (self && role === 'agent') setAsking({ ...c, to: 'agent' });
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
      {asking && (
        <ConfirmDialog
          {...(asking.to
            ? {
                label: tr('team.changeToAttendant'),
                question: tr('team.changeToAttendantInCYou', { c: asking.name }),
              }
            : self
              ? {
                  label: tr('team.leaveTheCompany'),
                  question: tr('team.leaveCYouLoseAccessTo', { c: asking.name }),
                  confirmLabel: tr('team.leave'),
                }
              : {
                  label: tr('team.removeFromTheCompany'),
                  question: tr('team.removeMFromCTheConversations', {
                    m: m.name,
                    c: asking.name,
                  }),
                  confirmLabel: tr('team.remove'),
                })}
          onConfirm={() =>
            asking.to
              ? call('PUT', seat(asking.id), { role: asking.to })
              : call('DELETE', seat(asking.id))
          }
          onClose={() => setAsking(null)}
        />
      )}
    </div>
  );
}

/** Invites to the picked company (criterion 9). */
function InviteDialog({
  companyId,
  onClose,
  onDone,
}: {
  /** Null asks for the company. */
  companyId: string | null;
  onClose: () => void;
  onDone?: () => void;
}) {
  const tr = useT();
  const { me } = useSettings();
  const showInvite = useInviteLink();
  const { error, busy, run } = useRunner();
  const options = managedCompanies(me);
  const company = options.find((c) => c.id === companyId);
  const title =
    company && options.length > 1
      ? tr('settings.inviteToC', { c: company.name })
      : tr('team.invitePerson');

  async function invite(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const email = String(f.get('email') ?? '');
    const to = company?.id ?? String(f.get('companyId') ?? '');
    const r = await run(() =>
      api<{ token: string }>('/account/invitations', {
        method: 'POST',
        body: {
          email,
          role: String(f.get('role') ?? 'agent'),
          companyId: to,
        },
      }),
    );
    if (!r) return;
    onClose();
    showInvite(r.token, to, email);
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
            {busy ? tr('team.inviting') : tr('settings.makeTheLink')}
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
          <input name="email" type="email" required aria-describedby="invite-hint" />
          <Hint id="invite-hint">{tr('settings.inviteLinkHint')}</Hint>
        </label>
        {!company && (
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
        <label>
          {tr('team.role')}
          <select name="role" defaultValue="agent">
            {INVITE_ROLES.map((r) => (
              <option key={r} value={r}>
                {roleLabels(tr)[r]}
              </option>
            ))}
          </select>
        </label>
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

/** The invitations of a list as rows, with their one action (criteria 10, 12). */
function useInvitations(companyId: string | null) {
  const tr = useT();
  const showInvite = useInviteLink();
  const { list, failed, load } = useList<Invitation>('/account/invitations');
  const { run } = useRunner('toast');

  async function revoke(id: string) {
    await run(() => api(`/account/invitations/${id}`, { method: 'DELETE' }));
    await load();
  }
  async function renew(i: Invitation) {
    const r = await run(() =>
      api<{ token: string }>('/account/invitations', {
        method: 'POST',
        body: { email: i.email, role: i.role, companyId: i.company.id },
      }),
    );
    if (r) showInvite(r.token, i.company.id, i.email);
    await load();
  }
  const items =
    list &&
    invitationsOf(list, companyId).map((i) => ({
      id: i.id,
      name: i.email,
      sub: [
        roleLabels(tr)[i.role],
        companyId === null && i.company.name,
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
  return { items, failed: failed && tr('settings.couldntLoadTheList'), load };
}

/** People › Invitations (criterion 10). */
export function Invitations() {
  const tr = useT();
  const { me, companyId } = useSettings();
  const { items, failed, load } = useInvitations(companyId);
  const [inviting, setInviting] = useState(false);
  return (
    <>
      {managedCompanies(me).length > 0 && (
        <AddButton label={tr('team.invitePerson')} onClick={() => setInviting(true)} />
      )}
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

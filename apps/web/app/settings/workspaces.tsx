'use client';

import {
  Bone,
  Bones,
  FieldGroup,
  Fields,
  SidePanel,
  Skeleton,
  Switch,
  useToast,
} from '@superbaileys/ui';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { type InviteRole, inviteLink, onceNote, parseLimitInput } from '../../lib/accounts';
import { api } from '../../lib/client';
import { dateText } from '../../lib/dates';
import type { Translate } from '../../lib/i18n';
import { severalWorkspaces } from '../../lib/mode';
import type { Member } from '../../lib/settings';
import { useT } from '../i18n';
import { ErrorLine, Hint, Modal, MoreMenu, useRunner } from '../ui';
import { AddButton, Rows, useSettings } from './parts';

interface Workspace {
  id: string;
  name: string;
  status: 'active' | 'archived';
  limits: { numbers?: number; users?: number };
  usage: { numbers: number; users: number; pending: number };
}

interface People {
  members: Member[];
  invitations: {
    id: string;
    email: string;
    role: InviteRole;
    expiresAt: string;
    state: 'pending' | 'expired';
  }[];
}

/** "2 of 5 WhatsApp numbers · 12 people · 1 pending invitation" */
function usageText(tr: Translate, { limits, usage }: Workspace): string {
  const of = (text: (n: string, count: number) => string, n: number, max?: number) => {
    if (max === undefined) return text(String(n), n);
    // "5 of 3" would read as a mistake
    if (n > max) return tr('settings.overLimit', { used: text(String(n), n), max });
    return text(tr('settings.nOfMax', { n, max }), max);
  };
  // a line breaks between the counts, never inside one
  return [
    of((n, count) => tr('settings.usedNumbers', { n, count }), usage.numbers, limits.numbers),
    of((n, count) => tr('settings.usedPeople', { n, count }), usage.users, limits.users),
    usage.pending > 0 && tr('settings.pendingInvitations', { n: usage.pending }),
  ]
    .filter((x) => x !== false)
    .map((x) => x.replaceAll(' ', '\u00a0'))
    .join(' · ');
}

/** Platform › Workspaces: every one of the installation (118-workspaces-only criteria 12, 24, 27, 28). */
export function Workspaces() {
  const tr = useT();
  const router = useRouter();
  const { me } = useSettings();
  const [list, setList] = useState<Workspace[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const say = useToast('success');
  const action = useRunner('toast');
  const saving = useRunner();
  const load = useCallback(async () => {
    const r = await api<Workspace[]>('/admin/workspaces').catch(() => null);
    if (r) setList(r);
    setFailed(!r);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const current = list?.find((w) => w.id === open) ?? null;

  /** What the server now says of one, or the counts read again. */
  function changed(w?: Workspace) {
    if (w) setList((now) => now?.map((x) => (x.id === w.id ? w : x)) ?? null);
    else void load();
    // `me` holds the workspaces the menu and the pickers offer
    router.refresh();
  }
  async function setStatus(w: Workspace, to: 'archive' | 'unarchive') {
    const r = await action.run(() =>
      api<Workspace>(`/admin/workspaces/${w.id}/${to}`, { method: 'POST' }),
    );
    if (!r) return;
    say(tr(to === 'archive' ? 'settings.workspaceArchived' : 'settings.workspaceUnarchived'));
    changed(r);
  }

  return (
    <div className="side-panel-host">
      <div>
        {(severalWorkspaces(me) || list?.length === 0) && (
          <AddButton label={tr('team.newWorkspace')} onClick={() => setAdding(true)} />
        )}
        <Rows
          label={tr('settings.workspaces')}
          head={[tr('common.workspace'), tr('common.status')]}
          empty={tr('team.noWorkspacesYet')}
          failed={failed && !list && tr('settings.couldntLoadTheList')}
          onRetry={() => void load()}
          items={
            list?.map((w) => ({
              id: w.id,
              name: w.name,
              sub: usageText(tr, w),
              state:
                w.status === 'active' ? (
                  <span className="badge">{tr('common.active')}</span>
                ) : (
                  <span className="badge warn">{tr('team.archived')}</span>
                ),
              open: {
                label: tr('admin.editA', { a: w.name }),
                expanded: open === w.id,
                onOpen: () => {
                  saving.setError(null);
                  setOpen(open === w.id ? null : w.id);
                },
              },
            })) ?? null
          }
        />
        {adding && (
          <NewWorkspace
            onClose={() => setAdding(false)}
            onCreated={(id, joined) => {
              setAdding(false);
              say(tr('team.workspaceCreated'));
              changed();
              // somebody has to be invited to manage it
              if (!joined) setOpen(id);
            }}
          />
        )}
      </div>
      <SidePanel
        open={current !== null}
        onClose={() => setOpen(null)}
        title={current?.name ?? ''}
        label={current ? tr('admin.editA', { a: current.name }) : undefined}
        actions={
          current?.status === 'active' && (
            <MoreMenu
              key={current.id}
              name={current.name}
              items={[
                {
                  id: 'archive',
                  label: tr('team.archive'),
                  question: tr('team.archiveCTheAttendantsLoseAccess', { c: current.name }),
                  onSelect: () => setStatus(current, 'archive'),
                },
              ]}
            />
          )
        }
        footer={
          <>
            <ErrorLine error={saving.error} />
            <button className="primary" type="submit" form="workspace-form" disabled={saving.busy}>
              {saving.busy ? tr('common.saving') : tr('common.save')}
            </button>
          </>
        }
      >
        {current && (
          <div className="stack workspace-panel" key={current.id}>
            {current.status === 'archived' && (
              <div className="stack">
                <p className="muted">{tr('settings.workspaceIsArchived')}</p>
                <button
                  type="button"
                  disabled={action.busy}
                  onClick={() => void setStatus(current, 'unarchive')}
                >
                  {tr('team.unarchive')}
                </button>
              </div>
            )}
            {current.status === 'active' && (
              <Administrators
                of={current}
                onChanged={() => changed()}
                // the panel would cover the link, which shows at the top of the page
                onInvited={() => setOpen(null)}
              />
            )}
            <WorkspaceForm
              of={current}
              saving={saving}
              onSaved={(w) => {
                say(tr('settings.workspaceSaved'));
                changed(w);
              }}
            />
          </div>
        )}
      </SidePanel>
    </div>
  );
}

/** Its name and its limits. */
function WorkspaceForm({
  of: w,
  saving: { setError, run },
  onSaved,
}: {
  of: Workspace;
  /** Its button and its error are in the foot of the panel, always in sight. */
  saving: ReturnType<typeof useRunner>;
  onSaved: (w: Workspace) => void;
}) {
  const tr = useT();

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const read = (k: string) => parseLimitInput(String(f.get(k) ?? ''));
    const limits = { numbers: read('numbers'), users: read('users') };
    if (Object.values(limits).includes('invalid'))
      return setError(tr('admin.limitsMustBeWholeNumbers'));
    const r = await run(() =>
      api<Workspace>(`/admin/workspaces/${w.id}`, {
        method: 'PATCH',
        body: { name: String(f.get('name') ?? ''), limits },
      }),
    );
    if (r) onSaved(r);
  }
  const { numbers, users, pending } = w.usage;
  const field = (k: 'numbers' | 'users', label: string, inUse: string) => (
    <label>
      {label}
      <input
        name={k}
        aria-describedby={`limit-${k}`}
        placeholder={tr('admin.noLimit')}
        inputMode="numeric"
        pattern="[0-9]*"
        defaultValue={w.limits[k] ?? ''}
      />
      <Hint id={`limit-${k}`}>{inUse}</Hint>
    </label>
  );
  return (
    <form
      id="workspace-form"
      className="stack"
      onSubmit={(e) => void save(e)}
      aria-label={tr('admin.editA', { a: w.name })}
    >
      <label>
        {tr('common.name')}
        <input name="name" required maxLength={80} defaultValue={w.name} />
      </label>
      <FieldGroup title={tr('settings.limits')}>
        <p className="muted">{tr('settings.limitsHint')}</p>
        <Fields>
          {field('numbers', tr('common.numbers'), tr('settings.inUse', { n: numbers }))}
          {field(
            'users',
            tr('admin.users'),
            pending > 0
              ? tr('settings.inUseAndInvited', { n: users, pending })
              : tr('settings.inUse', { n: users }),
          )}
        </Fields>
      </FieldGroup>
    </form>
  );
}

/** Who manages a workspace, and how somebody else comes to (criterion 24). */
function Administrators({
  of: w,
  onChanged,
  onInvited,
}: {
  of: Workspace;
  onChanged: () => void;
  onInvited: () => void;
}) {
  const tr = useT();
  const { me, showLink } = useSettings();
  const [people, setPeople] = useState<People | null>(null);
  const [failed, setFailed] = useState(false);
  const [inviting, setInviting] = useState(false);
  const say = useToast('success');
  const { busy, run } = useRunner('toast');
  const path = `/admin/workspaces/${w.id}`;
  const load = useCallback(async () => {
    const r = await api<People>(`${path}/people`).catch(() => null);
    if (r) setPeople(r);
    setFailed(!r);
  }, [path]);
  useEffect(() => {
    void load();
  }, [load]);

  async function change(method: 'PUT' | 'DELETE', to: string, body?: object) {
    const ok = await run(async () => {
      await api(`${path}/${to}`, { method, ...(body ? { body } : {}) });
      return true;
    });
    if (ok) {
      say(tr(to.startsWith('invitations/') ? 'settings.invitationCancelled' : 'common.saved'));
      onChanged();
    }
    // refused: somebody may have changed it meanwhile
    await load();
  }
  const title = tr('settings.administrators');
  if (!people)
    return (
      <section className="stack" aria-label={title}>
        <h3>{title}</h3>
        {failed ? (
          <>
            <p className="error" role="alert">
              {tr('settings.couldntLoadTheList')}
            </p>
            <div className="row-actions">
              <button type="button" onClick={() => void load()}>
                {tr('common.tryAgain')}
              </button>
            </div>
          </>
        ) : (
          <Skeleton>
            <ul className="people-list">
              <Bones n={2}>
                {(i) => (
                  <li>
                    <Bone w={110 + i * 30} />
                  </li>
                )}
              </Bones>
            </ul>
          </Skeleton>
        )}
      </section>
    );
  const admins = people.members.filter((m) => m.workspaces.some((c) => c.role === 'admin'));
  const invited = people.invitations.filter((i) => i.role === 'admin');
  const here = admins.some((m) => m.id === me.user.id);
  return (
    <section className="stack" aria-label={title}>
      <h3>{title}</h3>
      {admins.length + invited.length === 0 && (
        <p className="muted">{tr('settings.noAdministrators')}</p>
      )}
      <ul className="people-list">
        {admins.map((m) => {
          const self = m.id === me.user.id;
          return (
            <li key={m.id}>
              <span>
                {self ? tr('settings.nameYou', { name: m.name }) : m.name}
                {m.email && <small className="muted">{m.email}</small>}
              </span>
              <MoreMenu
                name={m.name}
                items={[
                  {
                    id: 'remove',
                    label: tr(self ? 'team.leaveTheWorkspace' : 'team.removeFromTheWorkspace'),
                    danger: true,
                    question: self
                      ? tr('team.leaveCYouLoseAccessTo', { c: w.name })
                      : tr('team.removeMFromCTheConversations', { m: m.name, c: w.name }),
                    confirmLabel: tr(self ? 'team.leave' : 'team.remove'),
                    onSelect: () => change('DELETE', `members/${m.id}`),
                  },
                ]}
              />
            </li>
          );
        })}
        {invited.map((i) => (
          <li key={i.id}>
            <span>
              {i.email}
              <small className="muted">
                {i.state === 'expired'
                  ? tr('settings.invitationExpired')
                  : tr('settings.invitedUntil', { date: dateText(tr, i.expiresAt) })}
              </small>
            </span>
            <MoreMenu
              name={i.email}
              items={[
                {
                  id: 'cancel',
                  label: tr('team.cancelInvitation'),
                  danger: true,
                  question: tr('team.cancelTheInvitationForEmailThe', { email: i.email }),
                  onSelect: () => change('DELETE', `invitations/${i.id}`),
                },
              ]}
            />
          </li>
        ))}
      </ul>
      <div className="row-actions">
        <button type="button" disabled={busy} onClick={() => setInviting(true)}>
          {tr('settings.inviteAdministrator')}
        </button>
        {!here && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void change('PUT', `members/${me.user.id}`, { role: 'admin' })}
          >
            {tr('settings.manageItMyself')}
          </button>
        )}
      </div>
      {inviting && (
        <InviteAdministrator
          of={w}
          onClose={() => setInviting(false)}
          onInvited={(url, email) => {
            setInviting(false);
            showLink({
              url,
              alt: null,
              title: tr('settings.linkToInvite', { email, name: w.name }),
              note: onceNote(tr),
            });
            onChanged();
            onInvited();
          }}
        />
      )}
    </section>
  );
}

function InviteAdministrator({
  of: w,
  onClose,
  onInvited,
}: {
  of: Workspace;
  onClose: () => void;
  onInvited: (url: string, email: string) => void;
}) {
  const tr = useT();
  const { error, busy, run } = useRunner();
  const title = tr('settings.inviteAdministratorTo', { name: w.name });

  async function invite(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = String(new FormData(e.currentTarget).get('email') ?? '');
    const r = await run(() =>
      api<{ token: string }>(`/admin/workspaces/${w.id}/invitations`, {
        method: 'POST',
        body: { email, role: 'admin' },
      }),
    );
    if (r) onInvited(inviteLink(window.location.origin, r.token), email);
  }
  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="submit" form="invite-administrator" className="primary" disabled={busy}>
            {busy ? tr('team.inviting') : tr('settings.makeTheLink')}
          </button>
          <button type="button" onClick={onClose}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      <form id="invite-administrator" className="stack" onSubmit={invite} aria-label={title}>
        <label>
          {tr('common.email')}
          <input name="email" type="email" required aria-describedby="invite-help" />
          <Hint id="invite-help">{tr('settings.inviteLinkHint')}</Hint>
        </label>
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

/** "New workspace": its name, the AI connections it may use, and who manages it (criterion 24). */
function NewWorkspace({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (id: string, joined: boolean) => void;
}) {
  const tr = useT();
  const { error, busy, run } = useRunner();
  const [join, setJoin] = useState(true);
  const [connections, setConnections] = useState<{ id: string; name: string }[]>([]);
  const [allowed, setAllowed] = useState<string[]>([]);
  useEffect(() => {
    // without the list the workspace is made all the same: Settings › AI connections gives them later
    api<{ connections: { id: string; name: string }[] }>('/admin/ai/connections').then(
      (r) => setConnections(r.connections),
      () => undefined,
    );
  }, []);

  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get('name') ?? '');
    const r = await run(() =>
      api<Workspace>('/admin/workspaces', {
        method: 'POST',
        body: { name, join, connectionIds: allowed },
      }),
    );
    if (r) onCreated(r.id, join);
  }
  const title = tr('team.newWorkspace');
  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="primary" type="submit" form="new-workspace" disabled={busy}>
            {busy ? tr('admin.creating') : tr('team.createWorkspace')}
          </button>
          <button type="button" onClick={onClose}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      <form id="new-workspace" className="stack" onSubmit={create} aria-label={title}>
        <label>
          {tr('common.name')}
          <input name="name" required maxLength={80} />
        </label>
        <Switch
          label={tr('settings.iWillManageIt')}
          description={tr(join ? 'settings.iWillManageItOn' : 'settings.iWillManageItOff')}
          checked={join}
          onChange={setJoin}
        />
        {connections.length > 0 && (
          <FieldGroup title={tr('settings.aiConnections')}>
            <p className="muted">{tr('settings.connectionsItMayUse')}</p>
            {connections.map((c) => (
              <Switch
                key={c.id}
                label={c.name}
                checked={allowed.includes(c.id)}
                onChange={(on) =>
                  setAllowed((now) => (on ? [...now, c.id] : now.filter((x) => x !== c.id)))
                }
              />
            ))}
          </FieldGroup>
        )}
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

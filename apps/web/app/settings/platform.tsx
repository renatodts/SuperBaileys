'use client';

import { Bone, Bones, SidePanel, Skeleton } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type AccountDetails,
  type AccountPage,
  accountStats,
  agencyAccess,
  permissionText,
  resetLink,
  resetNote,
} from '../../lib/accounts';
import { api } from '../../lib/client';
import { severalAgencies } from '../../lib/mode';
import { useT } from '../i18n';
import { ErrorLine, Pager, useRunner } from '../ui';
import { Rows, useSettings } from './parts';

/** Platform › Accounts: everybody of the installation, and what each one may do (90-account-list). */
export function Accounts() {
  const tr = useT();
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AccountPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<{ id: string; name: string } | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(q.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const load = useCallback(async () => {
    const mine = ++latest.current;
    const p = new URLSearchParams({ page: String(page), ...(query ? { q: query } : {}) });
    const r = await api<AccountPage>(`/admin/accounts?${p}`).catch(() => null);
    // an answer of an earlier search or page
    if (mine !== latest.current) return;
    if (r) setData(r);
    setFailed(!r);
  }, [page, query]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="side-panel-host">
      <div>
        <input
          type="search"
          aria-label={tr('admin.searchAccounts')}
          placeholder={tr('admin.searchByNameOrEmail')}
          value={q}
          maxLength={200}
          onChange={(e) => setQ(e.target.value)}
        />
        <Rows
          label={tr('settings.accounts')}
          head={[tr('team.person'), tr('admin.permission')]}
          empty={tr('admin.noAccountsFound')}
          failed={failed && tr('settings.couldntLoadTheList')}
          onRetry={() => void load()}
          items={
            data &&
            data.items.map((a) => ({
              id: a.id,
              name: a.name,
              sub: a.email,
              state:
                a.permission === 'super' ? (
                  <span className="badge">{permissionText(tr, a.permission)}</span>
                ) : (
                  permissionText(tr, a.permission)
                ),
              open: {
                label: tr('settings.openName', { name: a.name }),
                expanded: open?.id === a.id,
                onOpen: () => setOpen(open?.id === a.id ? null : { id: a.id, name: a.name }),
              },
            }))
          }
        />
        {data && !failed && data.total > 0 && <Pager data={data} onPage={setPage} />}
      </div>
      <SidePanel open={open !== null} onClose={() => setOpen(null)} title={open?.name ?? ''}>
        {open && (
          <Account
            key={open.id}
            id={open.id}
            // another account may have been opened while the link was made
            onClose={() => setOpen((now) => (now?.id === open.id ? null : now))}
          />
        )}
      </SidePanel>
    </div>
  );
}

/** One account: its use in numbers, its access, and a new password (criteria 4 to 6). */
function Account({ id, onClose }: { id: string; onClose: () => void }) {
  const tr = useT();
  const { me, showLink } = useSettings();
  const [account, setAccount] = useState<AccountDetails | null>(null);
  const [failed, setFailed] = useState(false);
  const { error, busy, run } = useRunner();

  const load = useCallback(async () => {
    setFailed(false);
    const r = await api<AccountDetails>(`/admin/accounts/${id}`).catch(() => null);
    if (r) setAccount(r);
    setFailed(!r);
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  async function reset() {
    const r = await run(() =>
      api<{ token: string }>(`/admin/users/${id}/password-reset`, { method: 'POST' }),
    );
    if (!r) return;
    // on a phone the panel covers the page, where the link shows
    onClose();
    // the name: the link of one person must never be sent to another
    showLink({
      url: resetLink(window.location.origin, r.token),
      note: `${account?.name ?? ''}: ${resetNote(tr)}`,
      alt: null,
    });
  }

  if (failed)
    return (
      <p className="error" role="alert">
        {tr('admin.couldntLoadTheAccount')}{' '}
        <button type="button" onClick={() => void load()}>
          {tr('common.tryAgain')}
        </button>
      </p>
    );
  if (!account) return <AccountSkeleton />;
  return (
    <div className="stack account-details">
      <p className="muted">{account.email}</p>
      {account.isSuperAdmin && (
        <p>
          <span className="badge">{tr('admin.superAdmin')}</span>
        </p>
      )}
      <h3>{tr('admin.access')}</h3>
      {account.agencies.length === 0 && <p className="muted">{tr('admin.noAgencyOrCompany')}</p>}
      {account.agencies.map((a) => (
        <section key={a.id} className="account-agency" aria-label={a.name}>
          {/* 91-operation-mode criterion 9: with one agency only, its name says nothing */}
          {(severalAgencies(me) || a.status === 'blocked') && (
            <h4>
              {a.name}
              {a.status === 'blocked' && <span className="badge warn">{tr('admin.blocked')}</span>}
            </h4>
          )}
          <ul>
            {agencyAccess(tr, a).map((line) => (
              <li key={line.id}>
                <span>
                  {line.name}
                  {line.archived && <span className="badge warn">{tr('team.archived')}</span>}
                </span>
                <span className="muted">{line.detail}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <h3>{tr('admin.usage')}</h3>
      <dl>
        {accountStats(tr, account).map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <ErrorLine error={error} />
      <button type="button" disabled={busy} onClick={() => void reset()}>
        {tr('admin.generateNewPasswordLink')}
      </button>
    </div>
  );
}

function AccountSkeleton() {
  const pair = (i: number) => (
    <>
      <Bone w={90 + ((i * 37) % 60)} />
      <Bone w={56} />
    </>
  );
  return (
    <Skeleton>
      <div className="stack account-details">
        <p className="muted">
          <Bone w={190} />
        </p>
        <h3>
          <Bone w={70} />
        </h3>
        <section className="account-agency">
          <h4>
            <Bone w={130} />
          </h4>
          <ul>
            <Bones n={2}>{(i) => <li>{pair(i)}</li>}</Bones>
          </ul>
        </section>
        <h3>
          <Bone w={50} />
        </h3>
        <ul>
          <Bones n={5}>{(i) => <li>{pair(i)}</li>}</Bones>
        </ul>
        <Bone kind="button" w="100%" />
      </div>
    </Skeleton>
  );
}

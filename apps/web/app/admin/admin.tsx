'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  inviteLink,
  ONCE_NOTE,
  parseLimitInput,
  RESET_NOTE,
  resetLink,
  slugify,
  usageText,
} from '../../lib/accounts';
import { domainLink } from '../../lib/brand';
import { api } from '../../lib/client';
import type { Me } from '../../lib/types';
import { AuditList } from '../audit';
import { TopBar } from '../chrome';
import { ConfirmButton, ErrorLine, OnceLink, Tabs, useRunner } from '../ui';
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
}
interface FoundUser {
  id: string;
  name: string;
  email: string;
  isSuperAdmin: boolean;
  agencies: { id: string; name: string; roles: string[] }[];
}

const LIMIT_FIELDS = [
  ['companies', 'Empresas'],
  ['numbers', 'Números'],
  ['users', 'Usuários'],
] as const;

/** Reads the three limit inputs of a form; null when one is not a whole number. */
function limitsFrom(f: FormData): Record<string, number | null> | null {
  const out: Record<string, number | null> = {};
  for (const [k] of LIMIT_FIELDS) {
    const v = parseLimitInput(String(f.get(k) ?? ''));
    if (v === 'invalid') return null;
    out[k] = v;
  }
  return out;
}

function LimitInputs({ limits }: { limits?: Limits }) {
  return (
    <>
      {LIMIT_FIELDS.map(([k, label]) => (
        <label key={k}>
          {label}
          <input
            name={k}
            placeholder="Sem limite"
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
export function Admin({ me }: { me: Me }) {
  const [tab, setTab] = useState<'agencies' | 'people' | 'ai' | 'audit'>('agencies');
  return (
    <div className="app">
      <TopBar me={me} current="admin" />
      <main className="page">
        <h1>Administração da plataforma</h1>
        <Tabs
          tabs={[
            { id: 'agencies', label: 'Agências' },
            { id: 'people', label: 'Pessoas' },
            { id: 'ai', label: 'IA' },
            { id: 'audit', label: 'Auditoria' },
          ]}
          value={tab}
          onChange={setTab}
        />
        {tab === 'agencies' && <Agencies />}
        {tab === 'people' && <People />}
        {tab === 'ai' && <AdminAiTab />}
        {tab === 'audit' && <AuditList path="/admin/audit" showAgency />}
      </main>
    </div>
  );
}

function Agencies() {
  const [list, setList] = useState<Agency[] | null>(null);
  const [link, setLink] = useState<{ url: string; alt: string | null } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const { error, setError, busy, run } = useRunner();

  const load = useCallback(async () => {
    const r = await api<Agency[]>('/admin/agencies').catch(() => null);
    if (r) setList(r);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const limits = limitsFrom(f);
    if (!limits) return setError('Os limites precisam ser números inteiros.');
    const r = await run(() =>
      api<{ invitation: { token: string } }>('/admin/agencies', {
        method: 'POST',
        body: {
          name: String(f.get('name') ?? ''),
          slug,
          limits,
          masterEmail: String(f.get('masterEmail') ?? ''),
        },
      }),
    );
    if (!r) return;
    setLink({ url: inviteLink(window.location.origin, r.invitation.token), alt: null });
    form.reset();
    setSlug('');
    setSlugTouched(false);
    await load();
  }

  async function save(e: React.FormEvent<HTMLFormElement>, id: string) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const limits = limitsFrom(f);
    if (!limits) return setError('Os limites precisam ser números inteiros.');
    const r = await run(() =>
      api(`/admin/agencies/${id}`, {
        method: 'PATCH',
        body: {
          name: String(f.get('name') ?? ''),
          limits,
          domain: String(f.get('domain') ?? '').trim() || null,
        },
      }),
    );
    if (r) {
      setEditing(null);
      await load();
    }
  }

  async function act(path: string) {
    await run(() => api(path, { method: 'POST' }));
    await load();
  }

  async function newMasterLink(
    e: React.FormEvent<HTMLFormElement>,
    id: string,
    domain: string | null,
  ) {
    e.preventDefault();
    const email = String(new FormData(e.currentTarget).get('email') ?? '');
    const r = await run(() =>
      api<{ token: string }>(`/admin/agencies/${id}/invitations`, {
        method: 'POST',
        body: { email },
      }),
    );
    if (r) {
      const url = inviteLink(window.location.origin, r.token);
      setLink({ url, alt: domainLink(domain, url) });
    }
  }

  return (
    <section>
      <ErrorLine error={error} />
      {link && (
        <OnceLink url={link.url} altUrl={link.alt} note={ONCE_NOTE} onClose={() => setLink(null)} />
      )}
      <details className="creation">
        <summary>Nova agência</summary>
        <form className="inline" onSubmit={create} aria-label="Nova agência">
          <label>
            Nome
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
            Identificador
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
          <label>
            E-mail do primeiro master
            <input name="masterEmail" type="email" required />
          </label>
          <LimitInputs />
          <button className="primary" type="submit" disabled={busy}>
            Criar agência
          </button>
        </form>
      </details>

      <h2>Agências</h2>
      {list && list.length === 0 && <p className="empty">Nenhuma agência ainda</p>}
      {list && list.length > 0 && (
        <table className="agencies">
          <thead>
            <tr>
              <th>Agência</th>
              <th>Domínio</th>
              <th>Status</th>
              <th>Empresas</th>
              <th>Números</th>
              <th>Usuários</th>
              <th>Ações</th>
            </tr>
          </thead>
          <tbody>
            {list.map((a) => (
              <tr key={a.id} className={editing === a.id ? 'editing' : undefined}>
                <td data-label="Agência">
                  {a.name}
                  <br />
                  <span className="muted">{a.slug}</span>
                </td>
                <td data-label="Domínio">{a.domain ?? '—'}</td>
                <td data-label="Status">
                  <span className={a.status === 'active' ? 'badge' : 'badge warn'}>
                    {a.status === 'active' ? 'Ativa' : 'Bloqueada'}
                  </span>
                </td>
                <td data-label="Empresas">{usageText(a.usage.companies, a.limits.companies)}</td>
                <td data-label="Números">{usageText(a.usage.numbers, a.limits.numbers)}</td>
                <td data-label="Usuários">{usageText(a.usage.users, a.limits.users)}</td>
                <td data-label="Ações">
                  <div className="actions">
                    <button
                      type="button"
                      aria-expanded={editing === a.id}
                      onClick={() => setEditing(editing === a.id ? null : a.id)}
                    >
                      Editar
                    </button>
                    {a.status === 'active' ? (
                      <ConfirmButton
                        label="Bloquear"
                        question={`Bloquear ${a.name}? As pessoas da agência perdem o acesso e os números de WhatsApp ficam pausados até o desbloqueio.`}
                        onConfirm={() => act(`/admin/agencies/${a.id}/block`)}
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => void act(`/admin/agencies/${a.id}/unblock`)}
                      >
                        Desbloquear
                      </button>
                    )}
                  </div>
                  {editing === a.id && (
                    <>
                      <form
                        className="inline"
                        onSubmit={(e) => void save(e, a.id)}
                        aria-label="Editar agência"
                      >
                        <label>
                          Nome
                          <input name="name" defaultValue={a.name} required maxLength={80} />
                        </label>
                        <LimitInputs limits={a.limits} />
                        <label>
                          Domínio próprio
                          <input name="domain" defaultValue={a.domain ?? ''} maxLength={253} />
                          <span className="muted">
                            Ex.: painel.suaagencia.com.br. Depois de salvar, siga o passo a passo do
                            README para apontar o DNS e ativar o HTTPS.
                          </span>
                        </label>
                        <button type="submit" className="primary" disabled={busy}>
                          Salvar
                        </button>
                      </form>
                      <form
                        className="inline"
                        onSubmit={(e) => void newMasterLink(e, a.id, a.domain)}
                        aria-label="Novo link de master"
                      >
                        <label>
                          E-mail do master
                          <input name="email" type="email" required />
                        </label>
                        <button type="submit" disabled={busy}>
                          Gerar link de master
                        </button>
                      </form>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function People() {
  const [found, setFound] = useState<FoundUser | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const { error, busy, run, setError } = useRunner();

  async function search(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setFound(null);
    const email = String(new FormData(e.currentTarget).get('email') ?? '');
    const r = await run(() => api<FoundUser>(`/admin/users?email=${encodeURIComponent(email)}`));
    if (r) setFound(r);
    else setError('Nenhuma conta com esse e-mail.');
  }

  async function reset(id: string) {
    const r = await run(() =>
      api<{ token: string }>(`/admin/users/${id}/password-reset`, { method: 'POST' }),
    );
    if (r) setLink(resetLink(window.location.origin, r.token));
  }

  return (
    <section>
      <form className="inline" onSubmit={search} aria-label="Buscar pessoa">
        <label>
          E-mail
          <input name="email" type="email" required />
        </label>
        <button className="primary" type="submit" disabled={busy}>
          Buscar
        </button>
      </form>
      <ErrorLine error={error} />
      {link && <OnceLink url={link} note={RESET_NOTE} onClose={() => setLink(null)} />}
      {found && (
        <table>
          <tbody>
            <tr>
              <th>Nome</th>
              <td>
                {found.name} {found.isSuperAdmin && <span className="badge">Super-admin</span>}
              </td>
            </tr>
            <tr>
              <th>E-mail</th>
              <td>{found.email}</td>
            </tr>
            <tr>
              <th>Agências</th>
              <td>
                {found.agencies.length === 0
                  ? 'Nenhuma'
                  : found.agencies.map((a) => `${a.name} (${a.roles.join(', ')})`).join('; ')}
              </td>
            </tr>
            <tr>
              <th />
              <td>
                <button type="button" onClick={() => void reset(found.id)} disabled={busy}>
                  Gerar link de nova senha
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      )}
    </section>
  );
}

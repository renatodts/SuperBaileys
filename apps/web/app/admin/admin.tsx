'use client';

import { Card, SidePanel, Switch } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import {
  inviteLink,
  levelLayout,
  ONCE_NOTE,
  parseLimitInput,
  RESET_NOTE,
  resetLink,
  rolesText,
  slugify,
  usageText,
} from '../../lib/accounts';
import { domainLink } from '../../lib/brand';
import { api } from '../../lib/client';
import type { Me } from '../../lib/types';
import { AuditList } from '../audit';
import { TopBar } from '../chrome';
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
      Adicionar agência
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
        <OnceLink url={link.url} altUrl={link.alt} note={ONCE_NOTE} onClose={() => setLink(null)} />
      )}
      {!list && !failed && <p className="muted">Carregando agências…</p>}
      {failed && <p className="error">Não foi possível carregar as agências.</p>}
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
            <Card title="Agências" actions={addButton}>
              {layout === 'empty' ? (
                <p className="empty">Nenhuma agência ainda</p>
              ) : (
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
                          {a.name} {a.isDefault && <span className="badge">Principal</span>}
                          <br />
                          <span className="muted">{a.slug}</span>
                        </td>
                        <td data-label="Domínio">{a.domain ?? '—'}</td>
                        <td data-label="Status">
                          <StatusBadge status={a.status} />
                        </td>
                        <td data-label="Empresas">
                          {usageText(a.usage.companies, a.limits.companies)}
                        </td>
                        <td data-label="Números">{usageText(a.usage.numbers, a.limits.numbers)}</td>
                        <td data-label="Usuários">{usageText(a.usage.users, a.limits.users)}</td>
                        <td data-label="Ações">
                          <button
                            type="button"
                            aria-label={`Editar ${a.name}`}
                            aria-expanded={editing === a.id}
                            onClick={() => setEditing(editing === a.id ? null : a.id)}
                          >
                            Editar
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
          title={current?.name ?? 'Agência'}
          label={current ? `Editar ${current.name}` : 'Editar agência'}
        >
          {current && (
            <EditAgency
              key={current.id}
              agency={current}
              onSaved={async () => {
                setEditing(null);
                done('Agência salva.');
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
            done('Agência criada.');
            if (url) setLink({ url, alt: null });
            await load();
          }}
        />
      )}
    </section>
  );
}

function StatusBadge({ status }: { status: Agency['status'] }) {
  return (
    <span className={status === 'active' ? 'badge' : 'badge warn'}>
      {status === 'active' ? 'Ativa' : 'Bloqueada'}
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
  return (
    <Card
      title={a.name}
      label={`Agência ${a.name}`}
      actions={
        <button type="button" aria-expanded={editing} onClick={() => onEdit(a.id)}>
          Editar
        </button>
      }
    >
      <dl className="facts">
        <div>
          <dt>Status</dt>
          <dd>
            <StatusBadge status={a.status} />
          </dd>
        </div>
        <div>
          <dt>Domínio</dt>
          <dd>{a.domain ?? '—'}</dd>
        </div>
        <div>
          <dt>Empresas</dt>
          <dd>{usageText(a.usage.companies, a.limits.companies)}</dd>
        </div>
        <div>
          <dt>Números</dt>
          <dd>{usageText(a.usage.numbers, a.limits.numbers)}</dd>
        </div>
        <div>
          <dt>Usuários</dt>
          <dd>{usageText(a.usage.users, a.limits.users)}</dd>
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
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [self, setSelf] = useState(false);
  const { error, setError, busy, run } = useRunner();

  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const limits = limitsFrom(f);
    if (!limits) return setError('Os limites precisam ser números inteiros.');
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
      label="Nova agência"
      title="Nova agência"
      onClose={onClose}
      footer={
        <>
          <button className="primary" type="submit" form="new-agency" disabled={busy}>
            {busy ? 'Criando…' : 'Criar agência'}
          </button>
          <button type="button" onClick={onClose}>
            Cancelar
          </button>
        </>
      }
    >
      <form id="new-agency" className="stack" onSubmit={create} aria-label="Nova agência">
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
        <Switch label="Eu serei o master desta agência" checked={self} onChange={setSelf} />
        {!self && (
          <label>
            E-mail do primeiro master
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
    const limits = limitsFrom(f);
    if (!limits) return setError('Os limites precisam ser números inteiros.');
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
      <form className="stack" onSubmit={(e) => void save(e)} aria-label="Editar agência">
        <label>
          Nome
          <input name="name" defaultValue={a.name} required maxLength={80} />
        </label>
        <div className="limits">
          <LimitInputs limits={a.limits} />
        </div>
        <label>
          Domínio próprio
          <input name="domain" defaultValue={a.domain ?? ''} maxLength={253} />
          <span className="muted">
            {domainsOn
              ? 'Ex.: painel.suaagencia.com.br. O master da agência também pode cadastrar o domínio e acompanhar o DNS em Equipe › Marca.'
              : 'Ex.: painel.suaagencia.com.br. Depois de salvar, siga o guia de instalação para apontar o DNS e ativar o HTTPS.'}
          </span>
        </label>
        <div className="row-actions">
          <button type="submit" className="primary" disabled={busy}>
            {busy ? 'Salvando…' : 'Salvar'}
          </button>
        </div>
      </form>
      <ErrorLine error={error} />
      <form
        className="stack"
        onSubmit={(e) => void newMasterLink(e)}
        aria-label="Novo link de master"
      >
        <label>
          E-mail do master
          <input name="email" type="email" required />
        </label>
        <div className="row-actions">
          <button type="submit" disabled={busy}>
            Gerar link de master
          </button>
        </div>
      </form>
      <div className="row-actions danger-zone">
        <StatusBadge status={a.status} />
        {a.status === 'active' ? (
          <ConfirmButton
            label="Bloquear"
            question={`Bloquear ${a.name}? As pessoas da agência perdem o acesso e os números de WhatsApp ficam pausados até o desbloqueio.`}
            onConfirm={() => setStatus(`/admin/agencies/${a.id}/block`)}
          />
        ) : (
          <button type="button" onClick={() => void setStatus(`/admin/agencies/${a.id}/unblock`)}>
            Desbloquear
          </button>
        )}
      </div>
    </div>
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
              <td>{found.agencies.length === 0 ? 'Nenhuma' : rolesText(found.agencies)}</td>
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

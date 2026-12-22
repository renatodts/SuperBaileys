'use client';

import { Card } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import {
  companiesToAdd,
  type InviteRole,
  invitableRoles,
  inviteLink,
  levelLayout,
  ONCE_NOTE,
  RESET_NOTE,
  ROLE_LABEL,
  resetLink,
  soleCompany,
} from '../../lib/accounts';
import { DEFAULT_BRAND, domainLink } from '../../lib/brand';
import { api, uploadFile } from '../../lib/client';
import { managedCompanies } from '../../lib/quick-replies';
import type { Me } from '../../lib/types';
import { AuditList } from '../audit';
import { TopBar } from '../chrome';
import { ConfirmButton, ErrorLine, Modal, OnceLink, Tabs, useRunner } from '../ui';
import { DomainCard } from './domain-card';
import { QueuesAdmin } from './queues';
import { QuickRepliesAdmin } from './quick-replies';

interface Company {
  id: string;
  name: string;
  status: 'active' | 'archived';
  members: number;
  isDefault: boolean;
}
interface Member {
  id: string;
  name: string;
  email: string | null;
  master: boolean;
  companies: { id: string; name: string; role: 'admin' | 'agent' }[];
}
interface Invitation {
  id: string;
  email: string;
  role: InviteRole;
  company: { id: string; name: string } | null;
  invitedBy: string | null;
  expiresAt: string;
  state: 'pending' | 'expired';
}

type Tab = 'companies' | 'people' | 'invitations' | 'queues' | 'quick-replies' | 'brand' | 'audit';

interface BrandingSettings {
  appName: string | null;
  color: string | null;
  logoUrl: string | null;
  domain: string | null;
}

/** "Equipe" (05-accounts S4, S5, criteria 17-24, 28, 30, 33). */
export function Team({ me }: { me: Me }) {
  const master = me.isMaster;
  const [tab, setTab] = useState<Tab>(master ? 'companies' : 'people');
  const [companies, setCompanies] = useState<Company[] | null>(null);
  const [link, setLink] = useState<{ url: string; note: string } | null>(null);
  const [settings, setSettings] = useState<BrandingSettings | null>(null);
  const { error, setError, busy, run } = useRunner();

  // `/team?tab=quick-replies`: the message box links here (57-inbox-replies); Numbers links to
  // the queues (58-inbox-queues)
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('tab');
    if (wanted === 'quick-replies' || wanted === 'queues') setTab(wanted);
  }, []);

  const loadCompanies = useCallback(async () => {
    const r = await api<Company[]>('/account/companies').catch(() => null);
    if (r) setCompanies(r);
  }, []);
  useEffect(() => {
    void loadCompanies();
  }, [loadCompanies]);
  // 06-white-label: the master's brand settings, and the domain for second links (criterion 24)
  useEffect(() => {
    if (!master) return;
    api<BrandingSettings>('/account/branding')
      .then(setSettings)
      .catch(() => undefined);
  }, [master]);

  const setDomain = useCallback(
    (domain: string | null) =>
      setSettings((s) => (s && s.domain !== domain ? { ...s, domain } : s)),
    [],
  );

  const tabs: { id: Tab; label: string }[] = master
    ? [
        { id: 'companies', label: 'Empresas' },
        { id: 'people', label: 'Pessoas' },
        { id: 'invitations', label: 'Convites' },
        { id: 'queues', label: 'Filas' },
        { id: 'quick-replies', label: 'Respostas rápidas' },
        { id: 'brand', label: 'Marca' },
        { id: 'audit', label: 'Auditoria' },
      ]
    : [
        { id: 'people', label: 'Pessoas' },
        { id: 'invitations', label: 'Convites' },
        { id: 'queues', label: 'Filas' },
        { id: 'quick-replies', label: 'Respostas rápidas' },
      ];
  const showInvite = (token: string) =>
    setLink({ url: inviteLink(window.location.origin, token), note: ONCE_NOTE });
  const showReset = (token: string) =>
    setLink({ url: resetLink(window.location.origin, token), note: RESET_NOTE });

  return (
    <div className="app">
      <TopBar me={me} current="team" />
      <main className="page">
        <h1>Equipe</h1>
        <Tabs
          tabs={tabs}
          value={tab}
          onChange={(t) => {
            // 29-accounts-security criterion 17: an error belongs to the tab it came from
            setError(null);
            setTab(t);
          }}
        />
        <ErrorLine error={error} />
        {link && (
          <OnceLink
            url={link.url}
            altUrl={domainLink(settings?.domain, link.url)}
            note={link.note}
            onClose={() => setLink(null)}
          />
        )}
        {tab === 'companies' && master && (
          <Companies list={companies} reload={loadCompanies} run={run} />
        )}
        {tab === 'people' && (
          <People
            me={me}
            companies={companies ?? []}
            run={run}
            busy={busy}
            onInvite={showInvite}
            onReset={showReset}
          />
        )}
        {tab === 'invitations' && <Invitations run={run} onInvite={showInvite} />}
        {tab === 'queues' && <QueuesAdmin companies={managedCompanies(me)} userId={me.user.id} />}
        {tab === 'quick-replies' && (
          <QuickRepliesAdmin companies={managedCompanies(me)} userId={me.user.id} />
        )}
        {tab === 'brand' && master && settings && (
          <BrandTab settings={settings} onChange={setSettings} onDomain={setDomain} />
        )}
        {tab === 'audit' && master && <AuditList path="/account/audit" showAgency={false} />}
      </main>
    </div>
  );
}

type Run = ReturnType<typeof useRunner>['run'];

function Companies({
  list,
  reload,
  run,
}: {
  list: Company[] | null;
  reload: () => Promise<void>;
  run: Run;
}) {
  const [dialog, setDialog] = useState<
    { kind: 'new' } | { kind: 'rename'; company: Company } | null
  >(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function act(path: string) {
    // the badge shows the result; success lines are only the ones the plan lists (review F1)
    await run(() => api(path, { method: 'POST' }));
    await reload();
  }

  const layout = levelLayout(list?.length ?? 0);
  const addButton = (
    <button
      type="button"
      onClick={() => {
        setNotice(null);
        setDialog({ kind: 'new' });
      }}
    >
      Adicionar empresa
    </button>
  );
  const actions = (c: Company) => (
    <div className="actions">
      <button
        type="button"
        aria-label={`Renomear ${c.name}`}
        onClick={() => {
          setNotice(null);
          setDialog({ kind: 'rename', company: c });
        }}
      >
        Renomear
      </button>
      {c.status === 'active' ? (
        <ConfirmButton
          label="Arquivar"
          question={`Arquivar ${c.name}? Os atendentes perdem o acesso a ela e os números ficam pausados.`}
          onConfirm={() => act(`/account/companies/${c.id}/archive`)}
        />
      ) : (
        <button type="button" onClick={() => void act(`/account/companies/${c.id}/unarchive`)}>
          Desarquivar
        </button>
      )}
    </div>
  );

  return (
    <section>
      {notice && (
        <p className="ok" role="status">
          {notice}
        </p>
      )}
      {!list && <p className="muted">Carregando empresas…</p>}
      {list && layout === 'single' && list[0] && (
        // 45-default-org criterion 10: one company is a card, not a table
        <>
          <Card title={list[0].name} label={`Empresa ${list[0].name}`} actions={actions(list[0])}>
            <dl className="facts">
              <div>
                <dt>Pessoas</dt>
                <dd>{list[0].members}</dd>
              </div>
              {list[0].status === 'archived' && (
                <div>
                  <dt>Status</dt>
                  <dd>
                    <span className="badge warn">Arquivada</span>
                  </dd>
                </div>
              )}
            </dl>
          </Card>
          <p className="add-level">{addButton}</p>
        </>
      )}
      {list && layout !== 'single' && (
        <Card title="Empresas" actions={addButton}>
          {layout === 'empty' ? (
            <p className="empty">Nenhuma empresa ainda.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Empresa</th>
                  <th>Pessoas</th>
                  <th>Ações</th>
                </tr>
              </thead>
              <tbody>
                {list.map((c) => (
                  <tr key={c.id} className={c.status === 'archived' ? 'archived' : undefined}>
                    <td data-label="Empresa">
                      {c.name} {c.isDefault && <span className="badge">Principal</span>}{' '}
                      {c.status === 'archived' && <span className="badge warn">Arquivada</span>}
                    </td>
                    <td data-label="Pessoas">{c.members}</td>
                    <td data-label="Ações">{actions(c)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
      {dialog && (
        <CompanyDialog
          company={dialog.kind === 'rename' ? dialog.company : null}
          onClose={() => setDialog(null)}
          onDone={async (text) => {
            setDialog(null);
            setNotice(text);
            await reload();
          }}
        />
      )}
    </section>
  );
}

/** "Nova empresa" and "Renomear empresa" (05-accounts criteria 13, 17; 45-default-org 14-16). */
function CompanyDialog({
  company,
  onClose,
  onDone,
}: {
  company: Company | null;
  onClose: () => void;
  onDone: (text: string) => Promise<void>;
}) {
  const { error, busy, run } = useRunner();
  const title = company ? 'Renomear empresa' : 'Nova empresa';

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get('name') ?? '');
    const r = await run(() =>
      company
        ? api(`/account/companies/${company.id}`, { method: 'PATCH', body: { name } })
        : api('/account/companies', { method: 'POST', body: { name } }),
    );
    if (r) await onDone(company ? 'Empresa renomeada.' : 'Empresa criada.');
  }

  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="primary" type="submit" form="company-form" disabled={busy}>
            {busy ? 'Salvando…' : company ? 'Salvar' : 'Criar empresa'}
          </button>
          <button type="button" onClick={onClose}>
            Cancelar
          </button>
        </>
      }
    >
      <form id="company-form" className="stack" onSubmit={submit} aria-label={title}>
        <label>
          Nome da empresa
          <input name="name" required maxLength={80} defaultValue={company?.name ?? ''} />
        </label>
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

function People({
  me,
  companies,
  run,
  busy,
  onInvite,
  onReset,
}: {
  me: Me;
  companies: Company[];
  run: Run;
  busy: boolean;
  onInvite: (token: string) => void;
  onReset: (token: string) => void;
}) {
  const master = me.isMaster;
  const [list, setList] = useState<Member[] | null>(null);
  const [role, setRole] = useState<InviteRole>(master ? 'agent' : 'agent');
  const [adding, setAdding] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const { error: inviteError, busy: inviteBusy, run: inviteRun } = useRunner();
  const active = companies.filter((c) => c.status === 'active');
  const adminOf = new Set(me.companies.filter((c) => c.role === 'admin').map((c) => c.id));

  const load = useCallback(async () => {
    const r = await api<Member[]>('/account/members').catch(() => null);
    if (r) setList(r);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function invite(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const r = await inviteRun(() =>
      api<{ token: string }>('/account/invitations', {
        method: 'POST',
        body: {
          email: String(f.get('email') ?? ''),
          role,
          ...(role === 'master'
            ? {}
            : { companyId: sole ? sole.id : String(f.get('companyId') ?? '') }),
        },
      }),
    );
    if (r) {
      setInviting(false);
      onInvite(r.token);
    }
  }
  async function call(method: 'PUT' | 'DELETE' | 'POST', path: string, body?: unknown) {
    await run(() => api(path, { method, ...(body ? { body } : {}) }));
    await load();
  }
  /** Own step-down or leave (29-accounts-security criteria 12, 13): access changes, so reload. */
  async function selfChange(method: 'PUT' | 'DELETE', companyId: string) {
    const ok = await run(async () => {
      await api(`/account/companies/${companyId}/members/${me.user.id}`, {
        method,
        ...(method === 'PUT' ? { body: { role: 'agent' } } : {}),
      });
      return true;
    });
    if (ok) window.location.reload();
  }
  async function reset(userId: string) {
    const r = await run(() =>
      api<{ token: string }>(`/account/members/${userId}/password-reset`, { method: 'POST' }),
    );
    if (r) onReset(r.token);
  }
  async function addTo(e: React.FormEvent<HTMLFormElement>, userId: string) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    await call('PUT', `/account/companies/${String(f.get('companyId'))}/members/${userId}`, {
      role: String(f.get('role')),
    });
    setAdding(null);
  }

  const inviteCompanies = master ? active : active.filter((c) => adminOf.has(c.id));
  const sole = soleCompany(inviteCompanies);
  // 45-default-org criterion 11: with one active company the company name says nothing
  const oneCompany = active.length === 1;

  return (
    <section>
      <p className="add-level top">
        <button type="button" className="primary" onClick={() => setInviting(true)}>
          Convidar pessoa
        </button>
      </p>
      {inviting && (
        <Modal
          label="Convidar pessoa"
          title="Convidar pessoa"
          onClose={() => setInviting(false)}
          footer={
            <>
              <button
                type="submit"
                form="invite-form"
                className="primary"
                disabled={inviteBusy || (role !== 'master' && inviteCompanies.length === 0)}
              >
                {inviteBusy ? 'Convidando…' : 'Convidar'}
              </button>
              <button type="button" onClick={() => setInviting(false)}>
                Cancelar
              </button>
            </>
          }
        >
          <form id="invite-form" className="stack" onSubmit={invite} aria-label="Convidar">
            <label>
              E-mail
              <input name="email" type="email" required />
            </label>
            <label>
              Papel
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as InviteRole)}
                name="role"
              >
                {invitableRoles(master).map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
              </select>
            </label>
            {/* 45-default-org criterion 11: one company to choose from needs no select */}
            {role !== 'master' && !sole && (
              <label>
                Empresa
                <select name="companyId" required>
                  {inviteCompanies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <ErrorLine error={inviteError} />
          </form>
        </Modal>
      )}
      <h2>Pessoas</h2>
      {list && list.length === 0 && (
        <p className="empty">Ninguém na equipe ainda. Use “Convidar pessoa” para começar.</p>
      )}
      {list && list.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Pessoa</th>
              <th>Acesso</th>
              {master && <th>Ações</th>}
            </tr>
          </thead>
          <tbody>
            {list.map((m) => (
              <tr key={m.id}>
                <td data-label="Pessoa">
                  {m.name}
                  {m.email && (
                    <>
                      <br />
                      <span className="muted">{m.email}</span>
                    </>
                  )}
                </td>
                <td data-label="Acesso">
                  {m.master && <span className="badge">Master</span>}
                  {m.companies.map((c) => (
                    <div key={c.id} className="row-actions">
                      {!oneCompany && <span>{c.name}:</span>}
                      {master ? (
                        <select
                          aria-label={`Papel de ${m.name} em ${c.name}`}
                          value={c.role}
                          onChange={(e) =>
                            void call('PUT', `/account/companies/${c.id}/members/${m.id}`, {
                              role: e.target.value,
                            })
                          }
                        >
                          <option value="admin">{ROLE_LABEL.admin}</option>
                          <option value="agent">{ROLE_LABEL.agent}</option>
                        </select>
                      ) : (
                        <span>{ROLE_LABEL[c.role]}</span>
                      )}
                      {!master && m.id === me.user.id && c.role === 'admin' && (
                        <>
                          <ConfirmButton
                            label="Passar para atendente"
                            question={`Passar para atendente em ${c.name}? Você deixa de gerenciar a equipe dessa empresa.`}
                            confirmLabel="Passar para atendente"
                            onConfirm={() => selfChange('PUT', c.id)}
                          />
                          <ConfirmButton
                            label="Sair da empresa"
                            question={`Sair de ${c.name}? Você perde o acesso a essa empresa, e as conversas que você atende lá voltam para a fila.`}
                            confirmLabel="Sair"
                            onConfirm={() => selfChange('DELETE', c.id)}
                          />
                        </>
                      )}
                      {(master || (c.role === 'agent' && adminOf.has(c.id))) && (
                        <ConfirmButton
                          label="Remover da empresa"
                          question={`Remover ${m.name} de ${c.name}? As conversas que essa pessoa atende lá voltam para a fila.`}
                          confirmLabel="Remover"
                          onConfirm={() =>
                            call('DELETE', `/account/companies/${c.id}/members/${m.id}`)
                          }
                        />
                      )}
                    </div>
                  ))}
                </td>
                {master && (
                  <td data-label="Ações">
                    <div className="actions">
                      {companiesToAdd(active, m).length > 0 && (
                        <button
                          type="button"
                          onClick={() => setAdding(adding === m.id ? null : m.id)}
                        >
                          Adicionar a empresa
                        </button>
                      )}
                      {m.master ? (
                        <ConfirmButton
                          label="Remover de master"
                          question={`Tirar ${m.name} de master da agência?`}
                          confirmLabel="Remover"
                          onConfirm={() => call('DELETE', `/account/masters/${m.id}`)}
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={() => void call('POST', `/account/masters/${m.id}`)}
                        >
                          Tornar master
                        </button>
                      )}
                      <button type="button" onClick={() => void reset(m.id)}>
                        Gerar link de nova senha
                      </button>
                    </div>
                    {adding === m.id && (
                      <form
                        className="inline"
                        onSubmit={(e) => void addTo(e, m.id)}
                        aria-label="Adicionar a empresa"
                      >
                        <select name="companyId" aria-label="Empresa" required>
                          {companiesToAdd(active, m).map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                        <select name="role" aria-label="Papel" defaultValue="agent">
                          <option value="admin">{ROLE_LABEL.admin}</option>
                          <option value="agent">{ROLE_LABEL.agent}</option>
                        </select>
                        <button type="submit" className="primary" disabled={busy}>
                          Adicionar
                        </button>
                      </form>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Invitations({ run, onInvite }: { run: Run; onInvite: (token: string) => void }) {
  const [list, setList] = useState<Invitation[] | null>(null);
  const load = useCallback(async () => {
    const r = await api<Invitation[]>('/account/invitations').catch(() => null);
    if (r) setList(r);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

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
    if (r) onInvite(r.token);
    await load();
  }

  if (!list) return null;
  if (list.length === 0) return <p className="empty">Nenhum convite pendente.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>E-mail</th>
          <th>Papel</th>
          <th>Empresa</th>
          <th>Convidado por</th>
          <th>Vale até</th>
          <th>Ações</th>
        </tr>
      </thead>
      <tbody>
        {list.map((i) => (
          <tr key={i.id}>
            <td data-label="E-mail">{i.email}</td>
            <td data-label="Papel">{ROLE_LABEL[i.role]}</td>
            <td data-label="Empresa">{i.company?.name ?? '—'}</td>
            <td data-label="Convidado por">{i.invitedBy ?? 'Plataforma'}</td>
            <td data-label="Vale até">
              {i.state === 'expired' ? (
                <span className="badge warn">Expirado</span>
              ) : (
                new Date(i.expiresAt).toLocaleDateString('pt-BR')
              )}
            </td>
            <td data-label="Ações">
              <div className="actions">
                {i.state === 'expired' ? (
                  <button type="button" onClick={() => void renew(i)}>
                    Gerar novo link
                  </button>
                ) : (
                  <ConfirmButton
                    label="Cancelar convite"
                    question={`Cancelar o convite de ${i.email}? O link deixa de funcionar.`}
                    onConfirm={() => revoke(i.id)}
                  />
                )}
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** "Marca" (06-white-label S1, S2, criteria 8, 14). Saving reloads the page with the new brand. */
function BrandTab({
  settings,
  onChange,
  onDomain,
}: {
  settings: BrandingSettings;
  onChange: (s: BrandingSettings) => void;
  /** The live domain, for the second copy of one-time links; stable between renders. */
  onDomain: (domain: string | null) => void;
}) {
  const [appName, setAppName] = useState(settings.appName ?? '');
  const [color, setColor] = useState(settings.color ?? DEFAULT_BRAND.color);
  const { error, busy, run } = useRunner();

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const r = await run(() =>
      api<BrandingSettings>('/account/branding', {
        method: 'PATCH',
        body: { appName: appName.trim() || null, color },
      }),
    );
    if (r) window.location.reload();
  }
  async function reset() {
    const r = await run(() =>
      api<BrandingSettings>('/account/branding', {
        method: 'PATCH',
        body: { appName: null, color: null },
      }),
    );
    if (r) window.location.reload();
  }
  async function upload(file: File) {
    const r = await run(() =>
      uploadFile<BrandingSettings>('/account/branding/logo', file, {}, 'PUT'),
    );
    if (r) onChange(r);
  }
  async function removeLogo() {
    const r = await run(() =>
      api<BrandingSettings>('/account/branding/logo', { method: 'DELETE' }),
    );
    if (r) onChange(r);
  }

  return (
    <section className="brand-settings">
      <ErrorLine error={error} />
      <form className="inline" onSubmit={save} aria-label="Marca">
        <label>
          Nome do app
          <input
            value={appName}
            placeholder={DEFAULT_BRAND.appName}
            maxLength={40}
            onChange={(e) => setAppName(e.target.value)}
          />
        </label>
        <label>
          Cor principal
          <span className="color-field">
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
            <input
              aria-label="Cor em hexadecimal"
              value={color}
              size={8}
              maxLength={7}
              onChange={(e) => setColor(e.target.value)}
            />
          </span>
        </label>
        <div className="brand-preview" style={{ '--brand': color } as React.CSSProperties}>
          <button type="button" className="primary" tabIndex={-1}>
            Botão
          </button>
          <span className="preview-link">Exemplo de link</span>
        </div>
        <button type="submit" className="primary" disabled={busy}>
          Salvar
        </button>
        <button type="button" disabled={busy} onClick={() => void reset()}>
          Voltar ao padrão
        </button>
      </form>
      <h2>Logo</h2>
      {settings.logoUrl ? (
        // biome-ignore lint/performance/noImgElement: same-origin logo preview
        <img className="logo-preview" src={settings.logoUrl} alt="Logo atual" />
      ) : (
        <p className="muted">Sem logo. O nome do app aparece sozinho.</p>
      )}
      <div className="row-actions">
        <label className="button">
          Enviar logo
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="sr"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void upload(f);
            }}
          />
        </label>
        {settings.logoUrl && (
          <ConfirmButton
            label="Remover logo"
            question="Remover o logo? O nome do app passa a aparecer sozinho."
            onConfirm={removeLogo}
          />
        )}
      </div>
      <p className="muted">PNG, JPEG ou WebP de até 512 KB.</p>
      <DomainCard onLive={onDomain} />
    </section>
  );
}

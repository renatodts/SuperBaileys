'use client';

import { Card, CardSection } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/client';
import {
  DOMAIN_STATUS,
  type DomainRecord,
  type DomainStatus,
  type DomainView,
  domainNextStep,
  domainProblemText,
  looksLikeRoot,
  needsCheck,
} from '../../lib/domains';
import { ConfirmButton, ErrorLine, Modal, useRunner } from '../ui';

const CHECK_EVERY_MS = 15_000;

/** "Domínio próprio" (52-agency-domains S3): register, follow the DNS and the HTTPS, remove. */
export function DomainCard({ onLive }: { onLive: (domain: string | null) => void }) {
  const [view, setView] = useState<DomainView | null>(null);
  const [adding, setAdding] = useState(false);
  const [checking, setChecking] = useState(false);
  const inFlight = useRef(false);
  /** Grows with every change the person makes; a check that started before one is stale. */
  const edits = useRef(0);
  const { error, setError, busy, run } = useRunner();

  const show = useCallback(
    (v: DomainView) => {
      setView(v);
      onLive(v.live?.domain ?? null);
    },
    [onLive],
  );
  const check = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    const at = edits.current;
    setChecking(true);
    try {
      const v = await api<DomainView>('/account/domain/check', { method: 'POST' });
      if (at === edits.current) show(v);
    } catch {
      // the last state stays; the next check tries again
    } finally {
      inFlight.current = false;
      setChecking(false);
    }
  }, [show]);

  useEffect(() => {
    let gone = false;
    api<DomainView>('/account/domain')
      .then((v) => {
        if (gone) return;
        show(v);
        if (v.claim || v.live) void check();
      })
      .catch(() => {
        if (!gone) setError('Não foi possível carregar o domínio. Atualize a página.');
      });
    return () => {
      gone = true;
    };
  }, [check, show, setError]);

  const pending = needsCheck(view);
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void check();
    }, CHECK_EVERY_MS);
    return () => clearInterval(t);
  }, [pending, check]);

  async function change(call: () => Promise<DomainView>) {
    const v = await run(call);
    if (!v) return false;
    edits.current++;
    show(v);
    return true;
  }
  const remove = (domain: string) =>
    change(() =>
      api<DomainView>(`/account/domain/${encodeURIComponent(domain)}`, { method: 'DELETE' }),
    );

  if (!view) {
    return (
      <Card title="Domínio próprio">
        {error ? <ErrorLine error={error} /> : <p className="muted">Carregando…</p>}
      </Card>
    );
  }
  const { live, claim, enabled } = view;
  return (
    <Card
      title="Domínio próprio"
      description="O painel no endereço da sua agência, com a sua marca."
      className="domain-card"
      actions={
        enabled && !claim ? (
          <button type="button" onClick={() => setAdding(true)}>
            {live ? 'Trocar domínio' : 'Cadastrar domínio'}
          </button>
        ) : undefined
      }
    >
      {!adding && <ErrorLine error={error} />}
      {live && (
        <CardSection>
          <p className="domain-line">
            <a href={`https://${live.domain}`} target="_blank" rel="noreferrer">
              {live.domain}
            </a>
            <StatusBadge status={live.status} />
          </p>
          <Problems problems={live.problems} />
          {enabled ? (
            <div className="row-actions">
              {live.status !== 'active' && <CheckButton checking={checking} onCheck={check} />}
              <ConfirmButton
                label="Remover domínio"
                question={`Remover ${live.domain}? Ele deixa de abrir o painel da sua agência. As pessoas passam a entrar pelo endereço principal.`}
                onConfirm={async () => {
                  await remove(live.domain);
                }}
              />
            </div>
          ) : (
            <p className="muted">Para trocar ou remover, peça ao administrador da instância.</p>
          )}
        </CardSection>
      )}
      {!live && !claim && (
        <p className="muted">
          {enabled
            ? 'Nenhum domínio cadastrado.'
            : 'Nenhum domínio. Peça ao administrador da instância para configurar.'}
        </p>
      )}
      {claim && (
        <CardSection>
          <p className="domain-line">
            <strong>{claim.domain}</strong>
            <StatusBadge status={claim.status} />
          </p>
          {domainNextStep(claim.status) && <p>{domainNextStep(claim.status)}</p>}
          <Problems problems={claim.problems} found={claim.found} />
          <Records records={claim.records} root={claim.root} />
          <div className="row-actions">
            <CheckButton checking={checking} onCheck={check} />
            <ConfirmButton
              label="Cancelar cadastro"
              question={`Cancelar o cadastro de ${claim.domain}? Para usar esse domínio depois, será preciso criar um novo registro TXT.`}
              confirmLabel="Sim, cancelar"
              onConfirm={async () => {
                await remove(claim.domain);
              }}
            />
          </div>
        </CardSection>
      )}
      {adding && (
        <AddDomain
          current={live?.domain ?? null}
          busy={busy}
          error={error}
          onClose={() => {
            setError(null);
            setAdding(false);
          }}
          onSave={async (domain) => {
            const ok = await change(() =>
              api<DomainView>('/account/domain', { method: 'PUT', body: { domain } }),
            );
            if (ok) setAdding(false);
          }}
        />
      )}
    </Card>
  );
}

function StatusBadge({ status }: { status: DomainStatus }) {
  const { label, tone } = DOMAIN_STATUS[status];
  return <span className={`badge${tone ? ` ${tone}` : ''}`}>{label}</span>;
}

function CheckButton({ checking, onCheck }: { checking: boolean; onCheck: () => Promise<void> }) {
  return (
    <button type="button" aria-busy={checking} onClick={() => void onCheck()}>
      {checking ? 'Verificando…' : 'Verificar agora'}
    </button>
  );
}

function Problems({ problems, found }: { problems: string[]; found?: string[] }) {
  if (problems.length === 0) return null;
  return (
    <ul className="domain-problems">
      {problems.map((p) => (
        <li key={p}>{domainProblemText(p, found)}</li>
      ))}
    </ul>
  );
}

function Records({ records, root }: { records: DomainRecord[]; root: boolean }) {
  const main = records.filter((r) => !r.alternative);
  const other = records.filter((r) => r.alternative);
  const full = records.some((r) => r.shortName === null);
  return (
    <>
      <p>Crie estes registros onde o DNS do seu domínio é gerenciado:</p>
      {main.map((r) => (
        <Record key={r.type} record={r} />
      ))}
      {root && (
        <p className="domain-warn">
          Este é o endereço principal do seu domínio. Se você já tem um site nele, o site deixa de
          abrir quando o registro A mudar. Prefira um subdomínio, como painel.suaagencia.com.br.
        </p>
      )}
      {other.map((r) => (
        <details key={r.type}>
          <summary>Seu provedor não aceita CNAME? Use o registro {r.type} no lugar dele</summary>
          <Record record={r} />
        </details>
      ))}
      {full && (
        <p className="muted">
          Alguns provedores completam o nome com o seu domínio. Nesse caso, digite só a parte que
          vem antes dele.
        </p>
      )}
    </>
  );
}

function Record({ record: r }: { record: DomainRecord }) {
  return (
    <dl className="domain-record">
      <div>
        <dt>Tipo</dt>
        <dd>{r.type}</dd>
      </div>
      <Copyable label="Nome" of={r.type} value={r.shortName ?? r.name} />
      <Copyable label="Valor" of={r.type} value={r.value} />
      <div>
        <dt>Situação</dt>
        <dd>
          <span className={r.found ? 'badge' : 'badge neutral'}>
            {r.found ? 'Encontrado' : 'Aguardando'}
          </span>
        </dd>
      </div>
    </dl>
  );
}

function Copyable({ label, of, value }: { label: string; of: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        <code>{value}</code>
        <button
          type="button"
          aria-label={`Copiar ${label.toLowerCase()} do registro ${of}`}
          onClick={() => {
            navigator.clipboard.writeText(value).then(
              () => setCopied(true),
              () => setCopied(false),
            );
          }}
        >
          {copied ? 'Copiado' : 'Copiar'}
        </button>
      </dd>
    </div>
  );
}

function AddDomain({
  current,
  busy,
  error,
  onClose,
  onSave,
}: {
  current: string | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (domain: string) => Promise<void>;
}) {
  const [domain, setDomain] = useState('');
  const title = current ? 'Trocar domínio' : 'Cadastrar domínio';
  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="primary" type="submit" form="add-domain" disabled={busy}>
            {busy ? 'Salvando…' : 'Continuar'}
          </button>
          <button type="button" onClick={onClose}>
            Cancelar
          </button>
        </>
      }
    >
      <form
        id="add-domain"
        className="stack"
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void onSave(domain);
        }}
      >
        <label>
          Domínio
          <input
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder="painel.suaagencia.com.br"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            inputMode="url"
            maxLength={253}
            required
          />
          <span className="muted">
            Use um subdomínio, como painel.suaagencia.com.br. O seu site continua onde está.
          </span>
        </label>
        {looksLikeRoot(domain) && (
          <p className="domain-warn">
            Este parece ser o endereço do seu site. Se continuar, o site que está nele deixa de
            abrir quando você mudar o DNS.
          </p>
        )}
        {current && (
          <p>
            {current} continua funcionando até o novo endereço ficar pronto. Depois disso, ele deixa
            de ser o painel da sua agência e as pessoas precisam usar o novo endereço.
          </p>
        )}
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

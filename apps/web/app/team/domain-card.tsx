'use client';

import { Card, CardSection } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/client';
import {
  type DomainRecord,
  type DomainStatus,
  type DomainView,
  domainNextStep,
  domainProblemText,
  domainStatuss,
  looksLikeRoot,
  needsCheck,
} from '../../lib/domains';
import { useT } from '../i18n';
import { ConfirmButton, ErrorLine, Modal, useRunner } from '../ui';

const CHECK_EVERY_MS = 15_000;

/**
 * "Domínio próprio" (52-agency-domains S3): register, follow the DNS and the HTTPS, remove. `base`
 * is `/account` for the agency or `/account/companies/<id>` (78-company-brand); give it as the key
 * too, so that another place starts clean.
 */
export function DomainCard({
  base,
  company,
  onLive,
}: {
  base: string;
  company: boolean;
  onLive: (domain: string | null) => void;
}) {
  const tr = useT();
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
      const v = await api<DomainView>(`${base}/domain/check`, { method: 'POST' });
      if (at === edits.current) show(v);
    } catch {
      // the last state stays; the next check tries again
    } finally {
      inFlight.current = false;
      setChecking(false);
    }
  }, [base, show]);

  useEffect(() => {
    let gone = false;
    api<DomainView>(`${base}/domain`)
      .then((v) => {
        if (gone) return;
        show(v);
        if (v.claim || v.live) void check();
      })
      .catch(() => {
        if (!gone) setError(tr('domains.couldntLoadTheDomainRefreshThe'));
      });
    return () => {
      gone = true;
    };
  }, [base, check, show, setError, tr]);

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
      api<DomainView>(`${base}/domain/${encodeURIComponent(domain)}`, { method: 'DELETE' }),
    );

  if (!view) {
    return (
      <Card title={tr('domains.customDomain')}>
        {error ? <ErrorLine error={error} /> : <p className="muted">{tr('common.loading')}</p>}
      </Card>
    );
  }
  const { live, claim, enabled } = view;
  return (
    <Card
      title={tr('domains.customDomain')}
      description={tr('domains.thePanelAtYourOwnAddress')}
      className="domain-card"
      actions={
        enabled && !claim ? (
          <button type="button" onClick={() => setAdding(true)}>
            {live ? tr('domains.changeDomain') : tr('domains.registerDomain')}
          </button>
        ) : undefined
      }
    >
      {!adding && <ErrorLine error={error} />}
      {company && (enabled || live) && (
        <p className="muted">{tr('domains.whoSignsInOnACompanyDomain')}</p>
      )}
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
                label={tr('domains.removeDomain')}
                question={tr('domains.removeDomainItStopsOpeningYour', { domain: live.domain })}
                onConfirm={async () => {
                  await remove(live.domain);
                }}
              />
            </div>
          ) : (
            <p className="muted">{tr('domains.toChangeOrRemoveItAsk')}</p>
          )}
        </CardSection>
      )}
      {!live && !claim && (
        <p className="muted">
          {enabled
            ? tr('domains.noDomainRegistered')
            : company
              ? tr('domains.companyDomainsUnavailable')
              : tr('domains.noDomainAskTheInstanceAdministrator')}
        </p>
      )}
      {claim && (
        <CardSection>
          <p className="domain-line">
            <strong>{claim.domain}</strong>
            <StatusBadge status={claim.status} />
          </p>
          {domainNextStep(tr, claim.status) && <p>{domainNextStep(tr, claim.status)}</p>}
          <Problems problems={claim.problems} found={claim.found} />
          <Records records={claim.records} root={claim.root} />
          <div className="row-actions">
            <CheckButton checking={checking} onCheck={check} />
            <ConfirmButton
              label={tr('domains.cancelRegistration')}
              question={tr('domains.cancelTheRegistrationOfDomainTo', { domain: claim.domain })}
              confirmLabel={tr('domains.yesCancel')}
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
              api<DomainView>(`${base}/domain`, { method: 'PUT', body: { domain } }),
            );
            if (ok) setAdding(false);
          }}
        />
      )}
    </Card>
  );
}

function StatusBadge({ status }: { status: DomainStatus }) {
  const tr = useT();
  const { label, tone } = domainStatuss(tr)[status];
  return <span className={`badge${tone ? ` ${tone}` : ''}`}>{label}</span>;
}

function CheckButton({ checking, onCheck }: { checking: boolean; onCheck: () => Promise<void> }) {
  const tr = useT();
  return (
    <button type="button" aria-busy={checking} onClick={() => void onCheck()}>
      {checking ? tr('domains.checking') : tr('domains.checkNow')}
    </button>
  );
}

function Problems({ problems, found }: { problems: string[]; found?: string[] }) {
  const tr = useT();
  if (problems.length === 0) return null;
  return (
    <ul className="domain-problems">
      {problems.map((p) => (
        <li key={p}>{domainProblemText(tr, p, found)}</li>
      ))}
    </ul>
  );
}

function Records({ records, root }: { records: DomainRecord[]; root: boolean }) {
  const tr = useT();
  const main = records.filter((r) => !r.alternative);
  const other = records.filter((r) => r.alternative);
  const full = records.some((r) => r.shortName === null);
  return (
    <>
      <p>{tr('domains.createTheseRecordsWhereYourDomains')}</p>
      {main.map((r) => (
        <Record key={r.type} record={r} />
      ))}
      {root && <p className="domain-warn">{tr('domains.thisIsYourDomainsMainAddress')}</p>}
      {other.map((r) => (
        <details key={r.type}>
          <summary>{tr('domains.yourProviderDoesntAcceptCnameUse', { type: r.type })} </summary>
          <Record record={r} />
        </details>
      ))}
      {full && <p className="muted">{tr('domains.someProvidersCompleteTheNameWith')}</p>}
    </>
  );
}

function Record({ record: r }: { record: DomainRecord }) {
  const tr = useT();
  return (
    <dl className="domain-record">
      <div>
        <dt>{tr('common.type')}</dt>
        <dd>{r.type}</dd>
      </div>
      <Copyable label={tr('common.name')} of={r.type} value={r.shortName ?? r.name} />
      <Copyable label={tr('common.value')} of={r.type} value={r.value} />
      <div>
        <dt>{tr('domains.state')}</dt>
        <dd>
          <span className={r.found ? 'badge' : 'badge neutral'}>
            {r.found ? tr('domains.found') : tr('common.waiting')}
          </span>
        </dd>
      </div>
    </dl>
  );
}

function Copyable({ label, of, value }: { label: string; of: string; value: string }) {
  const tr = useT();
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        <code>{value}</code>
        <button
          type="button"
          aria-label={tr('domains.copyTheTolowercaseOfTheOf', {
            toLowerCase: label.toLowerCase(),
            of,
          })}
          onClick={() => {
            navigator.clipboard.writeText(value).then(
              () => setCopied(true),
              () => setCopied(false),
            );
          }}
        >
          {copied ? tr('common.copied') : tr('common.copy')}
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
  const tr = useT();
  const [domain, setDomain] = useState('');
  const title = current ? tr('domains.changeDomain') : tr('domains.registerDomain');
  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="primary" type="submit" form="add-domain" disabled={busy}>
            {busy ? tr('common.saving') : tr('domains.continue')}
          </button>
          <button type="button" onClick={onClose}>
            {tr('common.cancel')}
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
          {tr('domains.domain')}
          <input
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder={tr('domains.panelYourcompanyCom')}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            inputMode="url"
            maxLength={253}
            required
          />
          <span className="muted">{tr('domains.useASubdomainLikePanelYourcompany')}</span>
        </label>
        {looksLikeRoot(domain) && (
          <p className="domain-warn">{tr('domains.thisLooksLikeYourSitesAddress')}</p>
        )}
        {current && <p>{tr('domains.currentKeepsWorkingUntilTheNew', { current })}</p>}
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

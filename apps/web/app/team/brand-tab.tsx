'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, uploadFile } from '../../lib/client';
import { managedCompanies } from '../../lib/quick-replies';
import type { Me } from '../../lib/types';
import { useCompanyChoice } from '../company-choice';
import { useT } from '../i18n';
import { ConfirmButton, ErrorLine, useRunner } from '../ui';
import { DomainCard } from './domain-card';

export interface BrandingSettings {
  appName: string | null;
  color: string | null;
  logoUrl: string | null;
  domain: string | null;
  /** What shows where it sets nothing: the agency's for a company, the product's for an agency. */
  inherited: { appName: string; color: string };
}

/** The picker's value for the brand every company starts from; only masters edit it. */
const AGENCY = 'agency';

/**
 * "Marca" (06-white-label, 78-company-brand criterion 13): the brand and domain of a company this
 * person administers or, for a master, the agency's default. `/team?tab=brand&company=<id>` opens it.
 */
export function BrandTab({
  me,
  onDomain,
}: {
  me: Me;
  /** The live domain of a company (or of the agency, null) changed; stable between renders. */
  onDomain: (companyId: string | null, domain: string | null) => void;
}) {
  const tr = useT();
  const companies = managedCompanies(me);
  // the tab never renders on the server: the page opens on another one
  const [wanted] = useState(() => new URLSearchParams(window.location.search).get('company'));
  const [agency, setAgency] = useState(
    me.isMaster && (wanted === AGENCY || companies.length === 0),
  );
  const [chosen, setChosen] = useCompanyChoice(me.user.id, companies, wanted);
  const companyId = agency ? null : chosen;
  const options = [
    ...companies.map((c) => ({ id: c.id, name: c.name })),
    ...(me.isMaster ? [{ id: AGENCY, name: tr('team.agencyDefault') }] : []),
  ];

  return (
    <section className="brand-settings">
      <div className="brand-place">
        {options.length > 1 ? (
          <label>
            {tr('team.brandOf')}
            <select
              value={agency ? AGENCY : chosen}
              onChange={(e) => {
                const id = e.target.value;
                setAgency(id === AGENCY);
                if (id !== AGENCY) setChosen(id);
              }}
            >
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <h2>{options[0]?.name}</h2>
        )}
        <p className="muted">{agency ? tr('team.agencyBrandNote') : tr('team.companyBrandNote')}</p>
      </div>
      {companyId !== '' && (
        <PlaceBrand key={companyId ?? AGENCY} companyId={companyId} onDomain={onDomain} />
      )}
    </section>
  );
}

/** Saving reloads the page, on the same place, with the new brand. */
function PlaceBrand({
  companyId,
  onDomain,
}: {
  companyId: string | null;
  onDomain: (companyId: string | null, domain: string | null) => void;
}) {
  const tr = useT();
  const base = companyId ? `/account/companies/${companyId}` : '/account';
  const [settings, setSettings] = useState<BrandingSettings | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let gone = false;
    api<BrandingSettings>(`${base}/branding`)
      .then((s) => {
        if (!gone) setSettings(s);
      })
      .catch(() => {
        if (!gone) setFailed(true);
      });
    return () => {
      gone = true;
    };
  }, [base]);
  const known = settings?.domain;
  const onLive = useCallback(
    (domain: string | null) => {
      if (known === undefined || domain === known) return;
      setSettings((s) => s && { ...s, domain });
      onDomain(companyId, domain);
    },
    [known, companyId, onDomain],
  );

  if (!settings) {
    return failed ? (
      <ErrorLine error={tr('team.couldntLoadTheBrand')} />
    ) : (
      <p className="muted">{tr('common.loading')}</p>
    );
  }
  return (
    <>
      <BrandForm base={base} companyId={companyId} settings={settings} onChange={setSettings} />
      <DomainCard base={base} company={companyId !== null} onLive={onLive} />
    </>
  );
}

function BrandForm({
  base,
  companyId,
  settings,
  onChange,
}: {
  base: string;
  companyId: string | null;
  settings: BrandingSettings;
  onChange: (s: BrandingSettings) => void;
}) {
  const tr = useT();
  const shown = settings.color ?? settings.inherited.color;
  const [appName, setAppName] = useState(settings.appName ?? '');
  const [color, setColor] = useState(shown);
  const { error, busy, run } = useRunner();

  async function patch(body: { appName: string | null; color: string | null }) {
    const r = await run(() => api<BrandingSettings>(`${base}/branding`, { method: 'PATCH', body }));
    if (r) window.location.assign(`/team?tab=brand&company=${companyId ?? AGENCY}`);
  }
  function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // a colour nobody touched stays inherited, so the agency's next one still reaches the company
    void patch({
      appName: appName.trim() || null,
      color: color === shown ? settings.color : color,
    });
  }
  async function upload(file: File) {
    const r = await run(() =>
      uploadFile<BrandingSettings>(`${base}/branding/logo`, file, {}, 'PUT'),
    );
    if (r) onChange(r);
  }
  async function removeLogo() {
    const r = await run(() => api<BrandingSettings>(`${base}/branding/logo`, { method: 'DELETE' }));
    if (r) onChange(r);
  }

  return (
    <>
      <ErrorLine error={error} />
      <form className="inline" onSubmit={save} aria-label={tr('team.brand')}>
        <label>
          {tr('team.appName')}
          <input
            value={appName}
            placeholder={settings.inherited.appName}
            maxLength={40}
            onChange={(e) => setAppName(e.target.value)}
          />
        </label>
        <label>
          {tr('team.mainColor')}
          <span className="color-field">
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
            <input
              aria-label={tr('team.colorInHexadecimal')}
              value={color}
              size={8}
              maxLength={7}
              onChange={(e) => setColor(e.target.value)}
            />
          </span>
        </label>
        <div className="brand-preview" style={{ '--brand': color } as React.CSSProperties}>
          <button type="button" className="primary" tabIndex={-1}>
            {tr('team.button')}
          </button>
          <span className="preview-link">{tr('team.linkExample')}</span>
        </div>
        <button type="submit" className="primary" disabled={busy}>
          {tr('common.save')}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void patch({ appName: null, color: null })}
        >
          {tr('team.backToDefault')}
        </button>
      </form>
      <h2>{tr('team.logo')}</h2>
      {settings.logoUrl ? (
        // biome-ignore lint/performance/noImgElement: same-origin logo preview
        <img className="logo-preview" src={settings.logoUrl} alt={tr('team.currentLogo')} />
      ) : (
        <p className="muted">
          {companyId && settings.appName === null
            ? tr('team.noLogoOfItsOwn')
            : tr('team.noLogoTheAppNameIs')}
        </p>
      )}
      <div className="row-actions">
        <label className="button">
          {tr('team.uploadLogo')}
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
            label={tr('team.removeLogo')}
            question={
              companyId ? tr('team.removeTheCompanyLogo') : tr('team.removeTheLogoTheAppName')
            }
            onConfirm={removeLogo}
          />
        )}
      </div>
      <p className="muted">{tr('team.pngJpegOrWebpOfUp')}</p>
    </>
  );
}

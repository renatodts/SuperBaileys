'use client';

import { Bone, Skeleton } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_BRAND, type Brand as Look } from '../../lib/brand';
import { api, uploadFile } from '../../lib/client';
import { severalAgencies } from '../../lib/mode';
import { BrandMark } from '../brand';
import { useT } from '../i18n';
import { FieldBones } from '../skeletons';
import { ErrorLine, Hint, MoreMenu, useRunner } from '../ui';
import { Icon } from '../visual';
import { DomainCard } from './domain-card';
import { useSettings } from './parts';

// Brand and domain (06-white-label, 80-company-brand; 82-settings-page criterion 15): of the picked
// company or, for a master, the agency's default (`companyId` null).

interface BrandingSettings {
  appName: string | null;
  color: string | null;
  logoUrl: string | null;
  domain: string | null;
  /** What shows where it sets nothing: the agency's for a company, the product's for an agency. */
  inherited: { appName: string; color: string; logoUrl: string | null };
}

const baseOf = (companyId: string | null) =>
  companyId ? `/account/companies/${companyId}` : '/account';

export function Domain() {
  const { companyId } = useSettings();
  return <DomainCard base={baseOf(companyId)} company={companyId !== null} />;
}

/** Agency › Domain: of an agency that the super-admin is not a master of (104-one-domain-place). */
export function AgencyDomain() {
  const { agencies } = useSettings();
  const { id } = agencies;
  // Details names the domain, which may have changed here
  const { reload } = agencies;
  useEffect(() => () => void reload(), [reload]);
  return id ? <DomainCard key={id} base={`/admin/agencies/${id}`} company={false} /> : null;
}

export function Brand() {
  const tr = useT();
  const { companyId } = useSettings();
  const base = baseOf(companyId);
  const [settings, setSettings] = useState<BrandingSettings | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      setSettings(await api<BrandingSettings>(`${base}/branding`));
    } catch {
      setFailed(true);
    }
  }, [base]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!settings) {
    return failed ? (
      <ErrorLine error={tr('team.couldntLoadTheBrand')} />
    ) : (
      <Skeleton>
        <div className="ui-card">
          <header className="ui-card-head">
            <h2>{tr('settings.brand')}</h2>
          </header>
          <div className="brand-columns">
            <div className="settings-form">
              <FieldBones n={2} />
              <div className="field">
                <Bone w={40} />
                <div className="row-actions">
                  <Bone kind="button" w={130} />
                </div>
                <Bone w="80%" />
              </div>
            </div>
            <div className="brand-preview">
              <Bone w={50} />
              <Bone kind="block" w="100%" h={230} />
            </div>
          </div>
          <div className="row-actions">
            <Bone kind="button" w={90} />
          </div>
        </div>
      </Skeleton>
    );
  }
  return <BrandForm base={base} settings={settings} onChange={setSettings} reload={load} />;
}

function BrandForm({
  base,
  settings,
  onChange,
  reload,
}: {
  base: string;
  settings: BrandingSettings;
  onChange: (s: BrandingSettings) => void;
  reload: () => Promise<void>;
}) {
  const tr = useT();
  const { me, companyId } = useSettings();
  const several = severalAgencies(me);
  const shown = settings.color ?? settings.inherited.color;
  const [appName, setAppName] = useState(settings.appName ?? '');
  const [color, setColor] = useState(shown);
  const { error, busy, run } = useRunner();

  /** Saving opens the page again, on the same place, with the new brand. */
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = {
      appName: appName.trim() || null,
      // a colour nobody touched stays inherited, so the agency's next one still reaches the company
      color: color === shown ? settings.color : color,
    };
    const r = await run(() => api(`${base}/branding`, { method: 'PATCH', body }));
    if (r) window.location.reload();
  }
  /** The logo first: with a logo of its own, a company never shows the agency's name and logo. */
  async function clear() {
    const ok = await run(async () => {
      if (companyId && settings.logoUrl) await api(`${base}/branding/logo`, { method: 'DELETE' });
      await api(`${base}/branding`, { method: 'PATCH', body: { appName: null, color: null } });
      return true;
    });
    if (ok) window.location.reload();
    else await reload();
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

  const own = !!(settings.appName || settings.color || (companyId && settings.logoUrl));
  // name and logo go together (AD-100): a company with neither shows the agency's
  const agencyLogo = appName.trim() ? null : settings.inherited.logoUrl;
  const preview: Look = {
    ...DEFAULT_BRAND,
    appName:
      appName.trim() ||
      (companyId && settings.logoUrl && me.companies.find((c) => c.id === companyId)?.name) ||
      settings.inherited.appName,
    logoUrl: settings.logoUrl ?? agencyLogo,
  };

  return (
    <form className="ui-card" onSubmit={save} aria-label={tr('settings.brand')}>
      <header className="ui-card-head">
        <h2>{tr('settings.brand')}</h2>
        <div className="ui-card-actions">
          <MoreMenu
            name={tr('settings.brand')}
            items={[
              ...(settings.logoUrl
                ? [
                    {
                      id: 'remove-logo',
                      label: tr('team.removeLogo'),
                      danger: true,
                      disabled: busy,
                      question: companyId
                        ? tr('team.removeTheCompanyLogo')
                        : tr('team.removeTheLogoTheAppName'),
                      onSelect: removeLogo,
                    },
                  ]
                : []),
              ...(own
                ? [
                    {
                      id: 'default',
                      label: !companyId
                        ? tr('team.backToDefault')
                        : several
                          ? tr('settings.useTheAgencysBrand')
                          : tr('mode.useTheDefaultBrand'),
                      danger: true,
                      disabled: busy,
                      icon: <Icon name="undo" size={16} />,
                      question: !companyId
                        ? tr('settings.backToDefaultAsk')
                        : several
                          ? tr('settings.useTheAgencysBrandAsk')
                          : tr('mode.useTheDefaultBrandAsk'),
                      onSelect: clear,
                    },
                  ]
                : []),
            ]}
          />
        </div>
      </header>
      <div className="brand-columns">
        <div className="settings-form">
          <label>
            {tr('team.appName')}
            <input
              value={appName}
              placeholder={settings.inherited.appName}
              maxLength={40}
              onChange={(e) => setAppName(e.target.value)}
            />
          </label>
          <div className="field">
            <label htmlFor="brand-color">{tr('team.mainColor')}</label>
            <span className="color-field">
              <input
                type="color"
                aria-label={tr('settings.pickAColor')}
                value={color}
                onChange={(e) => setColor(e.target.value)}
              />
              <input
                id="brand-color"
                value={color}
                size={8}
                maxLength={7}
                onChange={(e) => setColor(e.target.value)}
              />
            </span>
          </div>
          <div className="field">
            <span className="field-label">{tr('team.logo')}</span>
            {settings.logoUrl && (
              // biome-ignore lint/performance/noImgElement: same-origin logo preview
              <img className="logo-preview" src={settings.logoUrl} alt={tr('team.currentLogo')} />
            )}
            <div className="row-actions">
              <label className="button">
                {settings.logoUrl ? tr('settings.changeLogo') : tr('team.uploadLogo')}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="sr"
                  aria-describedby="logo-help"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) void upload(f);
                  }}
                />
              </label>
            </div>
            <Hint id="logo-help">{tr('team.pngJpegOrWebpOfUp')}</Hint>
          </div>
        </div>
        {/* a colour half typed keeps the saved one */}
        <BrandPreview brand={preview} color={/^#[0-9a-f]{6}$/i.test(color) ? color : shown} />
      </div>
      <ErrorLine error={error} />
      <div className="row-actions">
        <button type="submit" className="primary" disabled={busy}>
          {tr('common.save')}
        </button>
      </div>
    </form>
  );
}

/** A small panel in the brand: where the name, the logo and the colour show in the daily work. */
function BrandPreview({ brand, color }: { brand: Look; color: string }) {
  const tr = useT();
  return (
    <figure className="brand-preview" style={{ '--brand': color } as React.CSSProperties}>
      <figcaption>{tr('settings.preview')}</figcaption>
      <div className="mini-panel" aria-hidden="true">
        <BrandMark key={brand.logoUrl} brand={brand} />
        <div className="mini-rail">
          <span className="mini-current">
            <Icon name="chat" size={16} />
            {tr('common.conversations')}
          </span>
          <span>
            <Icon name="contacts" size={16} />
            {tr('shell.contacts')}
          </span>
          <span>
            <Icon name="sales" size={16} />
            {tr('shell.sales')}
          </span>
        </div>
        <div className="mini-chat">
          <p>{tr('settings.previewQuestion')}</p>
          <p className="mini-out">{tr('settings.previewAnswer')}</p>
          <span className="button primary">{tr('common.send')}</span>
        </div>
      </div>
    </figure>
  );
}

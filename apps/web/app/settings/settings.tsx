'use client';

import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/client';
import { severalAgencies, severalCompanies } from '../../lib/mode';
import { managedCompanies } from '../../lib/quick-replies';
import {
  AGENCY_DETAILS,
  AGENCY_DOMAIN,
  offersAll,
  type SectionId,
  settingsSections,
  tabOf,
} from '../../lib/settings';
import type { Me } from '../../lib/types';
import type { VersionInfo } from '../../lib/version';
import { AuditList } from '../audit';
import { useBrand } from '../brand';
import { TopBar } from '../chrome';
import { useCompanyChoice } from '../company-choice';
import { useT } from '../i18n';
import { StoreSettings } from '../sales/store/store';
import { RowsSkeleton } from '../skeletons';
import { OnceLink, Tabs, useRunner } from '../ui';
import { AgencyDetails, NewAgencyButton } from './agency';
import { openAgencyBrand, useAgencyChoice } from './agency-choice';
import { AgencyDomain, Brand, Domain } from './brand';
import { Companies } from './companies';
import { CompanyDetails } from './company-details';
import { PlatformCurrency } from './currency';
import { DealFields } from './deal-fields';
import { type OneTimeLink, useHeldLink } from './link-holder';
import { SettingsDrawer, SettingsMenu } from './menu';
import { OperationMode } from './mode';
import { useOwnPanel } from './own-panel';
import { type Company, InCompany, SettingsContext, type SettingsView, useSettings } from './parts';
import { Invitations, Masters, Team } from './people';
import { Pipelines } from './pipelines';
import { Accounts } from './platform';
import { PlatformAi } from './platform-ai';
import { PlatformConnections } from './platform-connections';
import { PrivacyAdmin } from './privacy';
import { Conversations, Details, Password } from './profile';
import { QueuesAdmin } from './queues';
import { QuickRepliesAdmin } from './quick-replies';
import { UpdateNotice, useVersion, VersionLine } from './version';

/** What each tab shows. A new category is an entry here and one in `settingsSections`. */
const TABS: Record<SectionId, Record<string, () => ReactNode>> = {
  profile: {
    details: () => <Details />,
    // the id is older than the other choices of this tab: links keep it
    signature: () => <Conversations />,
    password: () => <Password />,
  },
  people: { team: () => <Team />, invitations: () => <Invitations /> },
  service: {
    queues: () => <InCompany>{(id) => <QueuesAdmin companyId={id} />}</InCompany>,
    'quick-replies': () => <InCompany>{(id) => <QuickRepliesAdmin companyId={id} />}</InCompany>,
  },
  sales: {
    pipelines: () => <InCompany>{(id) => <Pipelines companyId={id} />}</InCompany>,
    fields: () => <InCompany>{(id) => <DealFields companyId={id} />}</InCompany>,
    store: () => <InCompany>{(id) => <StoreSettings companyId={id} />}</InCompany>,
  },
  brand: { brand: () => <Brand />, domain: () => <Domain /> },
  privacy: {
    privacy: () => <InCompany>{(id) => <PrivacyAdmin key={id} companyId={id} />}</InCompany>,
  },
  agency: {
    [AGENCY_DETAILS]: () => (
      <>
        <CompanyDetails />
        <SuperAdminDetails />
      </>
    ),
    [AGENCY_DOMAIN]: () => <AgencyDomain />,
    companies: () => <Companies />,
    masters: () => <Masters />,
    audit: () => <AuditList path="/account/audit" showAgency={false} />,
  },
  platform: {
    accounts: () => <Accounts />,
    connections: () => <PlatformConnections />,
    ai: () => <PlatformAi />,
    audit: () => <PlatformAudit />,
    mode: () => (
      <>
        <OperationMode />
        <PlatformCurrency />
      </>
    ),
  },
};

function PlatformAudit() {
  const { me } = useSettings();
  return <AuditList path="/admin/audit" showAgency={severalAgencies(me)} />;
}

/** A master alone has only the company's name there. */
function SuperAdminDetails() {
  const { me } = useSettings();
  return me.isSuperAdmin ? <AgencyDetails /> : null;
}

const Options = ({ of }: { of: readonly { id: string; name: string }[] }) =>
  of.map((o) => (
    <option key={o.id} value={o.id}>
      {o.name}
    </option>
  ));

/** The settings page (82-settings-page, AD-102): one category, its company and its tabs. */
export function Settings({
  me: initial,
  section: sectionId,
  tab: firstTab,
  company: wanted,
  agency: wantedAgency,
  version: read,
}: {
  me: Me;
  section: SectionId;
  tab: string;
  /** The company of the link, or a master's extra option (`all`, `agency`). */
  company: string | null;
  /** The agency of the link, for the super-admin. */
  agency: string | null;
  /** Read before Platform is drawn; the other pages read it after, for the dot on the menu. */
  version: VersionInfo | null;
}) {
  const tr = useT();
  const [edited, setEdited] = useState<Me | null>(null);
  // the page is read again after a change of access or of a company, and then wins
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new answer of the server
  useEffect(() => setEdited(null), [initial]);
  const me = edited ?? initial;
  const sections = settingsSections(tr, me);
  // the page's guard already checked it
  const found = sections.find((s) => s.id === sectionId) ?? sections[0];
  const agencies = useAgencyChoice(me, sectionId === 'agency' && me.isSuperAdmin, wantedAgency);
  // of an agency they are no master of, a super-admin has its details and its domain
  const section =
    found && agencies.id && (agencies.foreign || !me.isMaster)
      ? {
          ...found,
          tabs: [
            ...found.tabs.filter((t) => t.id === AGENCY_DETAILS),
            { id: AGENCY_DOMAIN, label: tr('settings.domain') },
          ],
        }
      : found;
  const [wantedTab, setTab] = useState(firstTab);
  const tab = section ? tabOf(section, wantedTab) : '';
  const version = useVersion(read, me.isSuperAdmin);
  const marked = version?.update ? 'platform' : null;
  const [link, setLink] = useHeldLink();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const top = useRef<HTMLDivElement>(null);

  // People and Agency know every company and where a one-time link also opens
  const [companies, setCompanies] = useState<Company[] | null>(null);
  const [companiesFailed, setCompaniesFailed] = useState(false);
  const [agencyDomain, setAgencyDomain] = useState<string | null>(null);
  const reads = sectionId === 'people' || (sectionId === 'agency' && me.isMaster);
  const reloadCompanies = useCallback(async () => {
    const r = await api<Company[]>('/account/companies').catch(() => null);
    if (r) setCompanies(r);
    setCompaniesFailed(!r);
  }, []);
  useEffect(() => {
    if (reads) void reloadCompanies();
  }, [reads, reloadCompanies]);
  useEffect(() => {
    if (!reads || !me.isMaster) return;
    api<{ domain: string | null }>('/account/branding')
      .then((s) => setAgencyDomain(s.domain))
      .catch(() => undefined);
  }, [reads, me.isMaster]);

  const managed = managedCompanies(me);
  // 91-operation-mode criterion 10: with one company only, no picker
  const one = !severalCompanies(me) && managed.length === 1 ? (managed[0]?.id ?? null) : null;
  const special = section?.company === 'agency' || (section?.company === 'all' && !one);
  const extra =
    special && me.isMaster
      ? {
          id: section?.company as string,
          name:
            section?.company === 'all'
              ? tr('settings.allCompanies')
              : severalAgencies(me)
                ? (me.agencies.find((a) => a.id === me.activeAgencyId)?.name ?? tr('common.agency'))
                : tr('mode.default'),
        }
      : null;
  const [chosen, setChosen] = useCompanyChoice(me.user.id, managed, wanted);
  const [onExtra, setOnExtra] = useState(wanted === extra?.id);
  // criterion 11: the installation's one brand, unless the company already has its own
  const lone = section?.company === 'agency' && me.isMaster ? one : null;
  const own = useOwnPanel(lone);
  // with no active company only the extra option is left
  const isExtra = !!extra && (onExtra || managed.length === 0 || (!!lone && !own));
  const place = !section?.company ? '' : isExtra ? extra.id : chosen;
  const showsExtra =
    !!extra &&
    (extra.id === 'agency' || isExtra || offersAll(managed.length, companies?.length ?? 0));
  // Brand and domain: the agencies too, in a group of their own; on a custom domain no other opens
  const { pinned } = useBrand();
  const otherAgencies =
    section?.company === 'agency' && !pinned
      ? me.agencies.filter((a) => a.isMaster && a.id !== me.activeAgencyId)
      : [];
  const switching = useRunner('toast');
  const [leaving, setLeaving] = useState(false);
  const options =
    lone && !own ? [] : [...managed, ...(showsExtra ? [extra] : []), ...otherAgencies];

  async function choose(id: string) {
    if (otherAgencies.some((a) => a.id === id)) {
      setLeaving(true);
      const ok = await switching.run(() => openAgencyBrand(id, tab).then(() => true));
      if (!ok) setLeaving(false);
      return;
    }
    setOnExtra(id === extra?.id);
    if (id !== extra?.id) setChosen(id);
  }

  /** The address follows what is open, so a reload or a shared link opens the same place. */
  const asking = !!lone && own === null;
  const settled = !section?.company || (place !== '' && !asking);
  useEffect(() => {
    if (!settled) return;
    const q = new URLSearchParams({
      tab,
      ...(place ? { company: place } : {}),
      ...(agencies.id ? { agency: agencies.id } : {}),
    });
    window.history.replaceState(null, '', `/settings/${sectionId}?${q}`);
  }, [settled, sectionId, tab, place, agencies.id]);

  const showLink = useCallback(
    (l: OneTimeLink) => {
      setLink(l);
      top.current?.scrollIntoView({ block: 'end' });
    },
    [setLink],
  );
  const companyId = !section?.company || isExtra ? null : chosen;
  const view: SettingsView = useMemo(
    () => ({
      me,
      setMe: setEdited,
      companyId,
      companies,
      companiesFailed,
      reloadCompanies,
      agencyDomain,
      agencies,
      openTab: setTab,
      showLink,
      slot,
    }),
    [
      me,
      companyId,
      companies,
      companiesFailed,
      reloadCompanies,
      agencyDomain,
      agencies,
      showLink,
      slot,
    ],
  );

  if (!section) return null;
  // until the page is in the browser no company is known, and nothing is asked for the wrong one
  const ready = !asking && (!section.company || place !== '' || managed.length === 0);
  const alone = sections.length === 1;
  // one tab alone is nothing to choose: its action goes beside the title
  const noTabs = section.tabs.length === 1;
  return (
    <SettingsContext.Provider value={view}>
      <div className="app">
        <TopBar
          me={me}
          current={alone ? 'profile' : 'settings'}
          onProfile={section.id === 'profile'}
        />
        <main className={`page settings${alone ? ' settings-alone' : ''}`}>
          {!alone && (
            <SettingsMenu
              sections={sections}
              current={section.id}
              company={companyId}
              marked={marked}
            />
          )}
          <div className="settings-body">
            {!alone && (
              <SettingsDrawer
                sections={sections}
                current={section}
                company={companyId}
                marked={marked}
              />
            )}
            <div className="settings-head" ref={top}>
              <h1>{section.label}</h1>
              {section.company && options.length > 1 && (
                <label>
                  {/* a company and its agency may have the same name */}
                  {place === 'agency' && severalAgencies(me)
                    ? tr('common.agency')
                    : tr('common.company')}
                  <select
                    value={place}
                    disabled={leaving}
                    onChange={(e) => void choose(e.target.value)}
                  >
                    {section.company === 'agency' &&
                    severalAgencies(me) &&
                    options.length > managed.length ? (
                      <>
                        {managed.length > 0 && (
                          <optgroup label={tr('settings.companies')}>
                            <Options of={managed} />
                          </optgroup>
                        )}
                        <optgroup label={tr('settings.agencies')}>
                          <Options of={options.slice(managed.length)} />
                        </optgroup>
                      </>
                    ) : (
                      <Options of={options} />
                    )}
                  </select>
                </label>
              )}
              {/* in a smaller mode, only while none is active: any of them can be unblocked */}
              {section.id === 'agency' && me.isSuperAdmin && (
                <div className="settings-pick">
                  {agencies.list && agencies.list.length > 1 && (
                    <label>
                      <span>{tr('common.agency')}</span>
                      <select
                        value={agencies.id ?? ''}
                        disabled={agencies.busy}
                        onChange={(e) => void agencies.pick(e.target.value)}
                      >
                        {agencies.list.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.status === 'blocked' ? `${a.name} · ${tr('admin.blocked')}` : a.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {severalAgencies(me) && <NewAgencyButton />}
                </div>
              )}
              {noTabs && <div className="settings-action" ref={setSlot} />}
            </div>
            {section.id === 'platform' && version?.update && <UpdateNotice version={version} />}
            {!noTabs && (
              <div className="settings-tabs">
                <Tabs tabs={section.tabs} value={tab} onChange={setTab} />
                <div className="settings-action" ref={setSlot} />
              </div>
            )}
            {link && (
              <OnceLink
                url={link.url}
                altUrl={link.alt}
                note={link.note}
                onClose={() => setLink(null)}
              />
            )}
            {/* another company or tab starts clean: no open panel, no late answer */}
            {!ready && <RowsSkeleton />}
            {ready && (
              <div className="settings-tab" key={`${tab} ${place}`}>
                {TABS[section.id][tab]?.()}
              </div>
            )}
            {section.id === 'platform' && version && <VersionLine version={version} />}
          </div>
        </main>
      </div>
    </SettingsContext.Provider>
  );
}

'use client';

import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/client';
import { severalCompanies } from '../../lib/mode';
import { managedCompanies } from '../../lib/quick-replies';
import { type SectionId, settingsSections, tabOf } from '../../lib/settings';
import type { Me } from '../../lib/types';
import type { VersionInfo } from '../../lib/version';
import { AuditList } from '../audit';
import { TopBar } from '../chrome';
import { useCompanyChoice } from '../company-choice';
import { useT } from '../i18n';
import { StoreSettings } from '../sales/store/store';
import { RowsSkeleton } from '../skeletons';
import { OnceLink, Tabs } from '../ui';
import { Brand, DefaultBrand, Domain } from './brand';
import { CompanyDetails } from './company-details';
import { PlatformCurrency } from './currency';
import { DealFields } from './deal-fields';
import { type OneTimeLink, useHeldLink } from './link-holder';
import { SettingsDrawer, SettingsMenu } from './menu';
import { OperationMode } from './mode';
import { type Company, InCompany, SettingsContext, type SettingsView, useSettings } from './parts';
import { Invitations, Team } from './people';
import { Pipelines } from './pipelines';
import { Accounts } from './platform';
import { PlatformAi } from './platform-ai';
import { PlatformConnections } from './platform-connections';
import { PrivacyAdmin } from './privacy';
import { Conversations, Details, Password } from './profile';
import { QueuesAdmin } from './queues';
import { QuickRepliesAdmin } from './quick-replies';
import { UpdateNotice, useVersion, VersionLine } from './version';
import { useWaitingDomains, WaitingDomains } from './waiting-domains';
import { Workspaces } from './workspaces';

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
  workspace: {
    details: () => <InCompany>{(id) => <CompanyDetails companyId={id} />}</InCompany>,
    audit: () => (
      <InCompany>{(id) => <AuditList path={`/account/audit?companyId=${id}`} />}</InCompany>
    ),
  },
  platform: {
    accounts: () => <Accounts />,
    workspaces: () => <Workspaces />,
    brand: () => <DefaultBrand />,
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
  return <AuditList path="/admin/audit" showCompany={severalCompanies(me)} />;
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
  version: read,
}: {
  me: Me;
  section: SectionId;
  tab: string;
  /** The company of the link, or the extra option of who manages several (`all`). */
  company: string | null;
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
  const section = sections.find((s) => s.id === sectionId) ?? sections[0];
  const [wantedTab, setTab] = useState(firstTab);
  const tab = section ? tabOf(section, wantedTab) : '';
  const version = useVersion(read, me.isSuperAdmin);
  const waiting = useWaitingDomains(me.isSuperAdmin);
  const marked = version?.update || waiting.list.length > 0 ? 'platform' : null;
  const [link, setLink] = useHeldLink();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const top = useRef<HTMLDivElement>(null);

  // People knows every company and where a one-time link also opens
  const [companies, setCompanies] = useState<Company[] | null>(null);
  const [companiesFailed, setCompaniesFailed] = useState(false);
  const reads = sectionId === 'people';
  const reloadCompanies = useCallback(async () => {
    const r = await api<Company[]>('/account/companies').catch(() => null);
    if (r) setCompanies(r);
    setCompaniesFailed(!r);
  }, []);
  useEffect(() => {
    if (reads) void reloadCompanies();
  }, [reads, reloadCompanies]);

  const managed = managedCompanies(me);
  const extra =
    section?.company === 'all' && managed.length > 1
      ? { id: 'all', name: tr('settings.allCompanies') }
      : null;
  const [chosen, setChosen] = useCompanyChoice(me.user.id, managed, wanted);
  const [onExtra, setOnExtra] = useState(wanted === extra?.id);
  const isExtra = !!extra && onExtra;
  const place = !section?.company ? '' : isExtra ? extra.id : chosen;
  const options = [...managed, ...(extra ? [extra] : [])];

  function choose(id: string) {
    setOnExtra(id === extra?.id);
    if (id !== extra?.id) setChosen(id);
  }

  /** The address follows what is open, so a reload or a shared link opens the same place. */
  const settled = !section?.company || place !== '';
  useEffect(() => {
    if (!settled) return;
    const q = new URLSearchParams({
      tab,
      ...(place ? { company: place } : {}),
    });
    window.history.replaceState(null, '', `/settings/${sectionId}?${q}`);
  }, [settled, sectionId, tab, place]);

  const showLink = useCallback((l: OneTimeLink) => setLink(l), [setLink]);
  // after the dialog and the panel that made it gave the focus back, which scrolls to a row
  useEffect(() => {
    if (!link) return;
    const frame = requestAnimationFrame(() => top.current?.scrollIntoView({ block: 'end' }));
    return () => cancelAnimationFrame(frame);
  }, [link]);
  const companyId = !section?.company || isExtra ? null : chosen;
  const view: SettingsView = useMemo(
    () => ({
      me,
      setMe: setEdited,
      companyId,
      companies,
      companiesFailed,
      reloadCompanies,
      showLink,
      slot,
    }),
    [me, companyId, companies, companiesFailed, reloadCompanies, showLink, slot],
  );

  if (!section) return null;
  // until the page is in the browser no company is known, and nothing is asked for the wrong one
  const ready = !section.company || place !== '' || managed.length === 0;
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
                  {tr('common.company')}
                  <select value={place} onChange={(e) => choose(e.target.value)}>
                    <Options of={options} />
                  </select>
                </label>
              )}
              {noTabs && <div className="settings-action" ref={setSlot} />}
            </div>
            {section.id === 'platform' && version?.update && <UpdateNotice version={version} />}
            {section.id === 'platform' && <WaitingDomains waiting={waiting} />}
            {!noTabs && (
              <div className="settings-tabs">
                <Tabs tabs={section.tabs} value={tab} onChange={setTab} />
                <div className="settings-action" ref={setSlot} />
              </div>
            )}
            {link && (
              <OnceLink
                url={link.url}
                title={link.title}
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

'use client';

import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/client';
import { severalWorkspaces } from '../../lib/mode';
import { managedWorkspaces } from '../../lib/quick-replies';
import {
  PLATFORM_PLACE,
  type SectionId,
  settingsSections,
  tabOf,
  tabsOf,
} from '../../lib/settings';
import type { Me } from '../../lib/types';
import type { VersionInfo } from '../../lib/version';
import { AuditList } from '../audit';
import { TopBar } from '../chrome';
import { useT } from '../i18n';
import { StoreSettings } from '../sales/store/store';
import { RowsSkeleton } from '../skeletons';
import { OnceLink, Tabs } from '../ui';
import { useWorkspaceChoice } from '../workspace-choice';
import { AiConnections } from './ai-connections';
import { Brand, Domain } from './brand';
import { PlatformCurrency } from './currency';
import { DealFields } from './deal-fields';
import { DepartmentsAdmin } from './departments';
import { KnowledgeSearch } from './knowledge-search';
import { type OneTimeLink, useHeldLink } from './link-holder';
import { SettingsDrawer, SettingsMenu } from './menu';
import { OperationMode } from './mode';
import {
  InWorkspace,
  SettingsContext,
  type SettingsView,
  useSettings,
  type Workspace,
} from './parts';
import { Invitations, Team } from './people';
import { Pipelines } from './pipelines';
import { Accounts } from './platform';
import { PlatformAi } from './platform-ai';
import { PlatformElsewhere } from './platform-elsewhere';
import { PlatformPoweredBy } from './powered-by';
import { PrivacyAdmin } from './privacy';
import { Conversations, Details, Password } from './profile';
import { QuickRepliesAdmin } from './quick-replies';
import { TranscriptionSettings } from './transcription';
import { UpdateNotice, useVersion, VersionLine } from './version';
import { useWaitingDomains, WaitingDomains } from './waiting-domains';
import { WorkspaceDetails } from './workspace-details';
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
    departments: () => <InWorkspace>{(id) => <DepartmentsAdmin workspaceId={id} />}</InWorkspace>,
    'quick-replies': () => (
      <InWorkspace>{(id) => <QuickRepliesAdmin workspaceId={id} />}</InWorkspace>
    ),
  },
  sales: {
    pipelines: () => <InWorkspace>{(id) => <Pipelines workspaceId={id} />}</InWorkspace>,
    fields: () => <InWorkspace>{(id) => <DealFields workspaceId={id} />}</InWorkspace>,
    store: () => <InWorkspace>{(id) => <StoreSettings workspaceId={id} />}</InWorkspace>,
  },
  ai: {
    connections: () => <AiConnections />,
    transcription: () => (
      <InWorkspace>{(id) => <TranscriptionSettings workspaceId={id} />}</InWorkspace>
    ),
    'knowledge-search': () => (
      <InWorkspace>{(id) => <KnowledgeSearch key={id} workspaceId={id} />}</InWorkspace>
    ),
  },
  brand: { brand: () => <Brand />, domain: () => <Domain /> },
  privacy: {
    privacy: () => <InWorkspace>{(id) => <PrivacyAdmin key={id} workspaceId={id} />}</InWorkspace>,
  },
  workspace: {
    details: () => <InWorkspace>{(id) => <WorkspaceDetails workspaceId={id} />}</InWorkspace>,
    audit: () => (
      <InWorkspace>{(id) => <AuditList path={`/account/audit?workspaceId=${id}`} />}</InWorkspace>
    ),
  },
  platform: {
    accounts: () => <Accounts />,
    workspaces: () => <Workspaces />,
    ai: () => <PlatformAi />,
    audit: () => <PlatformAudit />,
    mode: () => <OperationMode />,
    currency: () => <PlatformCurrency />,
    'powered-by': () => <PlatformPoweredBy />,
    elsewhere: () => <PlatformElsewhere />,
  },
};

function PlatformAudit() {
  const { me } = useSettings();
  return <AuditList path="/admin/audit" showWorkspace={severalWorkspaces(me)} />;
}

const Options = ({ of }: { of: readonly { id: string; name: string }[] }) =>
  of.map((o) => (
    <option key={o.id} value={o.id}>
      {o.name}
    </option>
  ));

/** The settings page (82-settings-page, AD-102): one category, its workspace and its tabs. */
export function Settings({
  me: initial,
  section: sectionId,
  tab: firstTab,
  workspace: wanted,
  version: read,
}: {
  me: Me;
  section: SectionId;
  tab: string;
  /** The workspace of the link, or the extra option of who manages several (`all`). */
  workspace: string | null;
  /** Read before Platform is drawn; the other pages read it after, for the dot on the menu. */
  version: VersionInfo | null;
}) {
  const tr = useT();
  const [edited, setEdited] = useState<Me | null>(null);
  // the page is read again after a change of access or of a workspace, and then wins
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new answer of the server
  useEffect(() => setEdited(null), [initial]);
  const me = edited ?? initial;
  const sections = settingsSections(tr, me);
  // the page's guard already checked it
  const section = sections.find((s) => s.id === sectionId) ?? sections[0];
  const [wantedTab, setTab] = useState(firstTab);
  const version = useVersion(read, me.isSuperAdmin);
  const waiting = useWaitingDomains(me.isSuperAdmin);
  const marked = version?.update || waiting.list.length > 0 ? 'platform' : null;
  const [link, setLink] = useHeldLink();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const top = useRef<HTMLDivElement>(null);

  // People knows every workspace and where a one-time link also opens
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null);
  const [workspacesFailed, setWorkspacesFailed] = useState(false);
  const reads = sectionId === 'people';
  const reloadWorkspaces = useCallback(async () => {
    const r = await api<Workspace[]>('/account/workspaces').catch(() => null);
    if (r) setWorkspaces(r);
    setWorkspacesFailed(!r);
  }, []);
  useEffect(() => {
    if (reads) void reloadWorkspaces();
  }, [reads, reloadWorkspaces]);

  const managed = managedWorkspaces(me);
  const extra =
    section?.workspace === 'all' && managed.length > 1
      ? { id: 'all', name: tr('settings.allWorkspaces') }
      : section?.workspace === 'default' && section.ofPlatform
        ? { id: PLATFORM_PLACE, name: section.ofPlatform.name }
        : null;
  const [chosen, setChosen] = useWorkspaceChoice(me.user.id, managed, wanted);
  const [onExtra, setOnExtra] = useState(wanted === extra?.id);
  // with no workspace to pick, what is of the platform is all there is
  const isExtra = !!extra && (onExtra || managed.length === 0);
  const place = !section?.workspace ? '' : isExtra ? extra.id : chosen;
  const options = [...managed, ...(extra ? [extra] : [])];
  const tabs = section ? tabsOf(section, place) : [];
  const tab = section ? tabOf({ ...section, tabs }, wantedTab) : '';

  function choose(id: string) {
    setOnExtra(id === extra?.id);
    if (id !== extra?.id) setChosen(id);
  }

  /** The address follows what is open, so a reload or a shared link opens the same place. */
  const settled = !section?.workspace || place !== '';
  useEffect(() => {
    if (!settled) return;
    const q = new URLSearchParams({
      tab,
      ...(place ? { workspace: place } : {}),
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
  const workspaceId = !section?.workspace || isExtra ? null : chosen;
  const view: SettingsView = useMemo(
    () => ({
      me,
      setMe: setEdited,
      workspaceId,
      onDefault: place === PLATFORM_PLACE,
      workspaces,
      workspacesFailed,
      reloadWorkspaces,
      showLink,
      slot,
    }),
    [me, workspaceId, place, workspaces, workspacesFailed, reloadWorkspaces, showLink, slot],
  );

  if (!section) return null;
  // until the page is in the browser no workspace is known, and nothing is asked for the wrong one
  const ready = !section.workspace || place !== '' || managed.length === 0;
  const alone = sections.length === 1;
  // one tab alone is nothing to choose: its action goes beside the title
  const noTabs = tabs.length === 1;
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
              workspace={workspaceId}
              marked={marked}
            />
          )}
          <div className={`settings-body settings-of-${section.id}`}>
            {!alone && (
              <SettingsDrawer
                sections={sections}
                current={section}
                workspace={workspaceId}
                marked={marked}
              />
            )}
            <div className="settings-head" ref={top}>
              <h1>{section.label}</h1>
              {section.workspace && options.length > 1 && (
                <label>
                  {tr(section.workspace === 'default' ? 'settings.configure' : 'common.workspace')}
                  <select value={place} onChange={(e) => choose(e.target.value)}>
                    {section.workspace === 'default' ? (
                      <>
                        <optgroup label={tr('settings.workspaces')}>
                          <Options of={managed} />
                        </optgroup>
                        <optgroup label={tr('settings.platform')}>
                          <Options of={extra ? [extra] : []} />
                        </optgroup>
                      </>
                    ) : (
                      <Options of={options} />
                    )}
                  </select>
                </label>
              )}
              {/* nothing to pick, and still said: what is set here is of the platform */}
              {isExtra && options.length === 1 && <p className="muted">{extra.name}</p>}
              {noTabs && <div className="settings-action" ref={setSlot} />}
            </div>
            {section.id === 'platform' && version?.update && <UpdateNotice version={version} />}
            {section.id === 'platform' && me.isSuperAdmin && <WaitingDomains waiting={waiting} />}
            {!noTabs && (
              <div className="settings-tabs">
                <Tabs tabs={tabs} value={tab} onChange={setTab} />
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
            {/* another workspace or tab starts clean: no open panel, no late answer */}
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

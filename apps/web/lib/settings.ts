// The settings page (82-settings-page, AD-102): its categories, who sees each one, and where the old
// addresses go. Pure, so the tests reach them; the api refuses on its own.

import type { Translate } from './i18n';
import { severalWorkspaces, WORKSPACES_HREF } from './mode';
import type { Me } from './types';

export type SectionId =
  'profile' | 'people' | 'service' | 'sales' | 'brand' | 'privacy' | 'workspace' | 'platform';

export interface SettingsSection {
  id: SectionId;
  label: string;
  icon: 'user' | 'team' | 'chat' | 'sales' | 'brand' | 'lock' | 'workspace' | 'admin';
  tabs: { id: string; label: string }[];
  /**
   * It works in the workspace picked at its top. `all` adds an option for who manages several:
   * everybody of all of them. `default` adds, for the super-admin, what is of no workspace.
   */
  workspace?: true | 'all' | 'default';
}

type SettingsMe = Pick<Me, 'isSuperAdmin' | 'canManageTeam' | 'mode'> &
  Partial<Pick<Me, 'workspaces' | 'platform'>>;

/** Where the super-admin adds AI connections and says which workspaces may use them. */
export const AI_CONNECTIONS_HREF = '/settings/platform?tab=connections';

/** In Personal the one workspace has the one brand. */
const setsDefaultBrand = (me: SettingsMe) => me.isSuperAdmin && severalWorkspaces(me);

/** The categories of a person, in order: the one list for the menu and for the page's guard. */
export function settingsSections(tr: Translate, me: SettingsMe): SettingsSection[] {
  const list: SettingsSection[] = [
    {
      id: 'profile',
      label: tr('settings.myProfile'),
      icon: 'user',
      tabs: [
        { id: 'details', label: tr('settings.details') },
        { id: 'signature', label: tr('common.conversations') },
        { id: 'password', label: tr('common.password') },
      ],
    },
  ];
  const managesDefault = setsDefaultBrand(me);
  if (me.canManageTeam)
    list.push(
      {
        id: 'workspace',
        label: tr('common.workspace'),
        icon: 'workspace',
        workspace: true,
        tabs: [
          { id: 'details', label: tr('settings.details') },
          { id: 'audit', label: tr('common.audit') },
        ],
      },
      {
        id: 'people',
        label: tr('common.people'),
        icon: 'team',
        workspace: 'all',
        tabs: [
          { id: 'team', label: tr('settings.team') },
          { id: 'invitations', label: tr('settings.invitations') },
        ],
      },
      {
        id: 'service',
        label: tr('settings.service'),
        icon: 'chat',
        workspace: true,
        tabs: [
          { id: 'departments', label: tr('settings.departments') },
          { id: 'quick-replies', label: tr('settings.quickReplies') },
        ],
      },
      {
        id: 'sales',
        label: tr('sales.sales'),
        icon: 'sales',
        workspace: true,
        tabs: [
          { id: 'pipelines', label: tr('sales.pipelines') },
          { id: 'fields', label: tr('sales.fields') },
          { id: 'store', label: tr('store.store') },
        ],
      },
    );
  if (me.canManageTeam || managesDefault)
    list.push({
      id: 'brand',
      label: tr('settings.brandAndDomain'),
      icon: 'brand',
      workspace: managesDefault ? 'default' : true,
      tabs: [
        { id: 'brand', label: tr('settings.brand') },
        { id: 'domain', label: tr('settings.domain') },
      ],
    });
  if (me.canManageTeam)
    list.push({
      id: 'privacy',
      label: tr('privacy.privacy'),
      icon: 'lock',
      workspace: true,
      tabs: [{ id: 'privacy', label: tr('privacy.privacy') }],
    });
  if (me.isSuperAdmin)
    list.push({
      id: 'platform',
      label: tr('settings.platform'),
      icon: 'admin',
      tabs: [
        { id: 'accounts', label: tr('settings.accounts') },
        // in Personal the one workspace has the one brand, and nobody to limit; archived, the list is
        // where it comes back
        ...(severalWorkspaces(me) || me.workspaces?.length === 0
          ? [{ id: 'workspaces', label: tr('settings.workspaces') }]
          : []),
        { id: 'connections', label: tr('settings.aiConnections') },
        { id: 'ai', label: tr('settings.ai') },
        { id: 'mode', label: tr('mode.operationMode') },
        { id: 'currency', label: tr('currency.currency') },
        { id: 'audit', label: tr('common.audit') },
      ],
    });
  else if (me.platform)
    list.push({
      id: 'platform',
      label: tr('settings.platform'),
      icon: 'admin',
      tabs: [{ id: 'elsewhere', label: tr('settings.platform') }],
    });
  return list;
}

/** Whether the main navigation has "Settings": who has only a profile opens it by their name. */
export const hasSettings = (me: SettingsMe) => me.canManageTeam || me.isSuperAdmin || !!me.platform;

/** The option of Brand and domain that is of no workspace, in the address too. */
export const DEFAULT_BRAND = 'default';

/** Where the old tab of Platform with the default brand goes (123-settings-order criterion 5). */
export const defaultBrandAddress = (me: SettingsMe): string =>
  setsDefaultBrand(me)
    ? `/settings/brand?tab=brand&workspace=${DEFAULT_BRAND}`
    : me.canManageTeam
      ? '/settings/brand?tab=brand'
      : '/settings/platform';

/** The tabs of what is picked: the default brand has no domain. */
export const tabsOf = (section: SettingsSection, place: string) =>
  place === DEFAULT_BRAND ? section.tabs.filter((t) => t.id !== 'domain') : section.tabs;

/** The person and the workspace, what is of it, and the platform. */
const GROUP: Record<SectionId, number> = {
  profile: 0,
  workspace: 0,
  people: 1,
  service: 1,
  sales: 1,
  brand: 1,
  privacy: 1,
  platform: 2,
};
/** Whether a line of the menu goes before the category `i`. */
export const startsGroup = (sections: readonly { id: SectionId }[], i: number): boolean => {
  const [before, now] = [sections[i - 1], sections[i]];
  return !!before && !!now && GROUP[before.id] !== GROUP[now.id];
};

/** Where `/settings` opens (criterion 3). */
export const settingsHome = (me: SettingsMe) =>
  `/settings/${me.canManageTeam ? 'people' : me.isSuperAdmin ? 'platform' : 'profile'}`;

const SECTION_IDS: readonly string[] = [
  'profile',
  'people',
  'service',
  'sales',
  'brand',
  'privacy',
  'workspace',
  'platform',
];
export const isSection = (id: string): id is SectionId => SECTION_IDS.includes(id);

/** The names tabs had in links people kept (124-departments criterion 8). */
const OLD_TABS: Record<string, string> = { queues: 'departments' };
const tabNow = (id: string) => (Object.hasOwn(OLD_TABS, id) ? (OLD_TABS[id] as string) : id);

/** The tab to open: the one asked for, or the first. */
export const tabOf = (section: SettingsSection, wanted: string | null | undefined): string =>
  (section.tabs.find((t) => t.id === tabNow(wanted ?? '')) ?? section.tabs[0])?.id ?? '';

/** The section and tab of each tab of the old Team page. */
const TEAM_TABS: Record<string, [SectionId, string]> = {
  people: ['people', 'team'],
  invitations: ['people', 'invitations'],
  departments: ['service', 'departments'],
  'quick-replies': ['service', 'quick-replies'],
  brand: ['brand', 'brand'],
  companies: ['workspace', 'details'],
  audit: ['workspace', 'audit'],
};

export type Query = Record<string, string | string[] | undefined>;
export const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The new address of the Organization category, which is gone (118-workspaces-only). */
export function agencyAddress(me: SettingsMe, tab: string | undefined): string {
  if (tab === 'audit' && me.canManageTeam) return '/settings/workspace?tab=audit';
  return me.isSuperAdmin ? WORKSPACES_HREF : '/settings/workspace';
}

/** The new address of `/team`, with its tab and workspace (criterion 4). */
export function teamAddress(query: Query): string {
  const wanted = tabNow(one(query.tab) ?? '');
  const [section, tab] = (Object.hasOwn(TEAM_TABS, wanted) && TEAM_TABS[wanted]) || [
    'people' as const,
    'team',
  ];
  const workspace = one(query.workspace);
  const q = new URLSearchParams({ tab, ...(workspace ? { workspace } : {}) });
  return `/settings/${section}?${q}`;
}

/**
 * The new address of `/sales/fields`, `/sales/store` and its events (92-sales-tabs criterion 13); who
 * manages no workspace goes to Sales.
 */
export function salesSettingsAddress(
  me: Pick<Me, 'workspaces'>,
  tab: 'fields' | 'store',
  query: Query,
): string {
  if (!me.workspaces.some((c) => c.role === 'admin')) return '/sales';
  const workspace = one(query.workspaceId);
  return `/settings/sales?${new URLSearchParams({ tab, ...(workspace ? { workspace } : {}) })}`;
}

export interface Member {
  id: string;
  name: string;
  email: string | null;
  workspaces: { id: string; name: string; role: 'admin' | 'agent' }[];
}

/** Who a workspace's list shows; with no workspace, everybody of the ones the person manages. */
export const peopleOf = (list: Member[], workspaceId: string | null) =>
  workspaceId === null ? list : list.filter((m) => m.workspaces.some((c) => c.id === workspaceId));

/** What a row says of a person: a role, or in how many workspaces they work (`all`). */
export function standing(m: Member, workspaceId: string | null): 'admin' | 'agent' | number {
  if (workspaceId) return m.workspaces.find((c) => c.id === workspaceId)?.role ?? 0;
  return m.workspaces.length === 1 && m.workspaces[0] ? m.workspaces[0].role : m.workspaces.length;
}

/** The ids of the workspaces a person manages. */
export const managedIds = (me: Pick<Me, 'workspaces'>): string[] =>
  me.workspaces.filter((c) => c.role === 'admin').map((c) => c.id);

/** The invitations of a list: a workspace's, or of all of them. */
export const invitationsOf = <T extends { workspace: { id: string } }>(
  list: T[],
  workspaceId: string | null,
): T[] => list.filter((i) => workspaceId === null || i.workspace.id === workspaceId);

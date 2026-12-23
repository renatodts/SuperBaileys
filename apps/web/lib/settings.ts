// The settings page (82-settings-page, AD-102): its categories, who sees each one, and where the old
// addresses go. Pure, so the tests reach them; the api refuses on its own.

import type { Translate } from './i18n';
import { modeOf, severalCompanies } from './mode';
import type { Me } from './types';

export type SectionId =
  'profile' | 'people' | 'service' | 'sales' | 'brand' | 'privacy' | 'agency' | 'platform';

export interface SettingsSection {
  id: SectionId;
  label: string;
  icon: 'user' | 'team' | 'chat' | 'sales' | 'brand' | 'lock' | 'company' | 'admin';
  tabs: { id: string; label: string }[];
  /**
   * It works in the company picked at its top. `all` adds a master's extra option: everybody of the
   * agency.
   */
  company?: true | 'all';
}

type SettingsMe = Pick<Me, 'isMaster' | 'isSuperAdmin' | 'canManageTeam' | 'mode'> &
  Partial<Pick<Me, 'companies'>>;

/** Where the super-admin adds AI connections and says which workspaces may use them. */
export const AI_CONNECTIONS_HREF = '/settings/platform?tab=connections';

/** All there is of an agency that the super-admin does not work in. */
export const AGENCY_DETAILS = 'details';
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
  if (me.canManageTeam)
    list.push(
      {
        id: 'people',
        label: tr('common.people'),
        icon: 'team',
        company: 'all',
        tabs: [
          { id: 'team', label: tr('settings.team') },
          { id: 'invitations', label: tr('settings.invitations') },
        ],
      },
      {
        id: 'service',
        label: tr('settings.service'),
        icon: 'chat',
        company: true,
        tabs: [
          { id: 'queues', label: tr('settings.queues') },
          { id: 'quick-replies', label: tr('settings.quickReplies') },
        ],
      },
      {
        id: 'sales',
        label: tr('sales.sales'),
        icon: 'sales',
        company: true,
        tabs: [
          { id: 'pipelines', label: tr('sales.pipelines') },
          { id: 'fields', label: tr('sales.fields') },
          { id: 'store', label: tr('store.store') },
        ],
      },
      {
        id: 'brand',
        label: tr('settings.brandAndDomain'),
        icon: 'brand',
        company: true,
        tabs: [
          { id: 'brand', label: tr('settings.brand') },
          { id: 'domain', label: tr('settings.domain') },
        ],
      },
      {
        id: 'privacy',
        label: tr('privacy.privacy'),
        icon: 'lock',
        company: true,
        tabs: [{ id: 'privacy', label: tr('privacy.privacy') }],
      },
    );
  if (me.isMaster || me.isSuperAdmin) list.push(agencySection(tr, me));
  if (me.isSuperAdmin)
    list.push({
      id: 'platform',
      label: tr('settings.platform'),
      icon: 'admin',
      tabs: [
        { id: 'accounts', label: tr('settings.accounts') },
        // in Personal the one workspace has the one brand, and nobody to limit
        ...(severalCompanies(me)
          ? [
              { id: 'workspaces', label: tr('settings.companies') },
              { id: 'brand', label: tr('settings.defaultBrand') },
            ]
          : []),
        { id: 'connections', label: tr('settings.aiConnections') },
        { id: 'ai', label: tr('settings.ai') },
        { id: 'audit', label: tr('common.audit') },
        { id: 'mode', label: tr('settings.general') },
      ],
    });
  return list;
}

/** The Agency category, by what the operation mode has several of (91-operation-mode 9, 10). */
function agencySection(tr: Translate, me: SettingsMe): SettingsSection {
  const mode = modeOf(me);
  const details = { id: AGENCY_DETAILS, label: tr('settings.details') };
  const companies = { id: 'companies', label: tr('settings.companies') };
  const rest = [
    { id: 'masters', label: tr('settings.masters') },
    { id: 'audit', label: tr('common.audit') },
  ];
  const base = { id: 'agency', icon: 'company' } as const;
  if (mode === 'individual') {
    // with its one company archived, the list is where it comes back
    const none = me.isMaster && me.companies?.length === 0;
    return {
      ...base,
      label: tr('common.company'),
      tabs: [
        ...(none ? [companies] : []),
        ...(none ? [] : [details]),
        ...(me.isMaster ? rest : []),
      ],
    };
  }
  const own = me.isMaster ? [companies, ...rest] : [];
  const admin = me.isSuperAdmin ? [details] : [];
  return mode === 'business'
    ? { ...base, label: tr('settings.companies'), tabs: [...own, ...admin] }
    : { ...base, label: tr('common.agency'), tabs: [...admin, ...own] };
}

/** Whether the main navigation has "Settings": who has only a profile opens it by their name. */
export const hasSettings = (me: SettingsMe) => me.canManageTeam || me.isSuperAdmin;

/** Where `/settings` opens (criterion 3). */
export const settingsHome = (me: SettingsMe) =>
  `/settings/${me.canManageTeam ? 'people' : me.isSuperAdmin ? 'agency' : 'profile'}`;

/** The agency to show: the chosen one while it exists, else the active one, else the first. */
export const agencyOf = (
  active: string | null,
  list: readonly { id: string }[] | null,
  chosen: string | null,
): string | null =>
  chosen && (!list || list.some((a) => a.id === chosen))
    ? chosen
    : (active ?? list?.[0]?.id ?? null);

const SECTION_IDS: readonly string[] = [
  'profile',
  'people',
  'service',
  'sales',
  'brand',
  'privacy',
  'agency',
  'platform',
];
export const isSection = (id: string): id is SectionId => SECTION_IDS.includes(id);

/** The tab to open: the one asked for, or the first. */
export const tabOf = (section: SettingsSection, wanted: string | null | undefined): string =>
  (section.tabs.find((t) => t.id === wanted) ?? section.tabs[0])?.id ?? '';

/** The section and tab of each tab of the old Team page. */
const TEAM_TABS: Record<string, [SectionId, string]> = {
  people: ['people', 'team'],
  invitations: ['people', 'invitations'],
  queues: ['service', 'queues'],
  'quick-replies': ['service', 'quick-replies'],
  brand: ['brand', 'brand'],
  companies: ['agency', 'companies'],
  audit: ['agency', 'audit'],
};

export type Query = Record<string, string | string[] | undefined>;
export const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The new address of `/team`, with its tab and company (criterion 4). */
export function teamAddress(query: Query): string {
  const wanted = one(query.tab) ?? '';
  const [section, tab] = (Object.hasOwn(TEAM_TABS, wanted) && TEAM_TABS[wanted]) || [
    'people' as const,
    'team',
  ];
  const company = one(query.company);
  const q = new URLSearchParams({ tab, ...(company ? { company } : {}) });
  return `/settings/${section}?${q}`;
}

/**
 * The new address of `/sales/fields`, `/sales/store` and its events (92-sales-tabs criterion 13); who
 * manages no company goes to Sales.
 */
export function salesSettingsAddress(
  me: Pick<Me, 'companies'>,
  tab: 'fields' | 'store',
  query: Query,
): string {
  if (!me.companies.some((c) => c.role === 'admin')) return '/sales';
  const company = one(query.companyId);
  return `/settings/sales?${new URLSearchParams({ tab, ...(company ? { company } : {}) })}`;
}

export interface Member {
  id: string;
  name: string;
  email: string | null;
  master: boolean;
  companies: { id: string; name: string; role: 'admin' | 'agent' }[];
}

/** Who a company's list shows: its people and the agency's masters; with no company, everybody. */
export const peopleOf = (list: Member[], companyId: string | null) =>
  companyId === null
    ? list
    : list.filter((m) => m.master || m.companies.some((c) => c.id === companyId));

/**
 * Whose people and invitations a page of `companyId` lists. With one company only there is no picker,
 * so a master finds there also who is left in an archived one (91-operation-mode criterion 10).
 */
export const listedCompany = (me: Pick<Me, 'mode' | 'isMaster'>, companyId: string | null) =>
  me.isMaster && !severalCompanies(me) ? null : companyId;

/** What a row says of a person: a role, or in how many companies they work (`all`). */
export function standing(
  m: Member,
  companyId: string | null,
): 'master' | 'admin' | 'agent' | number {
  if (m.master) return 'master';
  if (companyId) return m.companies.find((c) => c.id === companyId)?.role ?? 0;
  return m.companies.length === 1 && m.companies[0] ? m.companies[0].role : m.companies.length;
}

/**
 * Whether a person's row opens (criterion 8): any for a master; for a company's admin an attendant
 * of it, or themselves.
 */
export function canEdit(
  me: Pick<Me, 'user' | 'isMaster' | 'companies'>,
  m: Member,
  companyId: string | null,
): boolean {
  if (me.isMaster) return true;
  if (!companyId || me.companies.find((c) => c.id === companyId)?.role !== 'admin') return false;
  const role = m.companies.find((c) => c.id === companyId)?.role;
  return role === 'agent' || (role === 'admin' && m.id === me.user.id);
}

/** The company whose domain a person's new password link also opens on, or null for none. */
export function linkCompany(
  m: Member,
  companies: readonly { id: string; status: 'active' | 'archived' }[],
): string | null {
  if (m.master) return null;
  // an archived company's domain lets nobody in, so it does not count
  const works = m.companies.filter(
    (c) => companies.find((x) => x.id === c.id)?.status === 'active',
  );
  return works.length === 1 ? (works[0]?.id ?? null) : null;
}

/** The one-time invitations of a list: a company's, all of the companies', or the masters'. */
export const invitationsOf = <T extends { role: string; company: { id: string } | null }>(
  list: T[],
  of: { companyId: string | null } | 'masters',
): T[] =>
  list.filter((i) =>
    of === 'masters'
      ? i.role === 'master'
      : i.role !== 'master' && (of.companyId === null || i.company?.id === of.companyId),
  );

/**
 * Whether a master's People picker offers "All companies" (criterion 8): not with one company alone,
 * where it would show the same list.
 */
export const offersAll = (active: number, every: number) => active !== 1 || every > 1;

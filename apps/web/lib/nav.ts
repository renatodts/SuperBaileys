import { type Brand, canWork } from './brand';
import type { Translate } from './i18n';
import { severalAgencies } from './mode';
import { hasSettings } from './settings';
import type { Me } from './types';

/** A page of the main navigation. */
export type NavId = 'inbox' | 'contacts' | 'sales' | 'numbers' | 'bots' | 'settings';

export interface NavItem {
  id: NavId;
  href: string;
  label: string;
  icon: 'chat' | 'contacts' | 'sales' | 'phone' | 'bot' | 'settings';
}

type NavMe = Pick<
  Me,
  'activeAgencyId' | 'companies' | 'isMaster' | 'isSuperAdmin' | 'canManageTeam'
>;

/**
 * The main navigation of a user, in order: the one list for the side rail, the tablet row and the
 * phone drawer (37-mobile-drawer criterion 15, AD-054).
 */
export function navItems(tr: Translate, me: NavMe): NavItem[] {
  const items: NavItem[] = [];
  const work = canWork(me);
  if (work) {
    items.push(
      { id: 'inbox', href: '/', label: tr('common.conversations'), icon: 'chat' },
      { id: 'contacts', href: '/contacts', label: tr('shell.contacts'), icon: 'contacts' },
      { id: 'sales', href: '/sales', label: tr('shell.sales'), icon: 'sales' },
      { id: 'numbers', href: '/numbers', label: tr('numbers.devices'), icon: 'phone' },
    );
  }
  if (me.canManageTeam && work)
    items.push({ id: 'bots', href: '/bots', label: tr('common.bots'), icon: 'bot' });
  if (hasSettings(me))
    items.push({
      id: 'settings',
      href: '/settings',
      label: tr('settings.settings'),
      icon: 'settings',
    });
  return items;
}

/**
 * The name at the top of the phone drawer (criterion 21): the agency's, or on a custom domain with
 * a company's brand the company's (80-company-brand criterion 14).
 */
export function placeName(
  me: Pick<Me, 'agencies' | 'activeAgencyId' | 'companies' | 'mode'>,
  brand: Pick<Brand, 'pinned' | 'companyId'>,
): string | null {
  const company = brand.pinned && me.companies.find((c) => c.id === brand.companyId);
  if (company) return company.name;
  // 91-operation-mode criterion 12
  const only = !severalAgencies(me) && me.companies.length === 1 ? me.companies[0] : null;
  return only ? only.name : activeAgencyName(me);
}

/** The name of the agency the user works in. */
export function activeAgencyName(me: Pick<Me, 'agencies' | 'activeAgencyId'>): string | null {
  return me.agencies.find((a) => a.id === me.activeAgencyId)?.name ?? null;
}

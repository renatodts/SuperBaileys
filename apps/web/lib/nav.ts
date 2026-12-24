import { type Brand, canWork } from './brand';
import type { Translate } from './i18n';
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

type NavMe = Pick<Me, 'workspaces' | 'isSuperAdmin' | 'canManageTeam' | 'platform'>;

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
 * The name at the top of the phone drawer (criterion 21): the only workspace's, or on a custom domain
 * the one it belongs to (80-company-brand criterion 14). With several, none says where one is.
 */
export function placeName(
  me: Pick<Me, 'workspaces'>,
  brand: Pick<Brand, 'pinned' | 'workspaceId'>,
): string | null {
  const pinned = brand.pinned && me.workspaces.find((c) => c.id === brand.workspaceId);
  if (pinned) return pinned.name;
  return me.workspaces.length === 1 ? (me.workspaces[0]?.name ?? null) : null;
}

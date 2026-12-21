import { canWork } from './brand';
import type { Me } from './types';

/** A page of the main navigation. */
export type NavId = 'inbox' | 'contacts' | 'sales' | 'numbers' | 'bots' | 'team' | 'admin';

export interface NavItem {
  id: NavId;
  href: string;
  label: string;
  icon: 'chat' | 'contacts' | 'sales' | 'phone' | 'bot' | 'team' | 'admin';
}

type NavMe = Pick<
  Me,
  'activeAgencyId' | 'companies' | 'isMaster' | 'isSuperAdmin' | 'canManageTeam'
>;

/**
 * The main navigation of a user, in order: the one list for the side rail, the tablet row and the
 * phone drawer (37-mobile-drawer criterion 15, AD-054).
 */
export function navItems(me: NavMe): NavItem[] {
  const items: NavItem[] = [];
  const work = canWork(me);
  if (work) {
    items.push(
      { id: 'inbox', href: '/', label: 'Conversas', icon: 'chat' },
      { id: 'contacts', href: '/contacts', label: 'Contatos', icon: 'contacts' },
      { id: 'sales', href: '/sales', label: 'Vendas', icon: 'sales' },
      { id: 'numbers', href: '/numbers', label: 'Números', icon: 'phone' },
    );
  }
  if (me.canManageTeam && work)
    items.push({ id: 'bots', href: '/bots', label: 'Bots', icon: 'bot' });
  if (me.canManageTeam) items.push({ id: 'team', href: '/team', label: 'Equipe', icon: 'team' });
  if (me.isSuperAdmin) items.push({ id: 'admin', href: '/admin', label: 'Admin', icon: 'admin' });
  return items;
}

/** The name of the agency the user works in, shown at the top of the phone drawer (criterion 21). */
export function activeAgencyName(me: Pick<Me, 'agencies' | 'activeAgencyId'>): string | null {
  return me.agencies.find((a) => a.id === me.activeAgencyId)?.name ?? null;
}

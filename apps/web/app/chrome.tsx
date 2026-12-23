'use client';

import { Drawer, Menu } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { clearSessions } from '../lib/builder';
import { api } from '../lib/client';
import type { MessageKey } from '../lib/i18n';
import { severalCompanies } from '../lib/mode';
import { navItems, placeName } from '../lib/nav';
import { listenRealtime } from '../lib/realtime';
import type { Theme } from '../lib/theme';
import type { Me, NumberItem } from '../lib/types';
import type { Typing } from '../lib/viewing';
import { BrandMark, useBrand } from './brand';
import { useT } from './i18n';
import { usePanelPresence } from './panel-presence';
import { useTheme } from './theme';
import { Avatar, Icon, type IconName } from './visual';

export interface RealtimeEvent {
  kind:
    | 'conversation'
    | 'message'
    | 'number'
    | 'contact'
    | 'deal'
    | 'order'
    | 'history'
    | 'viewing'
    | 'typing';
  companyId: string;
  dealId?: string;
  conversationId?: string;
  contactId?: string;
  numberId?: string;
  /** Only with `typing` (57-inbox-replies). */
  typing?: Typing;
}

/** Live changes from `GET /api/events` (AD-016), over the page's one stream. */
export function useRealtime(onEvent: (e: RealtimeEvent) => void, onReconnect?: () => void) {
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const reconnect = useRef(onReconnect);
  reconnect.current = onReconnect;
  useEffect(
    () =>
      listenRealtime({
        event: (e) => handler.current(e as RealtimeEvent),
        reconnect: () => reconnect.current?.(),
      }),
    [],
  );
}

/** The phone layout of the top bar: the drawer replaces the bottom bar (AD-054). */
const PHONE = '(max-width: 820px)';

const THEME_ITEMS: [Theme, IconName, MessageKey][] = [
  ['system', 'monitor', 'shell.themeSystem'],
  ['light', 'sun', 'shell.themeLight'],
  ['dark', 'moon', 'shell.themeDark'],
];

export function TopBar({
  me,
  current,
  onProfile = current === 'profile',
}: {
  me: Me;
  current: 'inbox' | 'contacts' | 'sales' | 'numbers' | 'bots' | 'settings' | 'profile';
  /** My profile is open; for who has more of Settings, `current` is Settings then. */
  onProfile?: boolean;
}) {
  const tr = useT();
  const brand = useBrand();
  const { theme, setTheme } = useTheme();
  usePanelPresence();
  const items = navItems(tr, me);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const bar = useRef<HTMLElement>(null);
  const place = placeName(me, brand);
  const showAgencies = me.agencies.length > 1 && !brand.pinned;
  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    clearSessions(window.sessionStorage);
    window.location.href = '/login';
  }
  async function switchAgency(agencyId: string) {
    await api('/me/agency', { method: 'POST', body: { agencyId } });
    window.location.reload();
  }
  const links = (inDrawer: boolean) =>
    items.map((item) => (
      <a
        key={item.id}
        href={item.href}
        data-tour={`nav-${item.id}`}
        aria-current={current === item.id ? 'page' : undefined}
        onClick={(e) => {
          // The current page's item only closes the drawer (criterion 3).
          if (inDrawer && current === item.id) {
            e.preventDefault();
            setMenuOpen(false);
          }
        }}
      >
        <Icon name={item.icon} />
        {item.label}
      </a>
    ));
  const agencySelect = (
    <select
      aria-label={tr('common.agency')}
      value={me.activeAgencyId ?? ''}
      onChange={(e) => void switchAgency(e.target.value)}
    >
      {me.agencies.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
        </option>
      ))}
    </select>
  );
  return (
    <header className="topbar" ref={bar}>
      {items.length > 0 && (
        <button
          type="button"
          className="menu-button"
          data-tour="menu"
          ref={menuButton}
          aria-label={tr('shell.openMenu')}
          aria-expanded={menuOpen}
          aria-controls="main-menu"
          onClick={() => setMenuOpen(true)}
        >
          <Icon name="menu" />
        </button>
      )}
      <BrandMark />
      <nav aria-label={tr('shell.main')}>{links(false)}</nav>
      {showAgencies && agencySelect}
      <div className="account" data-tour="profile">
        <Menu
          label={tr('shell.accountOf', { name: me.user.name })}
          className={`account-button${current === 'profile' ? ' current' : ''}`}
          icon={
            <>
              <Avatar name={me.user.name} />
              <span className="account-name">{me.user.name}</span>
              <Icon name="updown" size={16} />
            </>
          }
          items={[
            {
              id: 'profile',
              label: tr('settings.myProfile'),
              icon: <Icon name="user" />,
              href: '/settings/profile',
              current: onProfile,
            },
            ...THEME_ITEMS.map(([id, icon, label]) => ({
              id,
              label: tr(label),
              icon: <Icon name={icon} />,
              group: tr('shell.theme'),
              chosen: theme === id,
              onSelect: () => setTheme(id),
            })),
            {
              id: 'logout',
              label: tr('common.signOut'),
              icon: <Icon name="logout" />,
              onSelect: () => void logout(),
            },
          ]}
        />
      </div>
      {items.length > 0 && (
        <Drawer
          id="main-menu"
          label={tr('shell.menu')}
          open={menuOpen}
          onOpenChange={setMenuOpen}
          returnFocus={menuButton}
          openZone={bar}
          media={PHONE}
          canSwipe={() =>
            window.matchMedia(PHONE).matches &&
            !!menuButton.current?.checkVisibility() &&
            !document.querySelector('dialog[open], .ui-menu:popover-open')
          }
        >
          <div className="menu-head">
            {place ? <strong>{place}</strong> : <span />}
            <button
              type="button"
              aria-label={tr('shell.closeMenu')}
              onClick={() => setMenuOpen(false)}
            >
              <Icon name="close" />
            </button>
          </div>
          {showAgencies && agencySelect}
          <nav aria-label={tr('shell.main')} className="menu-nav">
            {links(true)}
          </nav>
        </Drawer>
      )}
    </header>
  );
}

/** Numbers of the user's companies, refetched on `number` events and every 60 s (criterion 35). */
export function useNumbers() {
  const [numbers, setNumbers] = useState<NumberItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      setNumbers(await api<NumberItem[]>('/numbers'));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 60_000);
    return () => clearInterval(t);
  }, [load]);
  return { numbers, failed, reload: load };
}

export function NumbersBanner({ me, numbers }: { me: Me; numbers: NumberItem[] | null }) {
  const tr = useT();
  const problems = (numbers ?? []).filter((n) => n.problem);
  if (problems.length === 0) return null;
  return (
    <div className="banner" role="status">
      {problems.map((n) => (
        <p key={n.id}>
          {severalCompanies(me)
            ? tr('shell.theNumberNCompanyIsDisconnected', { n: n.label, company: n.company.name })
            : tr('shell.theNumberNIsDisconnected', { n: n.label })}{' '}
          <a href="/numbers">{tr('shell.seeNumbers')}</a>
        </p>
      ))}
    </div>
  );
}

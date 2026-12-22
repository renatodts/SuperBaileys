'use client';

import { Drawer } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { clearSessions } from '../lib/builder';
import { api } from '../lib/client';
import { activeAgencyName, navItems } from '../lib/nav';
import type { Me, NumberItem } from '../lib/types';
import type { Typing } from '../lib/viewing';
import { BrandMark, useBrand } from './brand';
import { usePanelPresence } from './panel-presence';
import { Avatar, Icon } from './visual';

export interface RealtimeEvent {
  kind:
    | 'conversation'
    | 'message'
    | 'number'
    | 'contact'
    | 'deal'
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

/** Live changes from `GET /api/events` (AD-016); reconnects after a drop and after an error answer. */
export function useRealtime(onEvent: (e: RealtimeEvent) => void, onReconnect?: () => void) {
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const reconnect = useRef(onReconnect);
  reconnect.current = onReconnect;
  useEffect(() => {
    let source: EventSource | undefined;
    let opened = false;
    let retryMs = 1000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const open = () => {
      const es = new EventSource('/api/events');
      source = es;
      es.addEventListener('change', (msg) => {
        try {
          handler.current(JSON.parse((msg as MessageEvent).data) as RealtimeEvent);
        } catch {
          // ignore a malformed event
        }
      });
      // after a drop, refetch what may have changed meanwhile
      es.onopen = () => {
        if (opened) reconnect.current?.();
        opened = true;
        retryMs = 1000;
      };
      // The browser retries a dropped stream by itself, but gives up for good after an error
      // answer (a 502 while the api is being replaced, AD-030): open a new one, with backoff.
      es.onerror = () => {
        if (es.readyState !== EventSource.CLOSED || done) return;
        timer = setTimeout(open, retryMs);
        retryMs = Math.min(retryMs * 2, 30_000);
      };
    };
    open();
    return () => {
      done = true;
      if (timer) clearTimeout(timer);
      source?.close();
    };
  }, []);
}

/** The phone layout of the top bar: the drawer replaces the bottom bar (AD-054). */
const PHONE = '(max-width: 820px)';

export function TopBar({
  me,
  current,
}: {
  me: Me;
  current: 'inbox' | 'contacts' | 'sales' | 'numbers' | 'bots' | 'team' | 'admin' | 'profile';
}) {
  const brand = useBrand();
  usePanelPresence();
  const items = navItems(me);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const bar = useRef<HTMLElement>(null);
  const agencyName = activeAgencyName(me);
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
      aria-label="Agência"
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
          ref={menuButton}
          aria-label="Abrir menu"
          aria-expanded={menuOpen}
          aria-controls="main-menu"
          onClick={() => setMenuOpen(true)}
        >
          <Icon name="menu" />
        </button>
      )}
      <BrandMark />
      <nav aria-label="Principal">{links(false)}</nav>
      {showAgencies && agencySelect}
      <div className="account">
        <a
          className="who"
          href="/profile"
          title="Meu perfil"
          aria-current={current === 'profile' ? 'page' : undefined}
        >
          <Avatar name={me.user.name} />
          <span>{me.user.name}</span>
        </a>
        <button type="button" aria-label="Sair" title="Sair" onClick={() => void logout()}>
          <Icon name="logout" />
        </button>
      </div>
      {items.length > 0 && (
        <Drawer
          id="main-menu"
          label="Menu"
          open={menuOpen}
          onOpenChange={setMenuOpen}
          returnFocus={menuButton}
          openZone={bar}
          media={PHONE}
          canSwipe={() =>
            window.matchMedia(PHONE).matches &&
            !!menuButton.current?.checkVisibility() &&
            !document.querySelector('dialog[open]')
          }
        >
          <div className="menu-head">
            {agencyName ? <strong>{agencyName}</strong> : <span />}
            <button type="button" aria-label="Fechar menu" onClick={() => setMenuOpen(false)}>
              <Icon name="close" />
            </button>
          </div>
          {showAgencies && agencySelect}
          <nav aria-label="Principal" className="menu-nav">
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

export function NumbersBanner({ numbers }: { numbers: NumberItem[] | null }) {
  const problems = (numbers ?? []).filter((n) => n.problem);
  if (problems.length === 0) return null;
  return (
    <div className="banner" role="status">
      {problems.map((n) => (
        <p key={n.id}>
          O número {n.label} ({n.company.name}) está desconectado.{' '}
          <a href="/numbers">Ver números</a>
        </p>
      ))}
    </div>
  );
}

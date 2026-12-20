'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { canWork } from '../lib/brand';
import { api } from '../lib/client';
import type { Me, NumberItem } from '../lib/types';
import { BrandMark, useBrand } from './brand';
import { Avatar, Icon } from './visual';

export interface RealtimeEvent {
  kind: 'conversation' | 'message' | 'number' | 'contact' | 'deal';
  companyId: string;
  dealId?: string;
  conversationId?: string;
  contactId?: string;
  numberId?: string;
}

/** Live changes from `GET /api/events` (AD-016); the browser reconnects on its own. */
export function useRealtime(onEvent: (e: RealtimeEvent) => void, onReconnect?: () => void) {
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const reconnect = useRef(onReconnect);
  reconnect.current = onReconnect;
  useEffect(() => {
    const source = new EventSource('/api/events');
    let opened = false;
    source.addEventListener('change', (msg) => {
      try {
        handler.current(JSON.parse((msg as MessageEvent).data) as RealtimeEvent);
      } catch {
        // ignore a malformed event
      }
    });
    // after a drop, refetch what may have changed meanwhile
    source.onopen = () => {
      if (opened) reconnect.current?.();
      opened = true;
    };
    return () => source.close();
  }, []);
}

export function TopBar({
  me,
  current,
}: {
  me: Me;
  current: 'inbox' | 'contacts' | 'sales' | 'numbers' | 'bots' | 'team' | 'admin' | 'profile';
}) {
  const brand = useBrand();
  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    window.location.href = '/login';
  }
  async function switchAgency(agencyId: string) {
    await api('/me/agency', { method: 'POST', body: { agencyId } });
    window.location.reload();
  }
  return (
    <header className="topbar">
      <BrandMark />
      <nav aria-label="Principal">
        {canWork(me) && (
          <>
            <a href="/" aria-current={current === 'inbox' ? 'page' : undefined}>
              <Icon name="chat" />
              Conversas
            </a>
            <a href="/contacts" aria-current={current === 'contacts' ? 'page' : undefined}>
              <Icon name="contacts" />
              Contatos
            </a>
            <a href="/sales" aria-current={current === 'sales' ? 'page' : undefined}>
              <Icon name="sales" />
              Vendas
            </a>
            <a href="/numbers" aria-current={current === 'numbers' ? 'page' : undefined}>
              <Icon name="phone" />
              Números
            </a>
          </>
        )}
        {me.canManageTeam && canWork(me) && (
          <a href="/bots" aria-current={current === 'bots' ? 'page' : undefined}>
            <Icon name="bot" />
            Bots
          </a>
        )}
        {me.canManageTeam && (
          <a href="/team" aria-current={current === 'team' ? 'page' : undefined}>
            <Icon name="team" />
            Equipe
          </a>
        )}
        {me.isSuperAdmin && (
          <a href="/admin" aria-current={current === 'admin' ? 'page' : undefined}>
            <Icon name="admin" />
            Admin
          </a>
        )}
      </nav>
      {me.agencies.length > 1 && !brand.pinned && (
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
      )}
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

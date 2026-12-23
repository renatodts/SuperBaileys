'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/client';
import { personLabel } from '../../lib/crm';
import type { DealStatus, FunnelCount, SalesTab } from '../../lib/sales';
import type { Me } from '../../lib/types';
import { TopBar } from '../chrome';
import { useCompanyChoice } from '../company-choice';
import { useT } from '../i18n';
import { Tabs } from '../ui';
import { Icon } from '../visual';
import { SalesBoard } from './board';
import { ClosedSales } from './closed';
import { useFunnelChoice } from './funnels';
import { NewDealDialog } from './new-deal';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Changes the address without loading the page: what it opens is what a reload shows. */
function setAddress(change: Record<string, string | null>) {
  const here = new URL(window.location.href);
  for (const [k, v] of Object.entries(change)) {
    if (v === null) here.searchParams.delete(k);
    else here.searchParams.set(k, v);
  }
  history.replaceState(null, '', `${here.pathname}${here.search}`);
}

/**
 * "Sales" (92-sales-tabs, AD-112): what is being negotiated, what was won and what was lost, in one
 * switch (Renato, 2026-12-23). The company, the search, the person's own and the contact of a link hold in all.
 */
export function Sales({
  me,
  companyId: wantedCompany,
  contact: wantedContact,
  pipeline: wantedPipeline,
  tab: wantedTab,
}: {
  me: Me;
  companyId?: string | undefined;
  contact?: string | undefined;
  /** The funnel a link opens (63-sales-pipelines criterion 5). */
  pipeline?: string | undefined;
  tab: SalesTab;
}) {
  const tr = useT();
  const companies = [...me.companies].sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
  // 48-screen-layout criterion 11: the link's company, else the remembered one, the default, the first
  const [companyId, setCompanyId] = useCompanyChoice(me.user.id, companies, wantedCompany);
  const funnel = useFunnelChoice(me.user.id, companyId, wantedPipeline);
  const [funnels, setFunnels] = useState<FunnelCount[]>([]);
  const [tab, setTab] = useState<SalesTab>(wantedTab);
  // 10-chat-voice-deals criterion 13: only this contact's deals, by id, until "Clear"
  const [contact, setContact] = useState<{ id: string; label: string | null } | null>(
    wantedContact && UUID.test(wantedContact) ? { id: wantedContact, label: null } : null,
  );
  useEffect(() => {
    if (!contact || contact.label !== null) return;
    void api<{ name: string | null; phone: string | null }>(`/contacts/${contact.id}`)
      .then((c) =>
        setContact((x) => (x?.id === contact.id ? { ...x, label: personLabel(tr, c) } : x)),
      )
      .catch(() =>
        setContact((x) =>
          x?.id === contact.id ? { ...x, label: tr('sales.contactUnavailable') } : x,
        ),
      );
  }, [contact, tr]);
  const [mine, setMine] = useState(false);
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  /** The pipeline on the board, which is the company's default when nobody picked one. */
  const shown = useRef<string | null>(null);
  /** Grows when a deal was made here, so the tab reads again and a filter of its own is off. */
  const [made, setMade] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => setQuery(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  function show(next: SalesTab) {
    setTab(next);
    setAddress({ tab: next === 'open' ? null : next });
  }

  function openFunnel(id: string) {
    funnel.choose(id);
    // a link's funnel is no longer what the page shows
    setAddress({ pipeline: null });
  }

  function clearContact() {
    setContact(null);
    setAddress({ contact: null });
  }

  /** The new deal is on screen: with the closed sales, or in its funnel (criterion 10). */
  function created(pipelineId: string, result: DealStatus) {
    if (result === 'won') {
      setQ('');
      setQuery('');
      setMine(false);
      clearContact();
      show('closed');
    } else {
      if (pipelineId && pipelineId !== (shown.current ?? funnel.id)) openFunnel(pipelineId);
      show('open');
    }
    setMade((n) => n + 1);
  }

  const canManage = me.companies.some((c) => c.id === companyId && c.role === 'admin');
  const closed = tab === 'closed';
  const search: ReactNode = (
    <input
      type="search"
      aria-label={closed ? tr('closedSales.search') : tr('sales.searchDeals')}
      placeholder={closed ? tr('closedSales.searchHint') : tr('sales.searchByTitleContactOrPhone')}
      value={q}
      maxLength={100}
      onChange={(e) => setQ(e.target.value)}
    />
  );
  const contactChip: ReactNode = contact && (
    <p className="list-filter">
      <span className="chip contact-filter">
        <span title={contact.label ?? undefined}>
          {tr('sales.contactContact', { contact: contact.label ?? '…' })}
        </span>
        <button type="button" className="link" onClick={clearContact}>
          {tr('sales.clear')}
        </button>
      </span>
    </p>
  );
  const shared = { companyId, query, search, contactId: contact?.id, contactChip, mine };

  return (
    <div className="app">
      <TopBar me={me} current="sales" />
      <main className="page sales">
        <div className="sales-head">
          <div className="sales-title">
            <h1>{tr('sales.sales')}</h1>
            {companies.length > 1 && (
              <select
                aria-label={tr('common.company')}
                value={companyId}
                onChange={(e) => {
                  funnel.unlink();
                  shown.current = null;
                  setFunnels([]);
                  // the contact of the link is not of the other company
                  clearContact();
                  setCompanyId(e.target.value);
                  setAddress({ companyId: e.target.value, pipeline: null });
                }}
              >
                {companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="row-actions">
            {canManage && (
              <a className="button" href={`/settings/sales?company=${companyId}`}>
                {tr('closedSales.configure')}
              </a>
            )}
            <button type="button" className="primary" onClick={() => setCreating(true)}>
              <Icon name="plus" size={16} /> {tr('sales.newDeal')}
            </button>
          </div>
        </div>
        <Tabs
          tabs={[
            { id: 'open' as const, label: tr('closedSales.negotiation') },
            { id: 'closed' as const, label: tr('closedSales.closed') },
            { id: 'lost' as const, label: tr('sales.lost') },
          ]}
          value={tab}
          onChange={show}
        />
        {companyId && tab !== 'closed' && (
          <SalesBoard
            key={`${companyId} ${tab}`}
            {...shared}
            funnel={funnel}
            funnels={funnels}
            setFunnels={setFunnels}
            onFunnel={openFunnel}
            shown={shown}
            status={tab}
            onMine={setMine}
            made={made}
          />
        )}
        {companyId && tab === 'closed' && (
          <ClosedSales key={`${companyId} ${made}`} {...shared} onMine={setMine} />
        )}
        {creating && companyId && (
          <NewDealDialog
            companyId={companyId}
            userId={me.user.id}
            pipelineId={funnel.id ?? undefined}
            onClose={() => setCreating(false)}
            onCreated={created}
          />
        )}
      </main>
    </div>
  );
}

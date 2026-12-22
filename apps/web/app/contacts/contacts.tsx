'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { lacksCompany } from '../../lib/brand';
import { ApiError, api } from '../../lib/client';
import {
  type ContactPage,
  contactName,
  phoneLabel,
  type SuggestionFilter,
  type TagView,
} from '../../lib/crm';
import type { Me } from '../../lib/types';
import { TopBar, useRealtime } from '../chrome';
import { useT } from '../i18n';
import { NoCompany, Tabs } from '../ui';
import { ExportButton } from './export';
import { FieldsAdmin } from './fields';
import { ImportButton, NewContactButton } from './import';
import { Duplicates } from './merge';
import { SuggestedTags } from './suggested-tags';
import { TagsAdmin, useTags } from './tags';

type Tab = 'contacts' | 'tags' | 'suggested' | 'fields' | 'duplicates';

/** "Contatos" (08-crm S1-S3, S5): the list, and for admins the tags and fields tabs. */
export function Contacts({ me }: { me: Me }) {
  const tr = useT();
  const managed = me.companies.filter((c) => c.role === 'admin');
  const [tab, setTab] = useState<Tab>('contacts');
  // who a suggested tag is about, in the list's own filter (64-tag-suggestions criterion 8)
  const [suggestion, setSuggestion] = useState<SuggestionFilter | null>(null);
  const clearSuggestion = useCallback(() => setSuggestion(null), []);
  const tabs: { id: Tab; label: string }[] = [{ id: 'contacts', label: tr('contacts.contacts') }];
  // Criterion 14: only company admins and masters see the definition tabs.
  if (managed.length > 0) {
    tabs.push(
      { id: 'tags', label: tr('contacts.tags') },
      { id: 'suggested', label: tr('contacts.suggestedTags') },
      { id: 'fields', label: tr('contacts.fields') },
      { id: 'duplicates', label: tr('contacts.duplicates') },
    );
  }
  return (
    <div className="app">
      <TopBar me={me} current="contacts" />
      <main className="page contacts">
        <h1>{tr('contacts.contacts')}</h1>
        <p className="muted">{tr('contacts.theCustomersOfYourCompaniesWith')}</p>
        {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={setTab} />}
        {lacksCompany(me) && <NoCompany />}
        {tab === 'contacts' && !lacksCompany(me) && (
          <ContactList
            me={me}
            managed={managed}
            suggestion={suggestion}
            onSuggestionGone={clearSuggestion}
          />
        )}
        {tab === 'tags' && <TagsAdmin companies={managed} userId={me.user.id} />}
        {tab === 'suggested' && (
          <SuggestedTags
            companies={managed}
            userId={me.user.id}
            onShowContacts={(s) => {
              setSuggestion(s);
              setTab('contacts');
            }}
          />
        )}
        {tab === 'fields' && <FieldsAdmin companies={managed} userId={me.user.id} />}
        {tab === 'duplicates' && <Duplicates companies={managed} userId={me.user.id} />}
      </main>
    </div>
  );
}

export function TagChips({ tags }: { tags: TagView[] }) {
  if (tags.length === 0) return null;
  return (
    <span className="chips">
      {tags.map((t) => (
        <span key={t.id} className={`chip tag-${t.color}`}>
          {t.name}
        </span>
      ))}
    </span>
  );
}

function ContactList({
  me,
  managed,
  suggestion,
  onSuggestionGone,
}: {
  me: Me;
  managed: Me['companies'];
  suggestion: SuggestionFilter | null;
  onSuggestionGone: () => void;
}) {
  const tr = useT();
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [companyId, setCompanyId] = useState(suggestion?.companyId ?? '');
  const [tagId, setTagId] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ContactPage | null>(null);
  const [failed, setFailed] = useState(false);
  const manyCompanies = me.companies.length > 1;
  const { tags } = useTags(companyId || null);

  // Debounced search: the api filters (criterion 3).
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(q);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const suggestionId = suggestion?.id;
  const load = useCallback(async () => {
    const p = new URLSearchParams({ page: String(page) });
    if (query.trim()) p.set('q', query.trim());
    if (companyId) p.set('companyId', companyId);
    if (tagId) p.set('tagId', tagId);
    if (suggestionId) p.set('suggestionId', suggestionId);
    try {
      setData(await api<ContactPage>(`/contacts?${p}`));
      setFailed(false);
    } catch (err) {
      // applied or discarded meanwhile: the list goes back to everybody
      if (suggestionId && err instanceof ApiError && err.code === 'not_found') onSuggestionGone();
      else setFailed(true);
    }
  }, [page, query, companyId, tagId, suggestionId, onSuggestionGone]);

  useEffect(() => {
    void load();
  }, [load]);

  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  useRealtime(
    (e) => {
      if (e.kind !== 'contact') return;
      if (pending.current) clearTimeout(pending.current);
      pending.current = setTimeout(() => void load(), 200);
    },
    () => void load(),
  );

  const from = data && data.total > 0 ? (data.page - 1) * data.pageSize + 1 : 0;
  const to = data ? Math.min(data.total, data.page * data.pageSize) : 0;
  const searching = query.trim() !== '' || tagId !== '' || companyId !== '' || !!suggestion;

  return (
    <section aria-label={tr('contacts.contactList')}>
      <div className="row-actions contact-actions">
        <NewContactButton companies={me.companies} userId={me.user.id} />
        {/* Criterion 32: agents never see the import. */}
        {managed.length > 0 && <ImportButton companies={managed} userId={me.user.id} />}
        {managed.length > 0 && (
          <ExportButton
            companies={managed}
            companyId={companyId}
            q={query}
            tag={tags?.find((t) => t.id === tagId) ?? null}
            suggestion={suggestion}
          />
        )}
      </div>
      <div className="contact-filters">
        <input
          type="search"
          aria-label={tr('contacts.searchContacts')}
          placeholder={tr('contacts.searchByNameOrPhone')}
          value={q}
          maxLength={100}
          onChange={(e) => setQ(e.target.value)}
        />
        {manyCompanies && (
          <select
            aria-label={tr('common.company')}
            value={companyId}
            onChange={(e) => {
              setCompanyId(e.target.value);
              setTagId('');
              if (suggestion) onSuggestionGone();
              setPage(1);
            }}
          >
            <option value="">{tr('contacts.allCompanies')}</option>
            {me.companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
        {tags && tags.length > 0 && (
          <select
            aria-label={tr('common.tag')}
            value={tagId}
            onChange={(e) => {
              setTagId(e.target.value);
              setPage(1);
            }}
          >
            <option value="">{tr('contacts.allTags')}</option>
            {tags.map((t) => (
              <option key={t.id} value={t.id}>
                {manyCompanies && !companyId
                  ? `${t.name} (${me.companies.find((c) => c.id === t.companyId)?.name ?? ''})`
                  : t.name}
              </option>
            ))}
          </select>
        )}
      </div>
      {suggestion && (
        <p className="chips list-filter">
          <span className="chip">
            {tr('contacts.suggestedTagSuggestion', { suggestion: suggestion.name })}
            <button
              type="button"
              aria-label={tr('contacts.removeTheFilterOfTheSuggested', {
                suggestion: suggestion.name,
              })}
              onClick={() => {
                setPage(1);
                onSuggestionGone();
              }}
            >
              ×
            </button>
          </span>
        </p>
      )}
      {failed && (
        <p className="error" role="alert">
          {tr('contacts.couldntLoadTheContacts')}{' '}
          <button type="button" onClick={() => void load()}>
            {tr('common.tryAgain')}
          </button>
        </p>
      )}
      {!data && !failed && (
        <p className="muted" aria-busy="true">
          {tr('contacts.loadingContacts')}
        </p>
      )}
      {data && data.total === 0 && (
        <p className="empty">
          {searching ? tr('contacts.noContactsFound') : tr('contacts.noContactsYet')}
        </p>
      )}
      {data && data.total > 0 && (
        <>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">{tr('common.name')}</th>
                  <th scope="col">{tr('contacts.phone')}</th>
                  {manyCompanies && <th scope="col">{tr('common.company')}</th>}
                  <th scope="col">{tr('contacts.tags')}</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <a href={`/contacts/${c.id}`}>{contactName(tr, c.name)}</a>
                    </td>
                    <td className="nowrap">{phoneLabel(tr, c.phone)}</td>
                    {manyCompanies && <td>{c.company.name}</td>}
                    <td>
                      <TagChips tags={c.tags} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="pager">
            <span className="muted">
              {tr('contacts.showingFromToOfTotal', { from, to, total: data.total })}
            </span>
            {data.total > data.pageSize && (
              <span className="row-actions">
                <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                  {tr('contacts.previous')}
                </button>
                <button type="button" disabled={to >= data.total} onClick={() => setPage(page + 1)}>
                  {tr('contacts.next')}
                </button>
              </span>
            )}
          </div>
        </>
      )}
    </section>
  );
}

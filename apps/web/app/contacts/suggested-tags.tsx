'use client';

import { Bone, Bones, Card, Skeleton, useToast } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import {
  contactCount,
  type PairTag,
  pairReason,
  pairUseText,
  type SuggestedTag,
  type SuggestionFilter,
  sameTagName,
  suggestionErrorText,
  type TagPair,
  type TagSuggestions,
} from '../../lib/crm';
import type { Translate } from '../../lib/i18n';
import type { Me } from '../../lib/types';
import { useRealtime } from '../chrome';
import { useCompanyChoice } from '../company-choice';
import { rich, useT } from '../i18n';
import { EmptyState, ErrorLine, Modal, MoreMenu } from '../ui';
import { ColorSelect, useTags } from './tags';

const textOf = (tr: Translate, err: unknown) =>
  err instanceof ApiError
    ? suggestionErrorText(tr, err.code, err.body)
    : suggestionErrorText(tr, undefined);

/** The "Suggested tags" tab (64-tag-suggestions criteria 8-13): company admins only. */
export function SuggestedTags({
  companies,
  userId,
  onShowContacts,
}: {
  companies: Me['companies'];
  userId: string;
  onShowContacts: (filter: SuggestionFilter) => void;
}) {
  const tr = useT();
  const [companyId, setCompanyId] = useCompanyChoice(userId, companies);
  const [data, setData] = useState<TagSuggestions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const say = useToast('success');
  const refuse = useToast('error');
  const [applying, setApplying] = useState<SuggestedTag | null>(null);
  const [joining, setJoining] = useState<TagPair | null>(null);
  const [busy, setBusy] = useState(false);

  // a slower answer, or one of the company shown before, never replaces a newer one
  const asked = useRef(0);
  const load = useCallback(async () => {
    if (!companyId) return;
    asked.current += 1;
    const mine = asked.current;
    try {
      const next = await api<TagSuggestions>(
        `/tag-suggestions?companyId=${encodeURIComponent(companyId)}`,
      );
      if (mine !== asked.current) return;
      setData(next);
      setError(null);
    } catch (err) {
      if (mine === asked.current) setError(textOf(tr, err));
    }
  }, [companyId, tr]);
  useEffect(() => {
    setData(null);
    refuse(null);
    void load();
  }, [load, refuse]);
  useRealtime(
    (e) => {
      if (e.kind === 'contact') void load();
    },
    () => void load(),
  );

  /** An agent uses a tag only when it is on in the agent: the way there comes with the answer. */
  const done = (text: string) =>
    say(tr('contacts.doneForAiAgentsToUse', { done: text }), {
      label: tr('common.aiAgents'),
      href: '/bots/ai',
    });

  async function dismiss(path: string) {
    if (busy) return;
    setBusy(true);
    refuse(null);
    let failed: string | null = null;
    try {
      await api(path, { method: 'POST' });
    } catch (err) {
      failed = textOf(tr, err);
    }
    await load();
    if (failed) refuse(failed);
    setBusy(false);
  }

  return (
    <section className="suggested-tags" aria-label={tr('contacts.suggestedTags')}>
      {companies.length > 1 && (
        <div className="contact-filters">
          <select
            aria-label={tr('common.company')}
            value={companyId}
            onChange={(e) => setCompanyId(e.target.value)}
          >
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <ErrorLine error={error} />
      {!data && !error && (
        <Skeleton>
          <Bones n={2}>
            {() => (
              <Card title={<Bone w={130} />} description={<Bone w="60%" />}>
                <ul className="history-list suggestion-list">
                  <Bones n={2}>
                    {(i) => (
                      <li>
                        <div className="suggestion-name">
                          <strong>
                            <Bone w={90 + i * 40} />
                          </strong>
                          <Bone w={70} />
                        </div>
                        <div className="row-actions">
                          <Bone kind="button" w={86} />
                          <Bone kind="button" w={110} />
                        </div>
                      </li>
                    )}
                  </Bones>
                </ul>
              </Card>
            )}
          </Bones>
        </Skeleton>
      )}
      {data && (
        <>
          <Card
            title={tr('contacts.newTags')}
            description={tr('contacts.namesThatAiAgentsSuggestedDuring')}
          >
            {data.full && <p className="notice">{tr('contacts.thereAreTooManyOpenSuggestions')}</p>}
            {data.names.length === 0 ? (
              <EmptyState icon="spark" title={tr('contacts.noSuggestedTags')} />
            ) : (
              <ul className="history-list suggestion-list">
                {data.names.map((s) => (
                  <li key={s.id}>
                    <div className="suggestion-name">
                      <strong>{s.name}</strong>
                      <span className="muted">{contactCount(tr, s.contacts)}</span>
                    </div>
                    <div className="row-actions">
                      <button type="button" className="primary" onClick={() => setApplying(s)}>
                        {tr('common.apply')}
                      </button>
                      <button
                        type="button"
                        onClick={() => onShowContacts({ id: s.id, name: s.name, companyId })}
                      >
                        {tr('contacts.seeContacts')}
                      </button>
                      <MoreMenu
                        name={s.name}
                        items={[
                          {
                            id: 'dismiss',
                            label: tr('contacts.discard'),
                            danger: true,
                            question: tr('contacts.dismissTheSuggestionSNoContact', { s: s.name }),
                            onSelect: () => dismiss(`/tag-suggestions/${s.id}/dismiss`),
                          },
                        ]}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card
            title={tr('contacts.similarTags')}
            description={tr('contacts.tagsThatMayMeanTheSame')}
          >
            {data.pairs.length === 0 ? (
              <EmptyState icon="tag" title={tr('contacts.noSimilarTags')} />
            ) : (
              <ul className="history-list suggestion-list">
                {data.pairs.map((p) => (
                  <li key={p.id}>
                    <div className="suggestion-name">
                      <span className="chips">
                        {p.tags.map((t) => (
                          <span key={t.id} className={`chip tag-${t.color}`}>
                            {t.name}
                          </span>
                        ))}
                      </span>
                      <span className="muted">{pairReason(tr, p.reason)}</span>
                    </div>
                    <div className="row-actions">
                      <button type="button" className="primary" onClick={() => setJoining(p)}>
                        {tr('contacts.join')}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void dismiss(`/tag-merges/${p.id}/dismiss`)}
                      >
                        {tr('contacts.keepSeparate')}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
      {applying && (
        <ApplyDialog
          suggestion={applying}
          companyId={companyId}
          onClose={() => setApplying(null)}
          onStale={load}
          onDone={(text) => {
            setApplying(null);
            done(text);
            void load();
          }}
        />
      )}
      {joining && (
        <JoinDialog
          pair={joining}
          onClose={() => setJoining(null)}
          onStale={load}
          onDone={(text) => {
            setJoining(null);
            done(text);
            void load();
          }}
        />
      )}
    </section>
  );
}

function ApplyDialog({
  suggestion,
  companyId,
  onClose,
  onStale,
  onDone,
}: {
  suggestion: SuggestedTag;
  companyId: string;
  onClose: () => void;
  onStale: () => Promise<void>;
  onDone: (text: string) => void;
}) {
  const tr = useT();
  const { tags } = useTags(companyId);
  const [name, setName] = useState(suggestion.name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const existing = tags?.find((t) => sameTagName(t.name, name));

  async function apply(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const color = String(new FormData(e.currentTarget).get('color') ?? 'gray');
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ name: string; contacts: number }>(
        `/tag-suggestions/${suggestion.id}/apply`,
        { method: 'POST', body: { name, color } },
      );
      onDone(
        tr('contacts.tagRAppliedToContactcount', {
          r: r.name,
          contactCount: contactCount(tr, r.contacts),
        }),
      );
    } catch (err) {
      setError(textOf(tr, err));
      setBusy(false);
      await onStale();
    }
  }

  return (
    <Modal
      label={tr('contacts.applyTag')}
      title={tr('contacts.applyTag')}
      onClose={onClose}
      footer={
        <>
          <button className="primary" type="submit" form="suggestion-apply" disabled={busy}>
            {busy ? tr('contacts.applying') : tr('contacts.applyTag')}
          </button>
          <button type="button" onClick={onClose}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      <form
        id="suggestion-apply"
        className="stack"
        onSubmit={(e) => void apply(e)}
        aria-label={tr('contacts.applyTag')}
      >
        <p>
          {tr('contacts.theContactsOfTheSuggestionContacts', { contacts: suggestion.contacts })}
        </p>
        <label>
          {tr('contacts.tagName')}
          <input
            name="name"
            required
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {existing ? (
          <p aria-live="polite">
            {rich(
              tr,
              'contacts.theTagExistingAlreadyExistsAnd',
              { existing: existing.name },
              { span: (c) => <span className={`chip tag-${existing.color}`}>{c}</span> },
            )}
          </p>
        ) : (
          <ColorSelect name="color" defaultValue="gray" />
        )}
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

function JoinDialog({
  pair,
  onClose,
  onStale,
  onDone,
}: {
  pair: TagPair;
  onClose: () => void;
  onStale: () => Promise<void>;
  onDone: (text: string) => void;
}) {
  const tr = useT();
  const [first, second] = pair.tags;
  const [keepId, setKeepId] = useState(first.id);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [keep, other] = keepId === first.id ? [first, second] : [second, first];
  const gained = other.contacts - pair.both;
  const uses = pairUseText(tr, other);

  async function join() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ name: string; contacts: number }>(`/tag-merges/${pair.id}/apply`, {
        method: 'POST',
        body: { keepId },
      });
      onDone(tr('contacts.tagsJoinedIntoR', { r: r.name }));
    } catch (err) {
      setError(textOf(tr, err));
      setBusy(false);
      await onStale();
    }
  }

  return (
    <Modal
      label={tr('contacts.joinTags')}
      title={tr('contacts.joinTags')}
      size="wide"
      onClose={onClose}
    >
      <fieldset className="merge-sides" disabled={busy}>
        <legend>{tr('contacts.whichTagStays')}</legend>
        {pair.tags.map((t: PairTag) => (
          <label key={t.id} className="merge-side">
            <input
              type="radio"
              name="tag-keep"
              checked={t.id === keepId}
              onChange={() => setKeepId(t.id)}
            />
            <span>
              <span className={`chip tag-${t.color}`}>{t.name}</span>
              <span className="muted">{contactCount(tr, t.contacts)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="merge-result">
        <p>
          {gained > 0
            ? tr('contacts.contactcountGetsTheTagKeep', {
                contactCount: contactCount(tr, gained),
                gained,
                keep: keep.name,
              })
            : tr('contacts.noNewContactGetsTheTag')}

          {tr('contacts.andTheTagOtherNoLonger', { other: other.name })}
        </p>
        {uses.map((u) => (
          <p key={u}>{u}</p>
        ))}
        <p>
          <strong>{tr('contacts.joiningCantBeUndone')}</strong>
        </p>
      </div>
      <ErrorLine error={error} />
      <div className="row-actions">
        <button type="button" className="danger" disabled={busy} onClick={() => void join()}>
          {busy ? tr('contacts.joining') : tr('contacts.joinTags')}
        </button>
        <button type="button" disabled={busy} onClick={onClose}>
          {tr('common.cancel')}
        </button>
      </div>
    </Modal>
  );
}

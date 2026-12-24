'use client';

import { useToast } from '@superbaileys/ui';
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
import { useRealtime } from '../chrome';
import { rich, useT } from '../i18n';
import { EmptyState, ErrorLine, Modal, MoreMenu } from '../ui';
import { ColorSelect, useTags } from './tags';

const textOf = (tr: Translate, err: unknown) =>
  err instanceof ApiError
    ? suggestionErrorText(tr, err.code, err.body)
    : suggestionErrorText(tr, undefined);

/** What waits for a decision in one workspace (64-tag-suggestions criterion 8), kept fresh. */
export function useTagSuggestions(workspaceId: string) {
  const tr = useT();
  const [read, setRead] = useState<{
    of: string;
    data: TagSuggestions | null;
    error: string | null;
  } | null>(null);
  // a slower answer, or one of the workspace shown before, never replaces a newer one
  const asked = useRef(0);
  const load = useCallback(async () => {
    if (!workspaceId) return;
    asked.current += 1;
    const mine = asked.current;
    try {
      const data = await api<TagSuggestions>(
        `/tag-suggestions?workspaceId=${encodeURIComponent(workspaceId)}`,
      );
      if (mine === asked.current) setRead({ of: workspaceId, data, error: null });
    } catch {
      if (mine !== asked.current) return;
      const error = tr('contacts.couldntLoadTheSuggestions');
      // a refresh that failed keeps what is on screen
      setRead((r) =>
        r?.of === workspaceId && r.data ? r : { of: workspaceId, data: null, error },
      );
    }
  }, [workspaceId, tr]);
  useEffect(() => {
    void load();
  }, [load]);
  useRealtime(
    (e) => {
      if (e.kind === 'contact') void load();
    },
    () => void load(),
  );
  const mine = read?.of === workspaceId ? read : null;
  return { data: mine?.data ?? null, error: mine?.error ?? null, reload: load };
}

/** Suggested names and similar tags, to decide one by one (64-tag-suggestions criteria 8-13). */
export function ReviewTags({
  workspaceId,
  data,
  reload,
  onTagsChanged,
  onShowContacts,
  onClose,
}: {
  workspaceId: string;
  data: TagSuggestions;
  reload: () => Promise<void>;
  onTagsChanged: () => Promise<void>;
  onShowContacts: (filter: SuggestionFilter) => void;
  onClose: () => void;
}) {
  const tr = useT();
  const say = useToast('success');
  const refuse = useToast('error');
  const [applying, setApplying] = useState<SuggestedTag | null>(null);
  const [joining, setJoining] = useState<TagPair | null>(null);
  const [busy, setBusy] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLButtonElement>(null);

  // the row decided leaves with the focus: it goes on to the row that took its place
  const decided = useRef<number | null>(null);
  const goOn = (id: string) => {
    decided.current = [...data.names, ...data.pairs].findIndex((x) => x.id === id);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: `data` is when a row may have left
  useEffect(() => {
    const at = decided.current;
    decided.current = null;
    if (at === null || document.activeElement !== document.body) return;
    const rows = body.current?.querySelectorAll('.suggestion-list > li') ?? [];
    const next = rows[Math.min(at, rows.length - 1)]?.querySelector('button');
    (next ?? foot.current)?.focus();
  }, [data]);

  /** An agent uses a tag only when it is on in the agent: the way there comes with the answer. */
  function done(text: string) {
    say(tr('contacts.doneForAiAgentsToUse', { done: text }), {
      label: tr('common.aiAgents'),
      href: '/bots/ai',
    });
    void reload();
    void onTagsChanged();
  }

  async function dismiss(id: string, path: string) {
    if (busy) return;
    setBusy(true);
    refuse(null);
    let failed: string | null = null;
    try {
      await api(path, { method: 'POST' });
      goOn(id);
    } catch (err) {
      failed = textOf(tr, err);
    }
    await reload();
    if (failed) refuse(failed);
    setBusy(false);
  }

  return (
    <Modal
      label={tr('contacts.reviewTags')}
      title={tr('contacts.reviewTags')}
      size="wide"
      onClose={onClose}
      footer={
        <button type="button" ref={foot} onClick={onClose}>
          {tr('common.close')}
        </button>
      }
    >
      <div className="suggested-tags" ref={body}>
        {data.names.length === 0 && data.pairs.length === 0 && (
          <EmptyState icon="tag" title={tr('contacts.nothingToReview')} />
        )}
        {data.names.length > 0 && (
          <section aria-label={tr('contacts.newTags')}>
            <h3>{tr('contacts.newTags')}</h3>
            <p className="muted">{tr('contacts.namesThatAiAgentsSuggestedDuring')}</p>
            {data.full && <p className="notice">{tr('contacts.thereAreTooManyOpenSuggestions')}</p>}
            <ul className="suggestion-list">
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
                      onClick={() => onShowContacts({ id: s.id, name: s.name, workspaceId })}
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
                          onSelect: () => dismiss(s.id, `/tag-suggestions/${s.id}/dismiss`),
                        },
                      ]}
                    />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
        {data.pairs.length > 0 && (
          <section aria-label={tr('contacts.similarTags')}>
            <h3>{tr('contacts.similarTags')}</h3>
            <p className="muted">{tr('contacts.tagsThatMayMeanTheSame')}</p>
            <ul className="suggestion-list">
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
                      // not `disabled`: that would drop the focus
                      aria-disabled={busy}
                      onClick={() => void dismiss(p.id, `/tag-merges/${p.id}/dismiss`)}
                    >
                      {tr('contacts.keepSeparate')}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      {/* inside this dialog, so what they say and where they close to is over it */}
      {applying && (
        <ApplyDialog
          suggestion={applying}
          workspaceId={workspaceId}
          onClose={() => setApplying(null)}
          onStale={reload}
          onDone={(text) => {
            goOn(applying.id);
            setApplying(null);
            done(text);
          }}
        />
      )}
      {joining && (
        <JoinDialog
          pair={joining}
          onClose={() => setJoining(null)}
          onStale={reload}
          onDone={(text) => {
            goOn(joining.id);
            setJoining(null);
            done(text);
          }}
        />
      )}
    </Modal>
  );
}

function ApplyDialog({
  suggestion,
  workspaceId,
  onClose,
  onStale,
  onDone,
}: {
  suggestion: SuggestedTag;
  workspaceId: string;
  onClose: () => void;
  onStale: () => Promise<void>;
  onDone: (text: string) => void;
}) {
  const tr = useT();
  const { tags } = useTags(workspaceId);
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

'use client';

import { Bone, Bones, boneWidth, Skeleton } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import {
  type ContactItem,
  type ContactPage,
  contactName,
  type DuplicatePair,
  duplicateReason,
  joinedText,
  lostText,
  type MergePreview,
  type MergeSide,
  mergeSideText,
  phoneLabel,
} from '../../lib/crm';
import type { Me } from '../../lib/types';
import { useRealtime } from '../chrome';
import { useCompanyChoice } from '../company-choice';
import { rich, useT } from '../i18n';
import { PairsSkeleton } from '../skeletons';
import { EmptyState, ErrorLine, Modal } from '../ui';
import { errorOf } from './tags';

/**
 * Joining two contacts of one person (60-contact-merge criteria 1, 4, 24): pick the other one,
 * compare them, choose which stays and confirm.
 */
export function MergeDialog({
  contactId,
  companyId,
  otherId: given,
  onClose,
  onMerged,
}: {
  contactId: string;
  companyId: string;
  otherId?: string;
  onClose: () => void;
  onMerged: (keptId: string) => void;
}) {
  const tr = useT();
  const [pair, setPair] = useState<{ keep: string; other: string } | null>(
    given ? { keep: contactId, other: given } : null,
  );
  return (
    <Modal
      label={tr('contacts.mergeContacts')}
      title={tr('contacts.mergeContacts')}
      size="wide"
      onClose={onClose}
    >
      {pair ? (
        <Compare
          pair={pair}
          onSwap={() => setPair({ keep: pair.other, other: pair.keep })}
          onBack={given ? undefined : () => setPair(null)}
          onMerged={onMerged}
        />
      ) : (
        <PickContact
          companyId={companyId}
          except={contactId}
          onPick={(other) => setPair({ keep: contactId, other })}
        />
      )}
    </Modal>
  );
}

function PickContact({
  companyId,
  except,
  onPick,
}: {
  companyId: string;
  except: string;
  onPick: (id: string) => void;
}) {
  const tr = useT();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<ContactItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      try {
        const p = new URLSearchParams({ companyId });
        if (q.trim()) p.set('q', q.trim());
        const page = await api<ContactPage>(`/contacts?${p}`);
        if (!live) return;
        setFound(page.items.filter((c) => c.id !== except).slice(0, 8));
        setError(null);
      } catch (err) {
        if (live) setError(errorOf(tr, err));
      }
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, companyId, except, tr]);
  return (
    <div className="merge-pick">
      <input
        type="search"
        aria-label={tr('contacts.findTheOtherContact')}
        placeholder={tr('contacts.searchByNameOrPhone')}
        value={q}
        maxLength={100}
        onChange={(e) => setQ(e.target.value)}
      />
      <ErrorLine error={error} />
      {found === null && !error && <PairsSkeleton list="merge-list" row="" n={6} />}
      {found?.length === 0 && <p className="empty">{tr('contacts.noContactsFound')}</p>}
      {found && found.length > 0 && (
        <ul className="merge-list">
          {found.map((c) => (
            <li key={c.id}>
              <button type="button" onClick={() => onPick(c.id)}>
                <strong>{contactName(tr, c.name)}</strong>
                <span className="muted">{phoneLabel(tr, c.phone)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Compare({
  pair,
  onSwap,
  onBack,
  onMerged,
}: {
  pair: { keep: string; other: string };
  onSwap: () => void;
  onBack: (() => void) | undefined;
  onMerged: (keptId: string) => void;
}) {
  const tr = useT();
  const { keep, other } = pair;
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setPreview(await api<MergePreview>(`/contacts/${keep}/merge/${other}`));
      return true;
    } catch (err) {
      setError(errorOf(tr, err));
      return false;
    }
  }, [keep, other, tr]);
  useEffect(() => {
    setError(null);
    void load();
  }, [load]);

  // while the swapped comparison loads, the shown one is of the other direction
  const current = preview?.keep.id === keep && preview.other.id === other ? preview : null;

  async function merge() {
    if (!current || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/contacts/${keep}/merge`, {
        method: 'POST',
        body: { otherId: other, version: current.version },
      });
      onMerged(keep);
    } catch (err) {
      // the dialog shows what is true now, and asks again (criterion 24)
      if (err instanceof ApiError && err.code === 'contact_changed') await load();
      setError(errorOf(tr, err));
      setBusy(false);
    }
  }

  if (!preview) {
    return error ? (
      <ErrorLine error={error} />
    ) : (
      <Skeleton label={tr('contacts.comparing')}>
        <div className="merge-sides">
          <Bone kind="block" w="100%" h={110} />
          <Bone kind="block" w="100%" h={110} />
        </div>
        <Bone w="70%" />
      </Skeleton>
    );
  }
  // the two stay in place when the choice changes
  const sides = [preview.keep, preview.other].sort((a, b) => (a.id < b.id ? -1 : 1));
  return (
    <>
      <fieldset className="merge-sides" disabled={busy}>
        <legend>{tr('contacts.whichContactStays')}</legend>
        {sides.map((s) => (
          <Side key={s.id} side={s} chosen={s.id === keep} onChoose={onSwap} />
        ))}
      </fieldset>
      {current?.refusal ? (
        <p className="error" role="alert">
          {tr('contacts.theseContactsUseDifferentWhatsappAccounts')}
        </p>
      ) : (
        <div className="merge-result" aria-busy={!current}>
          <p>
            {rich(
              tr,
              'contacts.staysContactname',
              { contactName: contactName(tr, preview.result.name) },
              { b: (c) => <strong>{c}</strong> },
            )}{' '}
            {phoneLabel(tr, preview.result.phone)}
            {preview.result.tags.length > 0 &&
              tr('contacts.tagsTags', { tags: preview.result.tags.join(', ') })}
          </p>
          {preview.lost.length > 0 && (
            <>
              <p>{tr('contacts.wontStayInTheContact')}</p>
              <ul>
                {preview.lost.map((l, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: one field may lose two values
                  <li key={i}>{lostText(tr, l)}</li>
                ))}
              </ul>
            </>
          )}
          {preview.joined.map((j) => (
            <p key={j.number}>{joinedText(tr, j)}</p>
          ))}
          <p>
            <strong>{tr('contacts.mergingCantBeUndone')}</strong>
          </p>
        </div>
      )}
      <ErrorLine error={error} />
      <div className="row-actions">
        {!preview.refusal && (
          <button
            type="button"
            className="danger"
            disabled={busy || !current}
            onClick={() => void merge()}
          >
            {busy ? tr('contacts.merging') : tr('contacts.mergeContacts')}
          </button>
        )}
        {onBack && (
          <button type="button" disabled={busy} onClick={onBack}>
            {tr('contacts.chooseAnother')}
          </button>
        )}
      </div>
    </>
  );
}

function Side({
  side,
  chosen,
  onChoose,
}: {
  side: MergeSide;
  chosen: boolean;
  onChoose: () => void;
}) {
  const tr = useT();
  return (
    <label className="merge-side">
      <input type="radio" name="merge-keep" checked={chosen} onChange={onChoose} />
      <span>
        <strong>{contactName(tr, side.name)}</strong>
        <span>{phoneLabel(tr, side.phone)}</span>
        <span className="muted">{mergeSideText(tr, side)}</span>
        {side.tags.length > 0 && <span className="muted">{side.tags.join(', ')}</span>}
      </span>
    </label>
  );
}

/** "Merge with another contact" on the contact's page (criterion 1). */
export function MergeButton({ contactId, companyId }: { contactId: string; companyId: string }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        {tr('contacts.mergeWithAnotherContact')}
      </button>
      {open && (
        <MergeDialog
          contactId={contactId}
          companyId={companyId}
          onClose={() => setOpen(false)}
          onMerged={(kept) => {
            window.location.href = `/contacts/${kept}`;
          }}
        />
      )}
    </>
  );
}

/** The "Duplicates" tab (criteria 14-16): company admins and masters only. */
export function Duplicates({ companies, userId }: { companies: Me['companies']; userId: string }) {
  const tr = useT();
  const [companyId, setCompanyId] = useCompanyChoice(userId, companies);
  const [data, setData] = useState<{ items: DuplicatePair[]; more: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [comparing, setComparing] = useState<DuplicatePair | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!companyId) return;
    try {
      setData(await api(`/contacts/duplicates?companyId=${encodeURIComponent(companyId)}`));
      setError(null);
    } catch (err) {
      setError(errorOf(tr, err));
    }
  }, [companyId, tr]);
  useEffect(() => {
    setData(null);
    void load();
  }, [load]);
  useRealtime(
    (e) => {
      if (e.kind === 'contact') void load();
    },
    () => void load(),
  );

  async function dismiss(p: DuplicatePair) {
    setBusy(true);
    try {
      await api('/contacts/duplicates/dismiss', {
        method: 'POST',
        body: { a: p.a.id, b: p.b.id },
      });
      await load();
    } catch (err) {
      setError(errorOf(tr, err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={tr('contacts.duplicateContacts')}>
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
        <Skeleton label={tr('contacts.lookingForDuplicates')}>
          <ul className="history-list duplicates">
            <Bones n={4}>
              {(i) => (
                <li>
                  <div className="duplicate-pair">
                    <Bones n={2}>
                      {(side) => (
                        <div>
                          <Bone w={boneWidth(i + side)} />
                          <br />
                          <Bone w="50%" />
                        </div>
                      )}
                    </Bones>
                  </div>
                  <div className="row-actions">
                    <Bone kind="button" w={98} />
                    <Bone kind="button" w={150} />
                  </div>
                </li>
              )}
            </Bones>
          </ul>
        </Skeleton>
      )}
      {data?.items.length === 0 && (
        <EmptyState icon="tick" title={tr('contacts.noDuplicateContacts')} />
      )}
      {data && data.items.length > 0 && (
        <ul className="history-list duplicates">
          {data.items.map((p) => (
            <li key={`${p.a.id}${p.b.id}`}>
              <div className="duplicate-pair">
                {[p.a, p.b].map((c) => (
                  <a key={c.id} href={`/contacts/${c.id}`}>
                    <strong>{contactName(tr, c.name)}</strong>
                    <span className="muted">{phoneLabel(tr, c.phone)}</span>
                  </a>
                ))}
              </div>
              <span className="chip">{duplicateReason(tr, p.reason)}</span>
              <div className="row-actions">
                <button type="button" className="primary" onClick={() => setComparing(p)}>
                  {tr('contacts.compare')}
                </button>
                <button type="button" disabled={busy} onClick={() => void dismiss(p)}>
                  {tr('contacts.theyArentTheSamePerson')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {data?.more && <p className="muted">{tr('contacts.thereAreMoreDuplicatesTheyShow')}</p>}
      {comparing && (
        <MergeDialog
          contactId={comparing.a.id}
          otherId={comparing.b.id}
          companyId={companyId}
          onClose={() => setComparing(null)}
          onMerged={() => {
            setComparing(null);
            void load();
          }}
        />
      )}
    </section>
  );
}

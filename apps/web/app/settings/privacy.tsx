'use client';

import { useToast } from '@superbaileys/ui';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiError, api, saveText } from '../../lib/client';
import { personLabel } from '../../lib/crm';
import type { Translate } from '../../lib/i18n';
import type { PickedContact } from '../../lib/new-deal';
import {
  BASES,
  BASIS_KEYS,
  KIND_KEYS,
  KINDS,
  keepsLess,
  keptText,
  LAW_KEYS,
  LAWS,
  MONTHS,
  OUTCOME_KEYS,
  OUTCOMES,
  type PrivacyDetails,
  type PrivacyRequest,
  privacyErrorText,
  processingRecord,
  type RequestPage,
  type Retention,
  type RetentionPreview,
  recipientText,
  requestState,
  retentionLines,
  retentionText,
  type WorkspacePrivacy,
} from '../../lib/privacy';
import { useT } from '../i18n';
import { ContactPicker } from '../sales/contact-picker';
import { PairsSkeleton } from '../skeletons';
import { EmptyState, ErrorLine, Modal } from '../ui';
import { AddButton, Rows } from './parts';

const errorOf = (tr: Translate, err: unknown) =>
  privacyErrorText(tr, err instanceof ApiError ? err.code : undefined);

type Item = 'requests' | 'retention' | 'recipients' | 'details';

/** Settings › Privacy (93-privacy criterion 17): one list, and each item opens what it has. */
export function PrivacyAdmin({ workspaceId }: { workspaceId: string }) {
  const tr = useT();
  const [data, setData] = useState<WorkspacePrivacy | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<Item | null>(null);
  const say = useToast('success');

  const load = useCallback(async () => {
    try {
      setData(await api<WorkspacePrivacy>(`/workspaces/${workspaceId}/privacy`));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [workspaceId]);
  useEffect(() => {
    void load();
  }, [load]);

  const row = (id: Item, name: string, sub: string, state: string) => ({
    id,
    name,
    sub,
    state,
    open: { label: tr('privacy.openItem', { name }), onOpen: () => setOpen(id) },
  });
  const close = () => setOpen(null);
  return (
    <>
      {data && (
        <AddButton
          label={tr('privacy.downloadRecord')}
          onClick={() => saveText(processingRecord(tr, data), `${tr('privacy.recordTitle')}.md`)}
        />
      )}
      <Rows
        label={tr('privacy.privacy')}
        head={[tr('privacy.item'), '']}
        empty=""
        failed={failed && tr('privacy.couldntLoad')}
        onRetry={() => void load()}
        items={
          data && [
            row(
              'requests',
              tr('privacy.requests'),
              tr('privacy.requestsAbout'),
              data.open ? tr('privacy.nOpen', { n: data.open }) : tr('privacy.noneOpen'),
            ),
            row(
              'retention',
              tr('privacy.keepFor'),
              tr('privacy.keepForAbout'),
              retentionText(tr, data.retention),
            ),
            row(
              'recipients',
              tr('privacy.whoReceives'),
              tr('privacy.whoReceivesAbout'),
              data.recipients.length
                ? tr('privacy.nSystems', { n: data.recipients.length })
                : tr('privacy.noSystems'),
            ),
            row(
              'details',
              tr('privacy.workspaceDetails'),
              tr('privacy.workspaceDetailsAbout'),
              data.details.law.toUpperCase(),
            ),
          ]
        }
      />
      {open === 'requests' && (
        <Requests workspaceId={workspaceId} onClose={close} onChanged={() => void load()} />
      )}
      {data && open === 'retention' && (
        <RetentionDialog
          workspaceId={workspaceId}
          now={data.retention}
          onClose={close}
          onSaved={() => {
            close();
            say(tr('privacy.detailsSaved'));
            void load();
          }}
        />
      )}
      {data && open === 'recipients' && <Recipients list={data.recipients} onClose={close} />}
      {data && open === 'details' && (
        <DetailsDialog
          workspaceId={workspaceId}
          details={data.details}
          onClose={close}
          onSaved={() => {
            close();
            say(tr('privacy.detailsSaved'));
            void load();
          }}
        />
      )}
    </>
  );
}

function Recipients({
  list,
  onClose,
}: {
  list: WorkspacePrivacy['recipients'];
  onClose: () => void;
}) {
  const tr = useT();
  const title = tr('privacy.whoReceives');
  return (
    <Modal label={title} title={title} onClose={onClose}>
      <ul className="privacy-list">
        <li>
          <strong>{tr('privacy.whatsapp')}</strong>
          <span className="muted">{tr('privacy.receivesWhatsapp')}</span>
        </li>
        {list.map((r) => {
          const { name, about } = recipientText(tr, r);
          return (
            <li key={`${r.kind} ${r.name} ${r.host}`}>
              <strong>{name}</strong>
              <span className="muted">{about}</span>
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}

const whose = (tr: Translate, r: PrivacyRequest) =>
  r.contact ? personLabel(tr, r.contact) : tr('privacy.erasedContact');

/** The requests, a new one, or the answer to one, in the same dialog. */
function Requests({
  workspaceId,
  onClose,
  onChanged,
}: {
  workspaceId: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const tr = useT();
  const [list, setList] = useState<RequestPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<'list' | 'new' | PrivacyRequest>('list');
  const load = useCallback(
    async (page = 1) => {
      setBusy(true);
      setError(null);
      try {
        const next = await api<RequestPage>(
          `/workspaces/${workspaceId}/privacy/requests?page=${page}`,
        );
        setList((was) =>
          page > 1 && was ? { ...next, items: [...was.items, ...next.items] } : next,
        );
      } catch (err) {
        setError(errorOf(tr, err));
      } finally {
        setBusy(false);
      }
    },
    [workspaceId, tr],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const saved = () => {
    setView('list');
    void load();
    onChanged();
  };
  if (view === 'new')
    return (
      <NewRequest
        workspaceId={workspaceId}
        onClose={onClose}
        onBack={() => setView('list')}
        onSaved={saved}
      />
    );
  if (view !== 'list')
    return (
      <Answer request={view} onClose={onClose} onBack={() => setView('list')} onSaved={saved} />
    );
  const title = tr('privacy.requests');
  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      footer={
        <button type="button" className="primary" onClick={() => setView('new')}>
          {tr('privacy.registerRequest')}
        </button>
      }
    >
      <ErrorLine error={error} />
      {!list && error && (
        <button type="button" onClick={() => void load()}>
          {tr('common.tryAgain')}
        </button>
      )}
      {!list && !error && <PairsSkeleton list="privacy-list" n={3} />}
      {list?.items.length === 0 && <EmptyState icon="lock" title={tr('privacy.noRequests')} />}
      {list && list.items.length > 0 && (
        <ul className="privacy-list">
          {list.items.map((r) => (
            <li key={r.id}>
              <span>
                <strong>{tr(KIND_KEYS[r.kind])}</strong>
                {' · '}
                {r.contact ? (
                  <a href={`/contacts/${r.contact.id}`}>{whose(tr, r)}</a>
                ) : (
                  whose(tr, r)
                )}
              </span>
              <span className={r.late ? 'error' : 'muted'}>{requestState(tr, r)}</span>
              {!r.outcome && (
                <button
                  type="button"
                  aria-label={tr('privacy.answerTo', { name: whose(tr, r) })}
                  onClick={() => setView(r)}
                >
                  {tr('privacy.answer')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {list && list.items.length < list.total && (
        <button type="button" disabled={busy} onClick={() => void load(list.page + 1)}>
          {tr('privacy.moreRequests')}
        </button>
      )}
    </Modal>
  );
}

/** A form of the dialog that saves and goes back to the list. */
function useSave(run: (f: FormData) => Promise<unknown>, onSaved: () => void) {
  const tr = useT();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await run(f);
    } catch (err) {
      setError(errorOf(tr, err));
      setBusy(false);
      return;
    }
    onSaved();
  };
  return { save, busy, error };
}

const today = () => {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

function NewRequest({
  workspaceId,
  onClose,
  onBack,
  onSaved,
}: {
  workspaceId: string;
  onClose: () => void;
  onBack: () => void;
  onSaved: () => void;
}) {
  const tr = useT();
  const [picked, setPicked] = useState<PickedContact | null>(null);
  const { save, busy, error } = useSave(
    (f) =>
      api(`/workspaces/${workspaceId}/privacy/requests`, {
        method: 'POST',
        body: { contactId: picked?.id, kind: f.get('kind'), receivedOn: f.get('receivedOn') },
      }),
    onSaved,
  );
  const title = tr('privacy.registerRequest');
  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="primary" type="submit" form="new-request" disabled={busy || !picked}>
            {tr('common.save')}
          </button>
          <button type="button" onClick={onBack}>
            {tr('privacy.back')}
          </button>
        </>
      }
    >
      <form id="new-request" className="stack" onSubmit={save} aria-label={title}>
        <ContactPicker workspaceId={workspaceId} picked={picked} onPick={setPicked} />
        <label>
          {tr('privacy.whatWasAsked')}
          <select name="kind" defaultValue="access">
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {tr(KIND_KEYS[k])}
              </option>
            ))}
          </select>
        </label>
        <label>
          {tr('privacy.receivedOn')}
          <input name="receivedOn" type="date" required defaultValue={today()} />
        </label>
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

function Answer({
  request,
  onClose,
  onBack,
  onSaved,
}: {
  request: PrivacyRequest;
  onClose: () => void;
  onBack: () => void;
  onSaved: () => void;
}) {
  const tr = useT();
  const { save, busy, error } = useSave(
    (f) =>
      api(`/privacy-requests/${request.id}/close`, {
        method: 'POST',
        body: { outcome: f.get('outcome') },
      }),
    onSaved,
  );
  const title = tr('privacy.answerTo', { name: whose(tr, request) });
  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="primary" type="submit" form="answer-request" disabled={busy}>
            {tr('common.save')}
          </button>
          <button type="button" onClick={onBack}>
            {tr('privacy.back')}
          </button>
        </>
      }
    >
      <form id="answer-request" className="stack" onSubmit={save} aria-label={title}>
        <p>{tr(KIND_KEYS[request.kind])}</p>
        <label>
          {tr('privacy.outcome')}
          <select name="outcome" defaultValue="done">
            {OUTCOMES.map((o) => (
              <option key={o} value={o}>
                {tr(OUTCOME_KEYS[o])}
              </option>
            ))}
          </select>
        </label>
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

function DetailsDialog({
  workspaceId,
  details,
  onClose,
  onSaved,
}: {
  workspaceId: string;
  details: PrivacyDetails;
  onClose: () => void;
  onSaved: () => void;
}) {
  const tr = useT();
  const { save, busy, error } = useSave(
    (f) =>
      api(`/workspaces/${workspaceId}/privacy`, {
        method: 'PUT',
        body: {
          law: f.get('law'),
          controller: f.get('controller'),
          contactEmail: f.get('contactEmail'),
          basis: f.get('basis') || null,
        },
      }),
    onSaved,
  );
  const title = tr('privacy.workspaceDetails');
  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="primary" type="submit" form="privacy-details" disabled={busy}>
            {tr('common.save')}
          </button>
          <button type="button" onClick={onClose}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      <form id="privacy-details" className="stack" onSubmit={save} aria-label={title}>
        <label>
          {tr('privacy.law')}
          <select name="law" defaultValue={details.law}>
            {LAWS.map((l) => (
              <option key={l} value={l}>
                {tr(LAW_KEYS[l])}
              </option>
            ))}
          </select>
        </label>
        <label>
          {tr('privacy.controller')}
          <input name="controller" maxLength={200} defaultValue={details.controller} />
        </label>
        <label>
          {tr('privacy.contactEmail')}
          <input
            name="contactEmail"
            type="email"
            maxLength={200}
            defaultValue={details.contactEmail}
          />
        </label>
        <label>
          {tr('privacy.basis')}
          <select name="basis" defaultValue={details.basis ?? ''}>
            <option value="">{tr('privacy.notChosen')}</option>
            {BASES.map((b) => (
              <option key={b} value={b}>
                {tr(BASIS_KEYS[b])}
              </option>
            ))}
          </select>
        </label>
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

/** How long to keep (criteria 23, 24): a shorter time shows what it deletes before it is saved. */
function RetentionDialog({
  workspaceId,
  now,
  onClose,
  onSaved,
}: {
  workspaceId: string;
  now: Retention;
  onClose: () => void;
  onSaved: () => void;
}) {
  const tr = useT();
  const [months, setMonths] = useState(now.months);
  const [preview, setPreview] = useState<RetentionPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asks = keepsLess(now.months, months);

  async function go(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (months === now.months) return onClose();
    setBusy(true);
    setError(null);
    try {
      if (asks && !preview) {
        setPreview(
          await api<RetentionPreview>(
            `/workspaces/${workspaceId}/retention/preview?months=${months}`,
          ),
        );
      } else {
        await api(`/workspaces/${workspaceId}/retention`, { method: 'PUT', body: { months } });
        return onSaved();
      }
    } catch (err) {
      setError(errorOf(tr, err));
    } finally {
      setBusy(false);
    }
  }

  const title = preview ? tr('privacy.retentionTitle') : tr('privacy.keepFor');
  const lines = preview && retentionLines(tr, preview);
  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button
            className={preview ? 'danger' : 'primary'}
            type="submit"
            form="retention"
            disabled={busy}
          >
            {preview
              ? tr('privacy.retentionConfirm', { time: keptText(tr, months) })
              : asks
                ? tr('privacy.retentionContinue')
                : tr('common.save')}
          </button>
          <button type="button" onClick={preview ? () => setPreview(null) : onClose}>
            {preview ? tr('privacy.back') : tr('common.cancel')}
          </button>
        </>
      }
    >
      <form id="retention" className="stack" onSubmit={(e) => void go(e)} aria-label={title}>
        {lines ? (
          <>
            {lines.length ? (
              <ul>
                {lines.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            ) : (
              <p>{tr('privacy.retentionNothing')}</p>
            )}
            <p>{tr('privacy.retentionEachDay')}</p>
          </>
        ) : (
          <label>
            {tr('privacy.keepForAbout')}
            <select
              value={months ?? ''}
              onChange={(e) => setMonths(MONTHS.find((m) => String(m) === e.target.value) ?? null)}
            >
              <option value="">{tr('privacy.forever')}</option>
              {MONTHS.map((m) => (
                <option key={m} value={m}>
                  {keptText(tr, m)}
                </option>
              ))}
            </select>
          </label>
        )}
        {busy && asks && !preview && <p className="muted">{tr('privacy.retentionCounting')}</p>}
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

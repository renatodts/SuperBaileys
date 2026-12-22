'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import { personLabel } from '../../lib/crm';
import {
  anyPicked,
  type DealForm,
  discountOf,
  firstTitle,
  isPlaceError,
  NO_TYPED_TERMS,
  newFields,
  type PickedContact,
  pickedRows,
  picksWait,
  placeLine,
  readSold,
} from '../../lib/new-deal';
import { saleErrorText } from '../../lib/sale';
import {
  type DealDetail,
  type DealStatus,
  dayLabel,
  dealStatusLabels,
  keepPlace,
  moneyLabel,
  salesErrorText,
} from '../../lib/sales';
import {
  itemsTotal,
  pickRows,
  productLabel,
  type StoreCatalog,
  storeErrorText,
} from '../../lib/store';
import { randomId } from '../chat-presence';
import { useRealtime } from '../chrome';
import { FieldInput } from '../contacts/field-input';
import { rich, useT } from '../i18n';
import { ErrorLine, Hint, Modal } from '../ui';
import { SaleSection, useSale } from './[id]/sale';
import { ContactPicker } from './contact-picker';
import { useFunnels } from './funnels';
import { PickList } from './pick-list';
import { TermsFields } from './terms-fields';

/** A refusal that says the store, its products or the company's fields are not those on screen. */
const isStale = (err: ApiError) =>
  /^(store_|invalid_items|invalid_terms|invalid_field|received_locked)/.test(err.code ?? '');

/** The form's data and the store's products; the store is only read when there is one (criterion 8). */
function useDealForm(companyId: string) {
  const tr = useT();
  const [form, setForm] = useState<DealForm | null>(null);
  const [catalog, setCatalog] = useState<StoreCatalog | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [reading, setReading] = useState(true);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const ticket = ++latest.current;
    const current = () => ticket === latest.current;
    setReading(true);
    try {
      const f = await api<DealForm>(`/companies/${companyId}/deal-form`);
      if (!current()) return;
      setForm(f);
      setFailed(false);
      let read: StoreCatalog | null = null;
      let reason: string | null = null;
      if (f.store) {
        try {
          const got = await api<StoreCatalog & Partial<Pick<DealForm, 'can'>>>(
            `/companies/${companyId}/store-products`,
          );
          read = got;
          // the limits as this read left them
          if (got.can && current()) setForm({ ...f, can: got.can });
        } catch (err) {
          reason = storeErrorText(
            tr,
            err instanceof ApiError ? err.code : undefined,
            err instanceof ApiError ? err.body : {},
          );
        }
      }
      if (!current()) return;
      setCatalog(read);
      setUnread(reason);
    } catch {
      if (current()) setFailed(true);
    }
    if (current()) setReading(false);
  }, [companyId, tr]);
  useEffect(() => {
    void load();
  }, [load]);
  return { form, catalog, unread, failed, reading, load };
}

/**
 * "New deal" (84-new-deal-form): one form on the board, in the chat and on a contact, saved in the
 * funnel or closed as a sale. `onCreated` comes once, when the deal exists; the form may stay open
 * after it with the purchase link, until `onClose`.
 */
export function NewDealDialog({
  companyId,
  userId,
  contact,
  conversationId,
  pipelineId: onScreen,
  onClose,
  onCreated,
}: {
  companyId: string;
  userId: string;
  contact?: PickedContact;
  conversationId?: string;
  /** The funnel on screen, where the form starts (63-sales-pipelines criterion 8). */
  pipelineId?: string | undefined;
  onClose: () => void;
  onCreated: (pipelineId: string, status: DealStatus) => void;
}) {
  const tr = useT();
  const { form, catalog, unread, failed, reading, load } = useDealForm(companyId);
  const [person, setPerson] = useState<PickedContact | null>(contact ?? null);
  const [picked, setPicked] = useState<Record<string, number>>({});
  const [termsOpen, setTermsOpen] = useState(false);
  const [terms, setTerms] = useState(NO_TYPED_TERMS);
  const [valueOpen, setValueOpen] = useState(false);
  const [value, setValue] = useState('');
  const [draft, setDraft] = useState<Record<string, string>>({});
  // null: the contact's, until the person types one (criterion 13)
  const [typedTitle, setTitle] = useState<string | null>(null);
  const title = typedTitle ?? firstTitle(tr, person);
  // reading the funnels creates the first one (63-sales-pipelines criterion 26)
  const { funnels, reload: reloadFunnels } = useFunnels(companyId);
  const [want, setWant] = useState<{ pipelineId?: string | undefined; stageId?: string }>({
    pipelineId: onScreen,
  });
  const place = keepPlace(funnels ?? [], want);
  const stages = funnels?.find((p) => p.id === place.pipelineId)?.stages ?? [];
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [ownerId, setOwnerId] = useState(userId);
  const [closeOn, setCloseOn] = useState('');
  const [placeOpen, setPlaceOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'open' | 'won' | null>(null);
  const saving = useRef(false);
  const [asking, setAsking] = useState(false);
  const [made, setMade] = useState<{ id: string; existed: boolean; won: boolean } | null>(null);
  // one for each form: a second press after a lost answer finds the deal it made (criterion 12)
  const requestId = useRef('');
  requestId.current ||= randomId();

  useEffect(() => {
    void api<{ id: string; name: string }[]>(`/companies/${companyId}/assignees`)
      .then(setPeople)
      .catch(() => setPeople([]));
  }, [companyId]);

  const rows = useMemo(() => pickRows([], catalog), [catalog]);
  const chosen = pickedRows(rows, picked);
  const sum = itemsTotal(chosen);
  const sold = readSold(tr, rows, { picked, terms, value });
  const discount = form && discountOf(form.can, catalog, sum);
  const unsaved = anyPicked(picked) && !catalog && !reading;
  const held = picksWait(picked, catalog, reading);
  const showValue =
    !sold.products && !(reading && !catalog) && (!catalog || valueOpen || value.trim() !== '');
  const withLink = sold.products && form?.sending === true;
  const dirty =
    person?.id !== contact?.id ||
    anyPicked(picked) ||
    Object.values(draft).some((v) => v !== '') ||
    [value, closeOn, terms.discount, terms.shipping].some((v) => v.trim() !== '') ||
    terms.received !== null ||
    typedTitle !== null ||
    want.stageId !== undefined ||
    want.pipelineId !== onScreen ||
    ownerId !== userId;

  function leave() {
    if (saving.current) return;
    if (dirty) setAsking(true);
    else onClose();
  }

  const refuse = (text: string, inPlace = false) => {
    if (inPlace) setPlaceOpen(true);
    setError(text);
  };

  async function save(won: boolean) {
    if (saving.current || held || (won && reading)) return;
    setError(null);
    if (!person) return refuse(tr('sales.chooseTheContact'));
    if (!title.trim()) return refuse(tr('sales.giveTheDealATitle'), true);
    if (!sold.ok) {
      if (sold.products) setTermsOpen(true);
      return refuse(sold.error);
    }
    const filled = newFields(tr, form?.fields ?? [], draft);
    if (!filled.ok) return refuse(filled.text);
    saving.current = true;
    setBusy(won ? 'won' : 'open');
    try {
      const { id } = await api<{ id: string }>('/deals', {
        method: 'POST',
        body: {
          requestId: requestId.current,
          contactId: person.id,
          title: title.trim(),
          ...(conversationId ? { conversationId } : {}),
          // without the list of funnels, still the one the form was opened from
          ...(place.stageId ? place : onScreen ? { pipelineId: onScreen } : {}),
          // without the list of people, the api keeps the person as the owner
          ...(people.length > 0 ? { ownerUserId: ownerId || null } : {}),
          expectedCloseOn: closeOn || null,
          ...sold.body,
          ...(Object.keys(filled.fields).length > 0 ? { fields: filled.fields } : {}),
          ...(won ? { won } : {}),
        },
      });
      onCreated(place.pipelineId, won ? 'won' : 'open');
      if (won && withLink) setMade({ id, existed: false, won });
      else onClose();
    } catch (err) {
      const known = err instanceof ApiError ? err : null;
      if (known?.code === 'deal_exists') {
        const id = String(known.body.id);
        setMade({ id, existed: true, won });
        // the deal as it is, not as asked now
        void api<DealDetail>(`/deals/${id}`)
          .then((d) => onCreated(d.pipeline.id, d.status))
          .catch(() => onCreated('', won ? 'won' : 'open'));
      } else {
        if (known && isStale(known)) void load();
        // the stage or funnel may be gone: show the ones there are now, keeping what was typed
        void reloadFunnels();
        refuse(errorText(known), isPlaceError(known?.code));
      }
    } finally {
      saving.current = false;
      setBusy(null);
    }
  }

  const errorText = (err: ApiError | null) =>
    err && /^(store_|invalid_items|invalid_terms|received_locked|no_products)/.test(err.code ?? '')
      ? saleErrorText(tr, err.code, err.body)
      : salesErrorText(tr, err?.code, err?.body);

  if (made) return <CreatedDialog {...made} onClose={onClose} />;

  return (
    <Modal
      label={tr('sales.newDeal')}
      title={tr('sales.newDeal')}
      size="wide"
      onClose={leave}
      footer={
        <div className="new-deal-foot">
          <ErrorLine error={error} />
          <p className="new-deal-total" role="status">
            <span>{tr('store.total')}</span>
            <strong>
              {!sold.ok
                ? tr('newDeal.invalidTerms')
                : sold.cents === null
                  ? tr('newDeal.noValue')
                  : moneyLabel(tr, sold.cents)}
            </strong>
          </p>
          {/* not `disabled`: the one pressed keeps the focus for the next try */}
          <div className="new-deal-buttons">
            <button type="submit" form="new-deal" aria-disabled={busy !== null || held}>
              {busy === 'open' ? tr('common.saving') : tr('newDeal.save')}
            </button>
            <button
              type="button"
              className="primary"
              aria-disabled={busy !== null || reading}
              onClick={() => void save(true)}
            >
              {busy === 'won'
                ? tr('common.saving')
                : withLink
                  ? tr('newDeal.closeWithLink')
                  : tr('newDeal.close')}
            </button>
          </div>
        </div>
      }
    >
      <form
        id="new-deal"
        className="deal-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save(false);
        }}
      >
        {contact ? (
          <p className="muted">
            {rich(
              tr,
              'sales.contactPerson',
              { person: personLabel(tr, contact) },
              { b: (c) => <strong>{c}</strong> },
            )}
          </p>
        ) : (
          <ContactPicker companyId={companyId} picked={person} onPick={setPerson} />
        )}

        {reading && !catalog && (
          <p className="muted" aria-busy="true">
            {form && !form.store ? tr('common.loading') : tr('newDeal.checking')}
          </p>
        )}
        {!reading && (unread || failed) && (
          <p className="product-mark" role="status">
            {failed
              ? tr('newDeal.couldntLoad')
              : tr('newDeal.noProducts', { reason: unread ?? '' })}{' '}
            {unsaved && tr('newDeal.picksWait')}{' '}
            <button type="button" onClick={() => void load()}>
              {tr('common.tryAgain')}
            </button>
          </p>
        )}
        {catalog && (
          <section aria-label={tr('store.products')} className="new-deal-products">
            <h3>{tr('store.products')}</h3>
            <PickList
              rows={rows}
              catalog={catalog}
              picked={picked}
              disabled={busy !== null}
              onPick={(id, n) => setPicked((p) => ({ ...p, [id]: n }))}
            />
            {rows.length === 0 && <p className="empty">{tr('store.noProductsInStore')}</p>}
            {chosen.length > 0 && (
              <p className="muted">
                {chosen.map((c) => `${c.quantity} × ${productLabel(c.row)}`).join(', ')}
              </p>
            )}
            {sold.products && !termsOpen && (
              <button type="button" className="link" onClick={() => setTermsOpen(true)}>
                + {tr('newDeal.terms')}
              </button>
            )}
            {!sold.products && !showValue && (
              <button type="button" className="link" onClick={() => setValueOpen(true)}>
                {tr('newDeal.typeValue')}
              </button>
            )}
          </section>
        )}
        {sold.products && termsOpen && form && discount && (
          <div className="new-deal-grid">
            <TermsFields
              typed={terms}
              onType={setTerms}
              sum={sum}
              percent={discount.percent}
              receive={form.can.receive}
            />
          </div>
        )}
        {showValue && (
          <label>
            {tr('common.value')}
            <input
              aria-describedby="new-deal-value-help"
              inputMode="decimal"
              placeholder={tr('sales.n000')}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <Hint id="new-deal-value-help">{tr('sales.inReais')}</Hint>
          </label>
        )}

        {form && form.fields.length > 0 && (
          <section aria-label={tr('sales.fields')} className="new-deal-grid field-form">
            {form.fields.map((d) => (
              <FieldInput
                key={d.id}
                def={d}
                inputId={`new-deal-${d.key}`}
                value={draft[d.key] ?? ''}
                onChange={(v) => setDraft((prev) => ({ ...prev, [d.key]: v }))}
              />
            ))}
          </section>
        )}

        <details
          className="new-deal-place"
          open={placeOpen}
          onToggle={(e) => setPlaceOpen(e.currentTarget.open)}
        >
          <summary>
            {placeLine(
              tr,
              funnels ?? [],
              place,
              people.length > 0
                ? (people.find((u) => u.id === ownerId)?.name ?? tr('sales.noOwner'))
                : null,
              closeOn ? dayLabel(tr, closeOn) : null,
            )}
          </summary>
          <div className="new-deal-grid">
            <label>
              {tr('common.title')}
              <input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
            </label>
            {funnels && funnels.length > 1 && (
              <label>
                {tr('sales.pipeline')}
                <select
                  value={place.pipelineId}
                  onChange={(e) => setWant({ pipelineId: e.target.value })}
                >
                  {funnels.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {stages.length > 0 && (
              <label>
                {tr('sales.stage')}
                <select
                  value={place.stageId}
                  onChange={(e) =>
                    setWant({ pipelineId: place.pipelineId, stageId: e.target.value })
                  }
                >
                  {stages.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {people.length > 0 && (
              <label>
                {tr('sales.owner2')}
                <select value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
                  <option value="">{tr('sales.noOwner')}</option>
                  {people.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              {tr('sales.expectedCloseDate2')}
              <input type="date" value={closeOn} onChange={(e) => setCloseOn(e.target.value)} />
            </label>
          </div>
        </details>
      </form>
      {asking && (
        <Modal
          label={tr('contacts.discardTheChanges')}
          title={tr('contacts.discardTheChanges')}
          onClose={() => setAsking(false)}
          footer={
            <>
              <button type="button" className="danger" onClick={onClose}>
                {tr('contacts.discard')}
              </button>
              <button type="button" onClick={() => setAsking(false)}>
                {tr('contacts.keepEditing')}
              </button>
            </>
          }
        >
          <p>{tr('newDeal.discard')}</p>
        </Modal>
      )}
    </Modal>
  );
}

/** The deal the form made, as it is now, with its purchase link when it has one (criteria 11, 12). */
function CreatedDialog({
  id,
  existed,
  won,
  onClose,
}: {
  id: string;
  existed: boolean;
  /** The person asked to close the sale. */
  won: boolean;
  onClose: () => void;
}) {
  const tr = useT();
  const [read, setRead] = useState<{ deal: DealDetail; version: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    void api<DealDetail>(`/deals/${id}`)
      .then((deal) => {
        setRead((r) => ({ deal, version: (r?.version ?? 0) + 1 }));
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, [id]);
  useEffect(load, [load]);
  useRealtime((e) => {
    if (e.kind === 'deal' && (!e.dealId || e.dealId === id)) load();
  }, load);
  const deal = read?.deal;
  const title = deal?.status === 'won' ? tr('newDeal.done') : tr('newDeal.deal');
  return (
    <Modal
      label={title}
      title={title}
      size="wide"
      onClose={onClose}
      footer={
        <>
          <a className="button" href={`/sales/${id}`} target="_blank" rel="noopener">
            {tr('newDeal.open')}
          </a>
          <button type="button" onClick={onClose}>
            {tr('common.close')}
          </button>
        </>
      }
    >
      {existed && <p role="status">{tr('newDeal.existed')}</p>}
      {!deal && (
        <p className={failed ? 'error' : 'muted'} aria-busy={!failed || undefined}>
          {failed ? tr('newDeal.couldntOpen') : tr('common.loading')}
        </p>
      )}
      {deal && (
        <>
          <p className="new-deal-total">
            <span>
              {deal.title}{' '}
              <span className={`chip deal-${deal.status}`}>
                {dealStatusLabels(tr)[deal.status]}
              </span>
            </span>
            <strong>
              {deal.valueCents === null ? tr('newDeal.noValue') : moneyLabel(tr, deal.valueCents)}
            </strong>
          </p>
          {won && deal.status === 'open' && (
            <p className="product-mark">{tr('newDeal.notClosed')}</p>
          )}
          <CreatedSale deal={deal} version={read.version} reload={load} />
        </>
      )}
    </Modal>
  );
}

function CreatedSale(p: { deal: DealDetail; version: number; reload: () => void }) {
  const read = useSale(p.deal, p.version, p.reload);
  return <SaleSection deal={p.deal} read={read} reload={p.reload} />;
}

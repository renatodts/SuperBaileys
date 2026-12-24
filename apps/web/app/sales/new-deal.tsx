'use client';

import { Bone, Fields, Menu, Skeleton } from '@superbaileys/ui';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { ApiError, api } from '../../lib/client';
import { personLabel } from '../../lib/crm';
import { DealDrafts, hasTyped, type MadeDeal } from '../../lib/deal-drafts';
import { moneyLabel } from '../../lib/money';
import {
  anyPicked,
  type DealForm,
  discountOf,
  firstTitle,
  isPlaceError,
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
import { DiscardDialog } from '../discard';
import { rich, useT } from '../i18n';
import { MoneyInput } from '../money-input';
import { FieldBones, PickBones } from '../skeletons';
import { ErrorLine, Hint, Modal } from '../ui';
import { Icon } from '../visual';
import { NextStep, SaleSkeleton, useSale } from './[id]/step';
import { ContactPicker } from './contact-picker';
import { useFunnels } from './funnels';
import { PickList } from './pick-list';
import { sawProducts } from './product-photo';
import { TermsFields } from './terms-fields';

/** A refusal that says the store, its products or the workspace's fields are not those on screen. */
const isStale = (err: ApiError) =>
  /^(store_|invalid_items|invalid_terms|invalid_field|received_locked)/.test(err.code ?? '');

/** Workspaces whose form had no store: only the shape shown while it is read again follows it. */
const noStore = new Set<string>();

/** The form's data and the store's products; the store is only read when there is one (criterion 8). */
function useDealForm(workspaceId: string) {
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
      const f = await api<DealForm>(`/workspaces/${workspaceId}/deal-form`);
      if (!current()) return;
      setForm(f);
      if (f.store) noStore.delete(workspaceId);
      else noStore.add(workspaceId);
      setFailed(false);
      let read: StoreCatalog | null = null;
      let reason: string | null = null;
      if (f.store) {
        try {
          const got = await api<StoreCatalog & Partial<Pick<DealForm, 'can'>>>(
            `/workspaces/${workspaceId}/store-products`,
          );
          read = got;
          sawProducts(workspaceId, got.products);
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
  }, [workspaceId, tr]);
  useEffect(() => {
    void load();
  }, [load]);
  return { form, catalog, unread, failed, reading, load };
}

/** What is typed in the forms of a page, and their saves. */
export const newDealDrafts = () =>
  new DealDrafts({
    create: (body) => api<{ id: string }>('/deals', { method: 'POST', body }),
    newId: randomId,
  });

/** The parts of the form, for the dialog or the panel around it. */
export interface DealFormParts {
  body: ReactNode;
  footer: ReactNode;
  /** Closes it, asking first when something was typed; nothing while it saves. */
  leave: () => void;
}

/**
 * "New deal" (84-new-deal-form): one form on the board, on a contact and beside a conversation, saved in
 * the pipeline or closed as a sale. What is typed and the save are in `drafts`, by `draftKey`, so they
 * outlive the form; `onMade` comes only while it is on screen.
 */
export function NewDealForm({
  drafts,
  draftKey: key,
  workspaceId,
  userId,
  contact,
  conversationId,
  pipelineId: onScreen,
  onClose,
  onMade,
  frame,
}: {
  drafts: DealDrafts;
  draftKey: string;
  workspaceId: string;
  userId: string;
  contact?: PickedContact;
  conversationId?: string;
  /** The funnel on screen, where the form starts (63-sales-pipelines criterion 8). */
  pipelineId?: string | undefined;
  /** Closed without saving. */
  onClose: () => void;
  onMade?: (made: MadeDeal & { pipelineId: string; withLink: boolean }) => void;
  frame: (parts: DealFormParts) => ReactNode;
}) {
  const tr = useT();
  const { form, catalog, unread, failed, reading, load } = useDealForm(workspaceId);
  const read = () => drafts.get(key);
  const { typed, busy, refused } = useSyncExternalStore(drafts.subscribe, read, read);
  const { picked, terms, termsOpen, value, valueOpen, fields: draft, closeOn } = typed;
  const type = (change: Parameters<DealDrafts['type']>[1]) => drafts.type(key, change);
  // of a conversation it is always the one of now
  const [chosenPerson, setPerson] = useState<PickedContact | null>(null);
  const person = contact ?? chosenPerson;
  const title = typed.title ?? firstTitle(tr, person);
  // reading the funnels creates the first one (63-sales-pipelines criterion 26)
  const { funnels, reload: reloadFunnels } = useFunnels(workspaceId);
  const place = keepPlace(funnels ?? [], typed.place ?? { pipelineId: onScreen });
  const stages = funnels?.find((p) => p.id === place.pipelineId)?.stages ?? [];
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const ownerId = typed.ownerId ?? userId;
  const [placeOpen, setPlaceOpen] = useState(false);
  /** What is wrong with what was typed, before anything is sent. */
  const [wrong, setWrong] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    void api<{ id: string; name: string }[]>(`/workspaces/${workspaceId}/assignees`)
      .then(setPeople)
      .catch(() => setPeople([]));
  }, [workspaceId]);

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
  const dirty = hasTyped(typed) || (!contact && person !== null);

  function leave() {
    if (busy) return;
    if (dirty) setAsking(true);
    else onClose();
  }

  // a refusal may say that what is on screen is old: read it again, keeping what was typed
  const handled = useRef(refused);
  useEffect(() => {
    if (!refused || handled.current === refused) return;
    handled.current = refused;
    const known = refused.err instanceof ApiError ? refused.err : null;
    if (known && isStale(known)) void load();
    void reloadFunnels();
    if (isPlaceError(known?.code)) setPlaceOpen(true);
  }, [refused, load, reloadFunnels]);

  const refuse = (text: string) => setWrong(text);

  async function save(won: boolean) {
    if (busy || held || (won && reading)) return;
    setWrong(null);
    if (!person) return refuse(tr('sales.chooseTheContact'));
    if (!title.trim()) {
      setPlaceOpen(true);
      return refuse(tr('sales.giveTheDealATitle'));
    }
    if (!sold.ok) {
      if (sold.products) type({ termsOpen: true });
      return refuse(sold.error);
    }
    const filled = newFields(tr, form?.fields ?? [], draft);
    if (!filled.ok) return refuse(filled.text);
    const made = await drafts.save(
      key,
      {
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
      },
      won,
    );
    if (made) onMade?.({ ...made, pipelineId: place.pipelineId, withLink });
  }

  const errorText = (err: ApiError | null) =>
    err && /^(store_|invalid_items|invalid_terms|received_locked|no_products)/.test(err.code ?? '')
      ? saleErrorText(tr, err.code, err.body)
      : salesErrorText(tr, err?.code, err?.body);

  const refusal = refused && errorText(refused.err instanceof ApiError ? refused.err : null);

  const footer = (
    <div className="new-deal-foot">
      <ErrorLine error={wrong ?? refusal} />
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
      <div className="split-button">
        <button
          type="submit"
          form="new-deal"
          className="primary"
          aria-disabled={busy !== null || held}
        >
          {busy ? tr('common.saving') : tr('newDeal.save')}
        </button>
        <Menu
          label={tr('newDeal.moreWays')}
          className="primary split-more"
          icon={<Icon name="down" size={16} />}
          disabled={busy !== null || held || reading}
          items={[
            {
              id: 'won',
              label: tr(withLink ? 'newDeal.closeWithLink' : 'newDeal.close'),
              onSelect: () => void save(true),
            },
          ]}
        />
      </div>
    </div>
  );
  const body = (
    <>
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
          <ContactPicker workspaceId={workspaceId} picked={person} onPick={setPerson} />
        )}

        {reading && !catalog && (
          // one skeleton for both reads: with a store its products come, else the value alone
          <Skeleton {...(form?.store ? { label: tr('newDeal.checking') } : {})}>
            {(form ? form.store : !noStore.has(workspaceId)) ? (
              <section className="new-deal-products">
                <h3>{tr('store.products')}</h3>
                <PickBones />
              </section>
            ) : (
              <FieldBones n={1} />
            )}
          </Skeleton>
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
              onPick={(id, n) => type({ picked: { ...drafts.get(key).typed.picked, [id]: n } })}
            />
            {rows.length === 0 && <p className="empty">{tr('store.noProductsInStore')}</p>}
            {chosen.length > 0 && (
              <p className="muted">
                {chosen.map((c) => `${c.quantity} × ${productLabel(c.row)}`).join(', ')}
              </p>
            )}
            {sold.products && !termsOpen && (
              <button type="button" onClick={() => type({ termsOpen: true })}>
                + {tr('newDeal.terms')}
              </button>
            )}
            {!sold.products && !showValue && (
              <button type="button" onClick={() => type({ valueOpen: true })}>
                {tr('newDeal.typeValue')}
              </button>
            )}
          </section>
        )}
        {sold.products && termsOpen && form && discount && (
          <Fields>
            <TermsFields
              typed={terms}
              onType={(next) => type({ terms: next })}
              sum={sum}
              percent={discount.percent}
              receive={form.can.receive}
            />
          </Fields>
        )}
        {showValue && (
          <label>
            {tr('common.value')}
            <MoneyInput value={value} onChange={(value) => type({ value })} />
          </label>
        )}

        {form && form.fields.length > 0 && (
          <Fields label={tr('sales.fields')}>
            {form.fields.map((d) => (
              <FieldInput
                key={d.id}
                def={d}
                inputId={`new-deal-${d.key}`}
                value={draft[d.key] ?? ''}
                onChange={(v) => type({ fields: { ...drafts.get(key).typed.fields, [d.key]: v } })}
              />
            ))}
          </Fields>
        )}

        <details
          className="new-deal-place"
          open={placeOpen}
          onToggle={(e) => setPlaceOpen(e.currentTarget.open)}
        >
          <summary>
            <strong>{tr('newDeal.details')}</strong>{' '}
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
          <Fields>
            <label>
              {tr('common.title')}
              <input
                value={title}
                maxLength={120}
                onChange={(e) => type({ title: e.target.value })}
              />
            </label>
            {funnels && funnels.length > 1 && (
              <label>
                {tr('sales.pipeline')}
                <select
                  value={place.pipelineId}
                  onChange={(e) => type({ place: { pipelineId: e.target.value } })}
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
                    type({ place: { pipelineId: place.pipelineId, stageId: e.target.value } })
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
                <select value={ownerId} onChange={(e) => type({ ownerId: e.target.value })}>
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
              <input
                type="date"
                value={closeOn}
                onChange={(e) => type({ closeOn: e.target.value })}
              />
            </label>
          </Fields>
        </details>
      </form>
      {asking && (
        <DiscardDialog
          text={tr('newDeal.discard')}
          onDiscard={onClose}
          onKeep={() => setAsking(false)}
        />
      )}
    </>
  );
  return frame({ body, footer, leave });
}

/** The form in a dialog of its own; it may stay open after the save with the purchase link. */
export function NewDealDialog({
  onClose,
  onCreated,
  ...of
}: {
  workspaceId: string;
  userId: string;
  contact?: PickedContact;
  pipelineId?: string | undefined;
  onClose: () => void;
  /** Once, when the deal exists. */
  onCreated: (pipelineId: string, status: DealStatus) => void;
}) {
  const tr = useT();
  const [drafts] = useState(newDealDrafts);
  const [made, setMade] = useState<MadeDeal | null>(null);
  if (made) return <CreatedDialog {...made} onClose={onClose} />;
  return (
    <NewDealForm
      {...of}
      drafts={drafts}
      draftKey="dialog"
      onClose={onClose}
      onMade={(m) => {
        const { id, existed, won, withLink } = m;
        if (existed) {
          setMade(m);
          // the deal as it is, not as asked now
          void api<DealDetail>(`/deals/${id}`)
            .then((d) => onCreated(d.pipeline.id, d.status))
            .catch(() => onCreated('', won ? 'won' : 'open'));
          return;
        }
        onCreated(m.pipelineId, won ? 'won' : 'open');
        if (won && withLink) setMade(m);
        else onClose();
      }}
      frame={({ body, footer, leave }) => (
        <Modal
          label={tr('sales.newDeal')}
          title={tr('sales.newDeal')}
          size="wide"
          onClose={leave}
          footer={footer}
        >
          {body}
        </Modal>
      )}
    />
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
      {!deal &&
        (failed ? <p className="error">{tr('newDeal.couldntOpen')}</p> : <CreatedSkeleton />)}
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

function CreatedSkeleton() {
  return (
    <Skeleton>
      <p className="new-deal-total">
        <span>
          <Bone w={170} />
        </span>
        <strong>
          <Bone w={90} />
        </strong>
      </p>
      <section className="next-step">
        <SaleSkeleton />
      </section>
    </Skeleton>
  );
}

function CreatedSale(p: { deal: DealDetail; version: number; reload: () => void }) {
  const read = useSale(p.deal, p.version, p.reload);
  return <NextStep deal={p.deal} read={read} reload={p.reload} />;
}

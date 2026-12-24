'use client';

import { Card, Fields, Skeleton, useToast } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import type { Translate } from '../../../lib/i18n';
import { moneyLabel } from '../../../lib/money';
import { discountOf, NO_TYPED_TERMS } from '../../../lib/new-deal';
import { saleEdits } from '../../../lib/next-step';
import {
  type DealSale,
  mergeTyped,
  readTerms,
  receivedWarning,
  saleErrorText,
  saleTotal,
  type TypedTerms,
  typedOf,
} from '../../../lib/sale';
import type { DealDetail } from '../../../lib/sales';
import {
  hasNewPrices,
  itemsTotal,
  latestCatalog,
  pickBody,
  pickRows,
  pricesText,
  productLabel,
  productMarks,
  productsSum,
  refreshBody,
  rowPrice,
  type StoreCatalog,
  storeErrorText,
  unitsOf,
} from '../../../lib/store';
import { DiscardDialog } from '../../discard';
import { useT } from '../../i18n';
import { PickBones } from '../../skeletons';
import { ErrorLine, Modal } from '../../ui';
import { Icon } from '../../visual';
import { PickList } from '../pick-list';
import { ProductPhoto, sawProducts, useProductPhotos } from '../product-photo';
import { TermsFields } from '../terms-fields';

const errorOf = (tr: Translate, err: unknown) =>
  err instanceof ApiError ? storeErrorText(tr, err.code, err.body) : storeErrorText(tr, undefined);
const reasonOf = (err: unknown) =>
  err instanceof ApiError && err.code === 'invalid_items' ? err.body.reason : undefined;

export const readCatalog = (dealId: string) => api<StoreCatalog>(`/deals/${dealId}/store-products`);

/**
 * What the sale is made of: the store's products (69-store-products S3) and its amounts, changed in
 * one dialog (85-deal-page criterion 9); nothing without a store or products.
 */
export function ProductsCard({
  deal,
  sale,
  editing,
  onEditing,
  reload,
}: {
  deal: DealDetail;
  sale: DealSale | null;
  /** The dialog is open; the next step opens it too. */
  editing: boolean;
  onEditing: (open: boolean) => void;
  reload: () => void;
}) {
  const tr = useT();
  const { store, items, terms, storeCents } = deal.products;
  const sum = productsSum(deal.products);
  const photos = useProductPhotos(items.length > 0 ? deal.workspace.id : null);
  const [read, setRead] = useState<StoreCatalog | null>(null);
  const workspaceId = deal.workspace.id;
  const setCatalog = useCallback(
    (c: StoreCatalog) => {
      setRead((a) => latestCatalog(a, c));
      sawProducts(workspaceId, c.products);
    },
    [workspaceId],
  );
  // nothing to compare with once the store is off
  const catalog = store ? read : null;
  const [unread, setUnread] = useState<string | null>(null);
  const setError = useToast('error');
  const [busy, setBusy] = useState(false);
  const open = deal.status === 'open';
  // what the api refuses is not offered
  const edits = saleEdits(deal, sale);
  const picks = edits.products;
  const edit = picks || (edits.amounts && items.length > 0);
  const plain =
    terms.discountCents === 0 && terms.shippingCents === null && terms.receivedCents === null;
  const warning = receivedWarning(tr, sum, terms);

  // criterion 20: once per page open, never on a live refresh
  const compared = useRef(false);
  const compares = open && !!store && items.length > 0;
  useEffect(() => {
    if (!compares || compared.current) return;
    compared.current = true;
    readCatalog(deal.id)
      .then(setCatalog)
      .catch((err) => setUnread(errorOf(tr, err)));
  }, [compares, deal.id, tr, setCatalog]);

  if (!store && items.length === 0) return null;

  async function updatePrices(seen: StoreCatalog) {
    setBusy(true);
    setError(null);
    let again = true;
    try {
      await api(`/deals/${deal.id}/items`, { method: 'PUT', body: refreshBody(items, seen) });
    } catch (err) {
      setError(errorOf(tr, err));
      again = reasonOf(err) === 'price_changed';
    }
    // the marks and prices on screen are of before the save: show the ones there are now
    if (again) {
      await readCatalog(deal.id)
        .then(setCatalog)
        .catch(() => undefined);
    }
    setBusy(false);
    reload();
  }

  return (
    <Card icon={<Icon name="box" />} title={tr('dealPage.products')} className="deal-products">
      {items.length === 0 ? (
        <p className="muted">{tr('store.noProducts')}</p>
      ) : (
        <>
          <ul className="product-list">
            {items.map((i) => (
              <li key={i.variantId}>
                <ProductPhoto of={photos} item={i} />
                <div className="product-name">
                  <span>{productLabel(i)}</span>
                  <span className="muted">
                    {i.quantity} × {moneyLabel(tr, i.priceCents)}
                  </span>
                  {open &&
                    catalog &&
                    productMarks(tr, i, catalog).map((m) => (
                      <span key={m} className="product-mark">
                        {m}
                      </span>
                    ))}
                </div>
                <strong className="nowrap">{moneyLabel(tr, i.priceCents * i.quantity)}</strong>
              </li>
            ))}
            {(!plain || storeCents !== null) && (
              <Amount
                label={storeCents === null ? tr('sale.sum') : tr('sale.sumInStore')}
                value={moneyLabel(tr, sum)}
              />
            )}
            {terms.discountCents > 0 && (
              <Amount
                label={tr('sale.discount')}
                value={`− ${moneyLabel(tr, terms.discountCents)}`}
              />
            )}
            {terms.shippingCents !== null && (
              <Amount
                label={tr('sale.shipping')}
                value={
                  terms.shippingCents === 0
                    ? tr('sale.freeShipping')
                    : moneyLabel(tr, terms.shippingCents)
                }
              />
            )}
            <li className="product-total">
              <span>{tr('store.total')}</span>
              <strong className="nowrap">{moneyLabel(tr, saleTotal(sum, terms))}</strong>
            </li>
            {terms.receivedCents !== null && (
              <Amount label={tr('sale.received')} value={moneyLabel(tr, terms.receivedCents)} />
            )}
          </ul>
          <p className="muted">
            {pricesText(tr, items)}{' '}
            {open && unread && !catalog && tr('store.couldntCompare', { reason: unread })}
          </p>
        </>
      )}
      {warning && <p className="product-mark">{warning}</p>}
      {edit && (
        <div className="row-actions">
          <button type="button" disabled={busy} onClick={() => onEditing(true)}>
            {tr(items.length === 0 ? 'store.chooseProducts' : 'dealPage.editProducts')}
          </button>
          {picks && open && catalog && hasNewPrices(items, catalog) && (
            <button type="button" disabled={busy} onClick={() => void updatePrices(catalog)}>
              {tr('store.updatePrices')}
            </button>
          )}
        </div>
      )}
      {!picks && (
        <p className="muted">
          {edits.ordered
            ? tr('sale.ordered')
            : edits.locked
              ? tr('sale.receivedLocked')
              : tr('store.reopenToChange')}
        </p>
      )}
      {editing && (
        <SaleDialog
          deal={deal}
          picks={picks}
          amounts={edits.amounts}
          onCatalog={setCatalog}
          onClose={() => onEditing(false)}
          onSaved={() => {
            onEditing(false);
            setError(null);
            reload();
          }}
        />
      )}
    </Card>
  );
}

function Amount({ label, value }: { label: string; value: string }) {
  return (
    <li>
      <span>{label}</span>
      <span className="nowrap">{value}</span>
    </li>
  );
}

/** Products, discount, shipping and money received, saved together (criteria 1, 9). */
function SaleDialog({
  deal,
  picks: mayPick,
  amounts: mayPrice,
  onCatalog,
  onClose,
  onSaved,
}: {
  deal: DealDetail;
  /** The products may change. */
  picks: boolean;
  /** The discount, the shipping and the money received may change. */
  amounts: boolean;
  onCatalog: (c: StoreCatalog) => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const tr = useT();
  // as they were when it opened: a live refresh never changes them under the person
  const [base, setBase] = useState(deal.products);
  // so do its fields: what can no longer change is refused by the api, never dropped without a word
  const [{ picks, amounts }] = useState({ picks: mayPick, amounts: mayPrice });
  const [catalog, setCatalog] = useState<StoreCatalog | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [reading, setReading] = useState(picks);
  const [picked, setPicked] = useState<Record<string, number>>({});
  const [typed, setTyped] = useState<TypedTerms>(() => typedOf(tr, base.terms));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);

  const read = useCallback(async () => {
    try {
      const c = await readCatalog(deal.id);
      setCatalog(c);
      onCatalog(c);
      setUnread(null);
    } catch (err) {
      setUnread(errorOf(tr, err));
    } finally {
      setReading(false);
    }
  }, [deal.id, onCatalog, tr]);
  useEffect(() => {
    if (picks) void read();
  }, [picks, read]);

  const rows = pickRows(base.items, catalog);
  const chosen = rows.flatMap((r) => {
    const quantity = unitsOf(r, picked);
    return quantity > 0 ? [{ quantity, priceCents: rowPrice(r, quantity) }] : [];
  });
  const changed = rows.some((r) => unitsOf(r, picked) !== (r.old?.quantity ?? 0));
  const some = chosen.length > 0;
  const sum = changed ? itemsTotal(chosen) : productsSum(base);
  const terms = readTerms(tr, typed, sum);
  const retyped = JSON.stringify(typed) !== JSON.stringify(typedOf(tr, base.terms));
  const total = !some ? 0 : terms.ok ? saleTotal(sum, terms.terms) : null;
  const plain = JSON.stringify(typedOf(tr, base.terms)) === JSON.stringify(NO_TYPED_TERMS);

  async function save() {
    if (saving) return;
    const send = amounts && some && retyped;
    if (!changed && !send) return onClose();
    if (send && !terms.ok) return setError(terms.error);
    const next = send && terms.ok ? { base: base.terms, terms: terms.terms } : null;
    setSaving(true);
    setError(null);
    try {
      if (changed) {
        const body = { ...pickBody(base.items, rows, picked), ...(next ? { terms: next } : {}) };
        await api(`/deals/${deal.id}/items`, { method: 'PUT', body });
      } else await api(`/deals/${deal.id}/terms`, { method: 'PUT', body: next });
      onSaved();
    } catch (err) {
      const { code, body } = err instanceof ApiError ? err : { code: undefined, body: {} };
      // the products need an open deal, the amounts one that is not lost: each says its own
      const closed = changed && code === 'deal_closed';
      setError(closed ? storeErrorText(tr, code) : saleErrorText(tr, code, body));
      if (code === 'items_changed' || code === 'terms_changed') {
        // what was picked and typed stays, over what the deal has now
        await api<DealDetail>(`/deals/${deal.id}`)
          .then(({ products: now }) => {
            const [before, after] = [typedOf(tr, base.terms), typedOf(tr, now.terms)];
            setTyped((t) => mergeTyped(t, before, after));
            setBase(now);
          })
          .catch(() => undefined);
      } else if (code === 'invalid_items' && picks) await read();
      setSaving(false);
    }
  }

  const leave = () => {
    if (saving) return;
    if (changed || retyped) setAsking(true);
    else onClose();
  };

  return (
    <Modal
      label={tr('dealPage.products')}
      title={tr('dealPage.products')}
      size="wide"
      onClose={leave}
      footer={
        <>
          <button type="submit" form="deal-sale" className="primary" disabled={saving}>
            {saving ? tr('common.saving') : tr('common.save')}
          </button>
          <button type="button" disabled={saving} onClick={leave}>
            {tr('common.cancel')}
          </button>
          <span className="pick-total">
            {tr('store.total')} <strong>{moneyLabel(tr, total)}</strong>
          </span>
        </>
      }
    >
      <form
        id="deal-sale"
        className="deal-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {picks && reading && (
          <Skeleton label={tr('store.reading')}>
            <PickBones />
          </Skeleton>
        )}
        {picks && !reading && (
          <>
            {unread && (
              <p className="error" role="alert">
                {unread} {base.items.length > 0 && tr('store.onlyFewer')}
              </p>
            )}
            <PickList
              rows={rows}
              catalog={catalog}
              picked={picked}
              disabled={saving}
              onPick={(id, n) => {
                setPicked((p) => ({ ...p, [id]: n }));
                setError(null);
              }}
            />
            {!unread && rows.length === 0 && (
              <p className="empty">{tr('store.noProductsInStore')}</p>
            )}
            {base.items.length === 0 && deal.valueCents !== null && some && (
              <p className="muted">
                {tr('store.replacesValue', { value: moneyLabel(tr, deal.valueCents) })}
              </p>
            )}
          </>
        )}
        {amounts && some && (
          <Fields>
            <TermsFields
              typed={typed}
              onType={(t) => {
                setTyped(t);
                setError(null);
              }}
              sum={sum}
              percent={discountOf(base.can, catalog, sum).percent}
              receive={base.can.receive}
            />
          </Fields>
        )}
        {!some && !plain && <p className="product-mark">{tr('dealPage.amountsGo')}</p>}
        <ErrorLine error={error} />
      </form>
      {asking && (
        <DiscardDialog
          text={tr('dealPage.discard')}
          onDiscard={onClose}
          onKeep={() => setAsking(false)}
        />
      )}
    </Modal>
  );
}

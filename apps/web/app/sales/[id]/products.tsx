'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import type { Translate } from '../../../lib/i18n';
import { type DealSale, isOrdered, receivedWarning, saleTotal } from '../../../lib/sale';
import { type DealDetail, moneyLabel } from '../../../lib/sales';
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
import { useT } from '../../i18n';
import { ErrorLine, Modal } from '../../ui';
import { PickList } from '../pick-list';
import { TermsDialog } from './terms';

const errorOf = (tr: Translate, err: unknown) =>
  err instanceof ApiError ? storeErrorText(tr, err.code, err.body) : storeErrorText(tr, undefined);
const reasonOf = (err: unknown) =>
  err instanceof ApiError && err.code === 'invalid_items' ? err.body.reason : undefined;

export const readCatalog = (dealId: string) => api<StoreCatalog>(`/deals/${dealId}/store-products`);

/** The store's products on a deal (69-store-products S3); nothing without a store or products. */
export function ProductsSection({
  deal,
  sale,
  reload,
}: {
  deal: DealDetail;
  sale: DealSale | null;
  reload: () => void;
}) {
  const tr = useT();
  const { store, items, terms, can, hasSale, storeCents } = deal.products;
  const sum = productsSum(deal.products);
  const [read, setRead] = useState<StoreCatalog | null>(null);
  const setCatalog = useCallback((c: StoreCatalog) => setRead((a) => latestCatalog(a, c)), []);
  // nothing to compare with once the store is off
  const catalog = store ? read : null;
  const [unread, setUnread] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [pricing, setPricing] = useState(false);
  const open = deal.status === 'open';
  // 70-store-sale-link criteria 6, 7, 7a: what the api refuses is not offered
  const ordered = isOrdered(sale);
  const locked = terms.receivedCents !== null && !can.receive;
  const changes = !ordered && !locked;
  const picks = changes && (open || (deal.status === 'won' && hasSale));
  const prices = changes && deal.status !== 'lost' && !!store && items.length > 0;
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
    <section aria-label={tr('store.products')} className="deal-products">
      <h2>{tr('store.products')}</h2>
      {items.length === 0 ? (
        <p className="muted">{tr('store.noProducts')}</p>
      ) : (
        <>
          <ul className="product-list">
            {items.map((i) => (
              <li key={i.variantId}>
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
      {(picks || prices) && (
        <div className="row-actions">
          {picks && (
            <button type="button" disabled={busy} onClick={() => setPicking(true)}>
              {store ? tr('store.chooseProducts') : tr('store.editProducts')}
            </button>
          )}
          {prices && (
            <button type="button" disabled={busy} onClick={() => setPricing(true)}>
              {tr('sale.terms')}
            </button>
          )}
          {picks && open && catalog && hasNewPrices(items, catalog) && (
            <button type="button" disabled={busy} onClick={() => void updatePrices(catalog)}>
              {tr('store.updatePrices')}
            </button>
          )}
        </div>
      )}
      {!picks && (
        <p className="muted">
          {ordered
            ? tr('sale.ordered')
            : locked
              ? tr('sale.receivedLocked')
              : tr('store.reopenToChange')}
        </p>
      )}
      <ErrorLine error={error} />
      {picking && (
        <PickDialog
          deal={deal}
          onCatalog={setCatalog}
          onClose={() => setPicking(false)}
          onSaved={() => {
            setPicking(false);
            setError(null);
            reload();
          }}
        />
      )}
      {pricing && (
        <TermsDialog
          deal={deal}
          onClose={() => setPricing(false)}
          onSaved={() => {
            setPricing(false);
            reload();
          }}
        />
      )}
    </section>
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

function PickDialog({
  deal,
  onCatalog,
  onClose,
  onSaved,
}: {
  deal: DealDetail;
  onCatalog: (c: StoreCatalog) => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const tr = useT();
  // the products as they were when it opened: a live refresh never changes them under the person
  const [base, setBase] = useState(deal.products.items);
  const [catalog, setCatalog] = useState<StoreCatalog | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [reading, setReading] = useState(true);
  const [picked, setPicked] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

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
    void read();
  }, [read]);

  const rows = pickRows(base, catalog);
  const total = itemsTotal(
    rows.map((r) => {
      const quantity = unitsOf(r, picked);
      return { quantity, priceCents: rowPrice(r, quantity) };
    }),
  );
  const pick = (variantId: string, n: number) => setPicked((p) => ({ ...p, [variantId]: n }));

  async function save() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await api(`/deals/${deal.id}/items`, { method: 'PUT', body: pickBody(base, rows, picked) });
      onSaved();
    } catch (err) {
      setError(errorOf(tr, err));
      if (err instanceof ApiError && err.code === 'items_changed') {
        // what was picked stays, over the products the deal has now (criterion 16)
        await api<DealDetail>(`/deals/${deal.id}`)
          .then((d) => setBase(d.products.items))
          .catch(() => undefined);
      } else if (err instanceof ApiError && err.code === 'invalid_items') await read();
      setSaving(false);
    }
  }

  return (
    <Modal
      label={tr('store.chooseProducts')}
      title={tr('store.chooseProducts')}
      size="wide"
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <>
          <button
            type="button"
            className="primary"
            disabled={saving || reading}
            onClick={() => void save()}
          >
            {saving ? tr('common.saving') : tr('common.save')}
          </button>
          <button type="button" disabled={saving} onClick={onClose}>
            {tr('common.cancel')}
          </button>
          <span className="pick-total">
            {tr('store.total')} <strong>{moneyLabel(tr, total)}</strong>
          </span>
        </>
      }
    >
      {reading ? (
        <p className="muted" aria-busy="true">
          {tr('store.reading')}
        </p>
      ) : (
        <>
          {unread && (
            <p className="error" role="alert">
              {unread} {base.length > 0 && tr('store.onlyFewer')}
            </p>
          )}
          <PickList rows={rows} catalog={catalog} picked={picked} disabled={saving} onPick={pick} />
          {!unread && rows.length === 0 && <p className="empty">{tr('store.noProductsInStore')}</p>}
          {base.length === 0 && deal.valueCents !== null && total > 0 && (
            <p className="muted">
              {tr('store.replacesValue', { value: moneyLabel(tr, deal.valueCents) })}
            </p>
          )}
          <ErrorLine error={error} />
        </>
      )}
    </Modal>
  );
}

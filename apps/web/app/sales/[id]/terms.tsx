'use client';

import { Switch } from '@superbaileys/ui';
import { useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import {
  discountLimit,
  readTerms,
  receivedWarning,
  saleErrorText,
  saleTotal,
  type TypedTerms,
} from '../../../lib/sale';
import { type DealDetail, moneyInput, moneyLabel } from '../../../lib/sales';
import { itemsTotal } from '../../../lib/store';
import { useT } from '../../i18n';
import { ErrorLine, Hint, Modal } from '../../ui';

/** Discount, agreed shipping and money received of a deal (70-store-sale-link S2). */
export function TermsDialog({
  deal,
  onClose,
  onSaved,
}: {
  deal: DealDetail;
  onClose: () => void;
  onSaved: () => void;
}) {
  const tr = useT();
  // as they were when it opened: a live refresh never changes them under the person
  const [base, setBase] = useState(deal.products);
  const { can, terms } = base;
  const [typed, setTyped] = useState<TypedTerms>({
    discount: terms.discountCents === 0 ? '' : moneyInput(tr, terms.discountCents),
    shipping: moneyInput(tr, terms.shippingCents),
    received: terms.receivedCents === null ? null : { amount: moneyInput(tr, terms.receivedCents) },
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const type = (next: TypedTerms) => {
    setTyped(next);
    setError(null);
  };
  const sum = itemsTotal(base.items);
  const read = readTerms(tr, typed, sum);
  const total = read.ok ? saleTotal(sum, read.terms) : null;
  const warning = read.ok ? receivedWarning(tr, sum, read.terms) : null;
  const max = discountLimit(sum, can.discountPercent);

  async function save() {
    if (saving) return;
    if (!read.ok) return setError(read.error);
    setSaving(true);
    setError(null);
    try {
      await api(`/deals/${deal.id}/terms`, {
        method: 'PUT',
        body: { base: terms, terms: read.terms },
      });
      onSaved();
    } catch (err) {
      const known = err instanceof ApiError;
      setError(known ? saleErrorText(tr, err.code, err.body) : saleErrorText(tr, undefined));
      if (known && err.code === 'terms_changed') {
        // what was typed stays, over the amounts the deal has now (criterion 7)
        await api<DealDetail>(`/deals/${deal.id}`)
          .then((d) => setBase(d.products))
          .catch(() => undefined);
      }
      setSaving(false);
    }
  }

  return (
    <Modal
      label={tr('sale.terms')}
      title={tr('sale.terms')}
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <>
          <button type="submit" form="deal-terms" className="primary" disabled={saving}>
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
      <form
        id="deal-terms"
        className="deal-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label>
          {tr('sale.discount')}
          <input
            aria-describedby="terms-discount-help"
            inputMode="decimal"
            value={typed.discount}
            onChange={(e) => type({ ...typed, discount: e.target.value })}
          />
          <Hint id="terms-discount-help">
            {tr('sale.discountHint', { max: moneyLabel(tr, max), percent: can.discountPercent })}
          </Hint>
        </label>
        <label>
          {tr('sale.shipping')}
          <input
            aria-describedby="terms-shipping-help"
            inputMode="decimal"
            value={typed.shipping}
            onChange={(e) => type({ ...typed, shipping: e.target.value })}
          />
          <Hint id="terms-shipping-help">{tr('sale.shippingHint')}</Hint>
        </label>
        {can.receive && (
          <Switch
            label={tr('sale.received')}
            description={tr('sale.receivedHint')}
            checked={typed.received !== null}
            onChange={(on) => type({ ...typed, received: on ? { amount: null } : null })}
          />
        )}
        {typed.received && (
          <label>
            {tr('sale.receivedAmount')}
            <input
              inputMode="decimal"
              value={typed.received.amount ?? moneyInput(tr, total)}
              onChange={(e) => type({ ...typed, received: { amount: e.target.value } })}
            />
          </label>
        )}
        {warning && (
          <p className="product-mark" role="status">
            {warning}
          </p>
        )}
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

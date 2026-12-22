'use client';

import { useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import {
  mergeTyped,
  readTerms,
  saleErrorText,
  saleTotal,
  type TypedTerms,
  typedOf,
} from '../../../lib/sale';
import { type DealDetail, moneyLabel } from '../../../lib/sales';
import { productsSum } from '../../../lib/store';
import { useT } from '../../i18n';
import { ErrorLine, Modal } from '../../ui';
import { TermsFields } from '../terms-fields';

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
  const [typed, setTyped] = useState<TypedTerms>(() => typedOf(tr, terms));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const type = (next: TypedTerms) => {
    setTyped(next);
    setError(null);
  };
  const sum = productsSum(base);
  const read = readTerms(tr, typed, sum);
  const total = read.ok ? saleTotal(sum, read.terms) : null;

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
        // what was typed stays, over the amounts the deal has now
        await api<DealDetail>(`/deals/${deal.id}`)
          .then((d) => {
            const now = typedOf(tr, d.products.terms);
            setTyped((t) => mergeTyped(t, typedOf(tr, terms), now));
            setBase(d.products);
          })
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
        <TermsFields
          typed={typed}
          onType={type}
          sum={sum}
          percent={can.discountPercent}
          receive={can.receive}
        />
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

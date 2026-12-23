'use client';

import { Switch } from '@superbaileys/ui';
import { moneyInput, moneyLabel } from '../../lib/money';
import {
  discountLimit,
  readTerms,
  receivedWarning,
  saleTotal,
  type TypedTerms,
} from '../../lib/sale';
import { useT } from '../i18n';
import { MoneyInput } from '../money-input';
import { Hint } from '../ui';

/** Discount, agreed shipping and money received (70-store-sale-link S2), of a deal or of a new one. */
export function TermsFields({
  typed,
  onType,
  sum,
  percent,
  receive,
}: {
  typed: TypedTerms;
  onType: (next: TypedTerms) => void;
  /** What the products cost. */
  sum: number;
  /** The discount this person may give. */
  percent: number;
  /** May mark money as received. */
  receive: boolean;
}) {
  const tr = useT();
  const read = readTerms(tr, typed, sum);
  const total = read.ok ? saleTotal(sum, read.terms) : null;
  const warning = read.ok ? receivedWarning(tr, sum, read.terms) : null;
  const max = discountLimit(sum, percent);
  return (
    <>
      <label>
        {tr('sale.discount')}
        <MoneyInput
          aria-describedby="terms-discount-help"
          value={typed.discount}
          onChange={(discount) => onType({ ...typed, discount })}
        />
        <Hint id="terms-discount-help">
          {tr('sale.discountHint', { max: moneyLabel(tr, max), percent })}
        </Hint>
      </label>
      <label>
        {tr('sale.shipping')}
        <MoneyInput
          aria-describedby="terms-shipping-help"
          value={typed.shipping}
          onChange={(shipping) => onType({ ...typed, shipping })}
        />
        <Hint id="terms-shipping-help">{tr('sale.shippingHint')}</Hint>
      </label>
      {(receive || typed.received) && (
        <Switch
          label={tr('sale.received')}
          description={tr('sale.receivedHint')}
          checked={typed.received !== null}
          onChange={(on) => onType({ ...typed, received: on ? { amount: null } : null })}
        />
      )}
      {typed.received && (
        <label>
          {tr('sale.receivedAmount')}
          <MoneyInput
            value={typed.received.amount ?? moneyInput(tr, total)}
            onChange={(amount) => onType({ ...typed, received: { amount } })}
          />
        </label>
      )}
      {warning && (
        <p className="product-mark" role="status">
          {warning}
        </p>
      )}
    </>
  );
}

'use client';

import { type ComponentProps, type CSSProperties, useState } from 'react';
import { changeOf, currencySymbol, moneyValue, parseMoney, typeMoney } from '../lib/money';
import { useT } from './i18n';

/**
 * The one field of an amount (103-platform-currency criteria 7 to 9): the currency's symbol inside it,
 * thousands grouped while the person types, cents completed when they leave. `value` and what
 * `onChange` gives are always the complete amount ("50,00"), or the text when it is not one.
 */
export function MoneyInput({
  value,
  onChange,
  ...rest
}: Omit<
  ComponentProps<'input'>,
  'value' | 'onChange' | 'onBlur' | 'type' | 'inputMode' | 'placeholder'
> & {
  value: string;
  onChange: (value: string) => void;
}) {
  const tr = useT();
  // as typed, while the field has the focus
  const [typed, setTyped] = useState<string | null>(null);
  const symbol = currencySymbol(tr);
  const shown = typed !== null && moneyValue(tr, typed) === value ? typed : value;
  return (
    <span className="money" style={{ '--mark': `${symbol.length}ch` } as CSSProperties}>
      {/* drawn by the stylesheet, so it is never part of the field's name */}
      <span className="money-mark" data-mark={symbol} aria-hidden="true" />
      <input
        maxLength={40}
        {...rest}
        type="text"
        inputMode="decimal"
        aria-invalid={!parseMoney(tr, value).ok || undefined}
        autoComplete="off"
        placeholder={tr('currency.zero')}
        value={shown}
        onChange={(e) => {
          const box = e.currentTarget;
          const next = typeMoney(
            tr,
            shown,
            box.value,
            box.selectionStart ?? box.value.length,
            changeOf(e.nativeEvent as InputEvent, shown, box.value),
          );
          // written here, so React finds the text it is about to draw and leaves the cursor alone
          if (box.value !== next.text) box.value = next.text;
          box.setSelectionRange(next.caret, next.caret);
          setTyped(next.text);
          const amount = moneyValue(tr, next.text);
          if (amount !== value) onChange(amount);
        }}
        onBlur={() => setTyped(null)}
      />
    </span>
  );
}

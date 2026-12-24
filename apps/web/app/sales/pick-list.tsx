'use client';

import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { moneyLabel } from '../../lib/money';
import {
  maxUnits,
  type PickRow,
  productLabel,
  rowPrice,
  type StoreCatalog,
  searchRows,
  stockText,
  unitsOf,
} from '../../lib/store';
import { useT } from '../i18n';
import { ignoreEnter } from './contact-picker';
import { PhotoSquare } from './product-photo';

/** Rows drawn at once; the search finds the others. */
const ROWS_SHOWN = 100;

/** The store's products to search and pick, on a deal (69-store-products) and on a new one. */
export function PickList({
  rows,
  catalog,
  picked,
  disabled,
  onPick,
}: {
  rows: PickRow[];
  catalog: StoreCatalog | null;
  picked: Record<string, number>;
  disabled: boolean;
  onPick: (variantId: string, units: number) => void;
}) {
  const tr = useT();
  const [q, setQ] = useState('');
  const found = searchRows(rows, q);
  const photos = rows.some((r) => r.product?.imageUrl);
  const search = useRef<HTMLInputElement>(null);
  /** A button may go or be disabled by its own click: the focus stays in the row (criterion 14). */
  function press(e: React.MouseEvent<HTMLButtonElement>, variantId: string, n: number) {
    const button = e.currentTarget;
    const row = button.closest('li');
    flushSync(() => onPick(variantId, n));
    if (button.isConnected && !button.disabled) return;
    const left = [...(row?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
    (left.at(-1) ?? search.current)?.focus();
  }
  if (rows.length === 0) return null;
  return (
    <>
      <input
        ref={search}
        type="search"
        aria-label={tr('store.search')}
        placeholder={tr('store.search')}
        value={q}
        onKeyDown={ignoreEnter}
        onChange={(e) => setQ(e.target.value)}
      />
      {found.length === 0 && <p className="empty">{tr('store.noneFound')}</p>}
      <ul className="product-list pick-list">
        {found.slice(0, ROWS_SHOWN).map((r) => {
          const units = unitsOf(r, picked);
          const max = maxUnits(r, catalog);
          const name = productLabel(r);
          const stock = catalog ? stockText(tr, r.product ?? undefined) : '';
          return (
            <li key={r.variantId}>
              {photos && <PhotoSquare url={r.product?.imageUrl ?? null} />}
              <div className="product-name">
                <span>{name}</span>
                <span className="muted">
                  {units > 0
                    ? `${units} × ${moneyLabel(tr, rowPrice(r, units))} = ${moneyLabel(tr, units * rowPrice(r, units))}`
                    : moneyLabel(tr, rowPrice(r, units))}
                  {stock && ` · ${stock}`}
                </span>
              </div>
              {units === 0 ? (
                <button
                  type="button"
                  aria-label={tr('store.addName', { name })}
                  disabled={disabled || max < 1}
                  onClick={(e) => press(e, r.variantId, 1)}
                >
                  {tr('store.add')}
                </button>
              ) : (
                <Units
                  name={name}
                  units={units}
                  max={max}
                  disabled={disabled}
                  onChange={(n) => onPick(r.variantId, n)}
                  onPress={(e, n) => press(e, r.variantId, n)}
                />
              )}
            </li>
          );
        })}
      </ul>
      {found.length > ROWS_SHOWN && (
        <p className="muted">{tr('store.showing', { n: ROWS_SHOWN, total: found.length })}</p>
      )}
    </>
  );
}

function Units({
  name,
  units,
  max,
  disabled,
  onChange,
  onPress,
}: {
  name: string;
  units: number;
  max: number;
  disabled: boolean;
  onChange: (n: number) => void;
  onPress: (e: React.MouseEvent<HTMLButtonElement>, n: number) => void;
}) {
  const tr = useT();
  // what is being typed, also empty for a moment
  const [text, setText] = useState<string | null>(null);
  return (
    <div className="units">
      <button
        type="button"
        aria-label={units === 1 ? tr('store.remove', { name }) : tr('store.less', { name })}
        disabled={disabled}
        onClick={(e) => onPress(e, units - 1)}
      >
        −
      </button>
      <input
        inputMode="numeric"
        aria-label={tr('store.quantityOf', { name })}
        value={text ?? units}
        onKeyDown={ignoreEnter}
        onBlur={() => setText(null)}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, '').slice(0, 7);
          setText(digits);
          const n = Number(digits);
          if (n >= 1) onChange(Math.min(n, Math.max(max, 1)));
        }}
      />
      <button
        type="button"
        aria-label={tr('store.more', { name })}
        disabled={disabled || units >= max}
        onClick={(e) => onPress(e, units + 1)}
      >
        +
      </button>
    </div>
  );
}

'use client';

import { Bone, Skeleton, useToast } from '@superbaileys/ui';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client';
import { type Currency, isCurrency } from '../../lib/i18n/currency';
import { currencyOptions, currencySymbol } from '../../lib/money';
import { useT } from '../i18n';
import { ConfirmDialog, ErrorLine, Hint, useRunner } from '../ui';

interface CurrencyState {
  currency: Currency;
  /** Stores turned on: they sell in this currency, so it stays. */
  stores: number;
}

/** Platform › Currency (103-platform-currency criteria 4, 5). */
export function PlatformCurrency() {
  const tr = useT();
  const router = useRouter();
  const [state, setState] = useState<CurrencyState | null>(null);
  const [failed, setFailed] = useState(false);
  const [asked, setAsked] = useState<Currency | null>(null);
  const setNotice = useToast('success');
  const { error, run } = useRunner();
  const load = useCallback(async () => {
    const r = await api<CurrencyState>('/admin/currency').catch(() => null);
    if (r) setState(r);
    setFailed(!r);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!state)
    return failed ? (
      <div className="empty">
        <p>{tr('currency.couldntLoad')}</p>
        <button type="button" onClick={() => void load()}>
          {tr('common.tryAgain')}
        </button>
      </div>
    ) : (
      <Skeleton>
        <section className="ui-card">
          <div className="currency-pick">
            {tr('currency.currency')}
            <Bone kind="field" w="100%" />
          </div>
        </section>
      </Skeleton>
    );

  async function save(currency: Currency) {
    const r = await run(() =>
      api<CurrencyState>('/admin/currency', { method: 'PUT', body: { currency } }),
    );
    // a store may have been turned on meanwhile
    if (!r) return load();
    setState(r);
    setNotice(tr('currency.saved'));
    // every amount follows `me`
    router.refresh();
  }

  const locked = state.stores > 0;
  return (
    <section className="ui-card" aria-label={tr('currency.currency')}>
      <label className="currency-pick">
        {tr('currency.currency')}
        <select
          value={asked ?? state.currency}
          disabled={locked}
          aria-describedby={locked ? 'currency-help' : undefined}
          onChange={(e) => {
            setNotice(null);
            if (isCurrency(e.target.value)) setAsked(e.target.value);
          }}
        >
          {currencyOptions(tr).map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
        {locked && <Hint id="currency-help">{tr('currency.storeOn')}</Hint>}
      </label>
      <ErrorLine error={error} />
      {asked && asked !== state.currency && (
        <ConfirmDialog
          label={tr('currency.change')}
          question={tr('currency.changeAsk', {
            from: currencySymbol(tr, state.currency),
            to: currencySymbol(tr, asked),
          })}
          onConfirm={() => save(asked)}
          onClose={() => setAsked(null)}
        />
      )}
    </section>
  );
}

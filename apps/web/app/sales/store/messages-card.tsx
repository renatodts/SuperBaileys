'use client';

import { Switch } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { type StoreView, storeErrorText } from '../../../lib/store';
import { linesOf, numberChoices } from '../../../lib/store-messages';
import type { NumberItem } from '../../../lib/types';
import { useT } from '../../i18n';
import { ErrorLine, Hint } from '../../ui';

/** What the store's panel may ask to be sent on WhatsApp (78-store-messages criteria 6-8). */
export function MessagesCard({
  companyId,
  numbers,
  store,
  test,
  onStore,
  onDirty,
}: {
  companyId: string;
  numbers: NumberItem[] | null;
  store: StoreView;
  /** Nothing is real in this install: only the numbers of the list receive. */
  test: boolean;
  onStore: (s: StoreView) => void;
  /** Something typed is not saved yet. */
  onDirty: (dirty: boolean) => void;
}) {
  const tr = useT();
  const { messages: rules } = store;
  // null until changed: the page then shows what is saved now
  const [number, setNumber] = useState<string | null>(null);
  const [list, setList] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'tell' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const shownNumber = number ?? rules.defaultNumberId ?? '';
  const shownList = list ?? rules.testNumbers.join('\n');
  const dirty =
    shownNumber !== (rules.defaultNumberId ?? '') || shownList !== rules.testNumbers.join('\n');
  useEffect(() => onDirty(dirty), [dirty, onDirty]);

  async function change(what: 'save' | 'tell', body: object) {
    setBusy(what);
    setError(null);
    setSaved(false);
    try {
      onStore(await api<StoreView>(`/stores/${store.id}/messages`, { method: 'PATCH', body }));
      return true;
    } catch (err) {
      setError(
        err instanceof ApiError
          ? storeErrorText(tr, err.code, err.body)
          : storeErrorText(tr, undefined),
      );
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const body = {
      defaultNumberId: shownNumber || null,
      ...(test ? { testNumbers: linesOf(shownList) } : {}),
    };
    if (busy || !(await change('save', body))) return;
    setNumber(null);
    setList(null);
    setSaved(true);
  }

  return (
    <>
      <p className="sale-muted">{tr('storeMessages.about')}</p>
      <form className="store-form" onSubmit={save} aria-label={tr('storeMessages.title')}>
        <label>
          {tr('storeMessages.number')}
          <select
            aria-describedby="store-number-help"
            value={shownNumber}
            onChange={(e) => setNumber(e.target.value)}
          >
            {numberChoices(tr, numbers, companyId, rules.defaultNumberId).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <Hint id="store-number-help">{tr('storeMessages.numberHint')}</Hint>
        </label>
        {test && (
          <label>
            {tr('storeMessages.testNumbers')}
            <textarea
              aria-describedby="store-test-numbers-help"
              rows={3}
              inputMode="tel"
              value={shownList}
              maxLength={2000}
              onChange={(e) => setList(e.target.value)}
            />
            <Hint id="store-test-numbers-help">{tr('storeMessages.testNumbersHint')}</Hint>
          </label>
        )}
        <div className="row-actions">
          <button type="submit" className="primary" disabled={busy !== null || !dirty}>
            {busy === 'save' ? tr('common.saving') : tr('common.save')}
          </button>
          {saved && !dirty && (
            <span className="muted" role="status">
              {tr('common.saved')}
            </span>
          )}
        </div>
      </form>
      <Switch
        label={tr('storeMessages.tell')}
        description={tr('storeMessages.tellHint')}
        checked={rules.tellMessages}
        busy={busy === 'tell'}
        disabled={busy === 'save'}
        onChange={(on) => void change('tell', { tellMessages: on })}
      />
      <ErrorLine error={error} />
    </>
  );
}

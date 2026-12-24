'use client';

import { Switch, useToast } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { type StoreView, storeErrorText } from '../../../lib/store';
import { linesOf, numberChoices } from '../../../lib/store-messages';
import type { NumberItem } from '../../../lib/types';
import { useT } from '../../i18n';
import { ErrorLine, Hint } from '../../ui';

/** What the store's panel may ask to be sent on WhatsApp (78-store-messages criteria 6-8). */
export function MessagesCard({
  workspaceId,
  numbers,
  store,
  test,
  onStore,
  onDirty,
}: {
  workspaceId: string;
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
  const [tell, setTell] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const say = useToast('success');
  const shownNumber = number ?? rules.defaultNumberId ?? '';
  const shownList = list ?? rules.testNumbers.join('\n');
  const shownTell = tell ?? rules.tellMessages;
  const dirty =
    shownTell !== rules.tellMessages ||
    shownNumber !== (rules.defaultNumberId ?? '') ||
    shownList !== rules.testNumbers.join('\n');
  useEffect(() => onDirty(dirty), [dirty, onDirty]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    say(null);
    try {
      const body = {
        ...(number === null ? {} : { defaultNumberId: number || null }),
        ...(test && list !== null ? { testNumbers: linesOf(list) } : {}),
        ...(tell === null ? {} : { tellMessages: tell }),
      };
      onStore(await api<StoreView>(`/stores/${store.id}/messages`, { method: 'PATCH', body }));
      setNumber(null);
      setList(null);
      setTell(null);
      say(tr('common.saved'));
    } catch (err) {
      setError(
        err instanceof ApiError
          ? storeErrorText(tr, err.code, err.body)
          : storeErrorText(tr, undefined),
      );
    } finally {
      setBusy(false);
    }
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
            onChange={(e) =>
              setNumber(e.target.value === (rules.defaultNumberId ?? '') ? null : e.target.value)
            }
          >
            {numberChoices(tr, numbers, workspaceId, rules.defaultNumberId).map((o) => (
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
              onChange={(e) =>
                setList(e.target.value === rules.testNumbers.join('\n') ? null : e.target.value)
              }
            />
            <Hint id="store-test-numbers-help">{tr('storeMessages.testNumbersHint')}</Hint>
          </label>
        )}
        <Switch
          label={tr('storeMessages.tell')}
          description={tr('storeMessages.tellHint')}
          checked={shownTell}
          disabled={busy}
          onChange={(on) => setTell(on === rules.tellMessages ? null : on)}
        />
        <ErrorLine error={error} />
        <div className="row-actions">
          <button type="submit" className="primary" disabled={busy || !dirty}>
            {busy ? tr('common.saving') : tr('common.save')}
          </button>
        </div>
      </form>
    </>
  );
}

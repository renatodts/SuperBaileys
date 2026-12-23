'use client';

import { Switch } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import type { FieldDef } from '../../../lib/crm';
import { emailChoices, queueLines, type StoreQueue, stopQuestion } from '../../../lib/sale';
import { type StoreView, storeErrorText } from '../../../lib/store';
import { useT } from '../../i18n';
import { ErrorLine, Hint, Modal } from '../../ui';

type Busy = 'sending' | 'rules' | 'receive' | 'retry' | null;

/** Won deals in the store: the switch, its rules and what waits (70-store-sale-link S1, 28). */
export function SalesCard({
  companyId,
  store,
  queue,
  onStore,
  onDirty,
  reload,
}: {
  companyId: string;
  store: StoreView;
  queue: StoreQueue | null;
  onStore: (s: StoreView) => void;
  /** Something typed is not saved yet. */
  onDirty: (dirty: boolean) => void;
  reload: () => Promise<void>;
}) {
  const tr = useT();
  const { sales } = store;
  const [fields, setFields] = useState<FieldDef[]>([]);
  // null until typed: the page then shows what is saved now
  const [percent, setPercent] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [stopping, setStopping] = useState(false);

  // a sale of the store may make the e-mail field and choose it
  const chosen = sales.emailField;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `chosen` may be a field made just now
  useEffect(() => {
    api<FieldDef[]>(`/custom-fields?companyId=${companyId}`)
      .then(setFields)
      .catch(() => undefined);
  }, [companyId, chosen]);

  const shownPercent = percent ?? String(sales.agentDiscountPercent);
  const shownEmail = email ?? sales.emailField ?? '';
  const dirty =
    shownPercent.trim() !== String(sales.agentDiscountPercent) ||
    shownEmail !== (sales.emailField ?? '');
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  const choices = emailChoices(tr, fields, sales.emailField);
  const lines = queue ? queueLines(tr, queue) : [];

  async function act(what: Busy, run: () => Promise<unknown>): Promise<boolean> {
    if (busy) return false;
    setBusy(what);
    setError(null);
    setSaved(false);
    let done = false;
    try {
      await run();
      done = true;
    } catch (err) {
      setError(
        err instanceof ApiError
          ? storeErrorText(tr, err.code, err.body)
          : storeErrorText(tr, undefined),
      );
    }
    await reload();
    setBusy(null);
    return done;
  }

  const rules = (body: object) => async () =>
    onStore(await api<StoreView>(`/stores/${store.id}/sales`, { method: 'PATCH', body }));
  const turn = (sending: boolean) =>
    act('sending', async () =>
      onStore(
        await api<StoreView>(`/stores/${store.id}/sending`, { method: 'POST', body: { sending } }),
      ),
    );

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!/^\d{1,3}$/.test(shownPercent.trim()) || Number(shownPercent) > 100) {
      setError(tr('sale.invalidPercent'));
      return;
    }
    // only what was edited here: a sale of the store may have chosen the e-mail field meanwhile
    const body = {
      ...(percent === null ? {} : { agentDiscountPercent: Number(shownPercent) }),
      ...(email === null ? {} : { emailField: email || null }),
    };
    if (await act('rules', rules(body))) {
      setPercent(null);
      setEmail(null);
      setSaved(true);
    }
  }

  return (
    <>
      <Switch
        label={tr('sale.send')}
        description={tr('sale.sendHint')}
        checked={sales.sending}
        busy={busy === 'sending'}
        disabled={busy !== null && busy !== 'sending'}
        onChange={(on) => (on ? void turn(true) : setStopping(true))}
      />
      {store.active && !sales.sending && <p className="sale-muted">{tr('sale.notSending')}</p>}
      {lines.length > 0 && (
        <div role="status">
          {lines.map((l) => (
            <p key={l.key} className={l.tone && `sale-${l.tone}`}>
              {l.text}
            </p>
          ))}
        </div>
      )}
      {queue && sales.sending && (queue.hold || queue.givenUp > 0) && (
        <div className="row-actions">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() =>
              void act('retry', () =>
                api(`/stores/${store.id}/retry`, { method: 'POST', body: {} }),
              )
            }
          >
            {tr('sale.tryAgain')}
          </button>
        </div>
      )}
      <form className="store-form" onSubmit={save} aria-label={tr('sale.rules')}>
        <Switch
          label={tr('sale.agentsReceive')}
          description={tr('sale.agentsReceiveHint')}
          checked={sales.agentsMarkReceived}
          busy={busy === 'receive'}
          disabled={busy !== null && busy !== 'receive'}
          onChange={(on) => void act('receive', rules({ agentsMarkReceived: on }))}
        />
        <label>
          {tr('sale.agentDiscount')}
          <input
            aria-describedby="sale-discount-help"
            inputMode="numeric"
            className="sale-percent"
            value={shownPercent}
            maxLength={3}
            onChange={(e) => setPercent(e.target.value)}
          />
          <Hint id="sale-discount-help">
            {sales.maxDiscountPercent === null
              ? tr('sale.agentDiscountHint')
              : tr('sale.agentDiscountHintMax', { max: sales.maxDiscountPercent })}
          </Hint>
        </label>
        <label>
          {tr('sale.emailField')}
          <select
            aria-describedby={choices.length === 1 ? 'sale-email-help' : undefined}
            value={shownEmail}
            onChange={(e) => setEmail(e.target.value)}
          >
            {choices.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          {choices.length === 1 && <Hint id="sale-email-help">{tr('sale.noEmailFields')}</Hint>}
        </label>
        <div className="row-actions">
          <button type="submit" className="primary" disabled={busy !== null || !dirty}>
            {busy === 'rules' ? tr('common.saving') : tr('common.save')}
          </button>
          {saved && !dirty && (
            <span className="muted" role="status">
              {tr('common.saved')}
            </span>
          )}
        </div>
      </form>
      <ErrorLine error={error} />
      {stopping && (
        <Modal
          label={tr('sale.sendOffTitle')}
          title={tr('sale.sendOffTitle')}
          onClose={() => setStopping(false)}
          footer={
            <>
              <button
                type="button"
                className="danger"
                onClick={() => {
                  setStopping(false);
                  void turn(false);
                }}
              >
                {tr('sale.sendOffConfirm')}
              </button>
              <button type="button" onClick={() => setStopping(false)}>
                {tr('common.cancel')}
              </button>
            </>
          }
        >
          <p>{stopQuestion(tr, queue)}</p>
        </Modal>
      )}
    </>
  );
}

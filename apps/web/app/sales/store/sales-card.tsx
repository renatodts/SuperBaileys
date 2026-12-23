'use client';

import { Switch, useToast } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import type { FieldDef } from '../../../lib/crm';
import { emailChoices, queueLines, type StoreQueue, stopQuestion } from '../../../lib/sale';
import { lacksSecret, type StoreView, storeErrorText } from '../../../lib/store';
import { useT } from '../../i18n';
import { ErrorLine, Hint, Modal } from '../../ui';

type Busy = 'save' | 'retry' | null;

/** Won deals in the store: what waits, and one form with one save (70-store-sale-link S1, 28; AD-128). */
export function SalesCard({
  companyId,
  store,
  queue,
  onStore,
  onDirty,
  onConnection,
  reload,
}: {
  companyId: string;
  store: StoreView;
  queue: StoreQueue | null;
  onStore: (s: StoreView) => void;
  /** Something typed is not saved yet. */
  onDirty: (dirty: boolean) => void;
  /** Opens the part where the secrets are. */
  onConnection: () => void;
  reload: () => Promise<unknown>;
}) {
  const tr = useT();
  const { sales } = store;
  const [fields, setFields] = useState<FieldDef[]>([]);
  // null until changed: the page then shows what is saved now
  const [send, setSend] = useState<boolean | null>(null);
  const [receive, setReceive] = useState<boolean | null>(null);
  const [percent, setPercent] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const refuse = useToast('error');
  const say = useToast('success');
  const [stopping, setStopping] = useState(false);

  // a sale of the store may make the e-mail field and choose it
  const chosen = sales.emailField;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `chosen` may be a field made just now
  useEffect(() => {
    api<FieldDef[]>(`/custom-fields?companyId=${companyId}`)
      .then(setFields)
      .catch(() => undefined);
  }, [companyId, chosen]);

  const shownSend = send ?? !sales.paused;
  const shownReceive = receive ?? sales.agentsMarkReceived;
  const shownPercent = percent ?? String(sales.agentDiscountPercent);
  const shownEmail = email ?? sales.emailField ?? '';
  const dirty =
    shownSend === sales.paused ||
    shownReceive !== sales.agentsMarkReceived ||
    shownPercent.trim() !== String(sales.agentDiscountPercent) ||
    shownEmail !== (sales.emailField ?? '');
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  const choices = emailChoices(tr, fields, sales.emailField);
  const lines = queue ? queueLines(tr, queue) : [];
  const unsigned = lacksSecret(store);

  async function act(what: Busy, run: () => Promise<unknown>): Promise<boolean> {
    if (busy) return false;
    setBusy(what);
    setError(null);
    refuse(null);
    say(null);
    let done = false;
    try {
      await run();
      done = true;
    } catch (err) {
      // beside the form when it is about the form
      (what === 'save' ? setError : refuse)(
        err instanceof ApiError
          ? storeErrorText(tr, err.code, err.body)
          : storeErrorText(tr, undefined),
      );
    }
    await reload();
    setBusy(null);
    return done;
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!/^\d{1,3}$/.test(shownPercent.trim()) || Number(shownPercent) > 100) {
      setError(tr('sale.invalidPercent'));
      return;
    }
    if (!shownSend && !sales.paused) setStopping(true);
    else void save();
  }

  async function save() {
    // only what was edited here: a sale of the store may have chosen the e-mail field meanwhile
    const rules = {
      ...(percent === null ? {} : { agentDiscountPercent: Number(shownPercent) }),
      ...(receive === null ? {} : { agentsMarkReceived: receive }),
      ...(email === null ? {} : { emailField: email || null }),
    };
    const turn = async () => {
      if (shownSend === !sales.paused) return;
      const body = { sending: shownSend };
      onStore(await api<StoreView>(`/stores/${store.id}/sending`, { method: 'POST', body }));
      setSend(null);
    };
    const done = await act('save', async () => {
      // stopping is first, so that no other field holds it back
      if (!shownSend) await turn();
      if (Object.keys(rules).length > 0) {
        onStore(
          await api<StoreView>(`/stores/${store.id}/sales`, { method: 'PATCH', body: rules }),
        );
        setPercent(null);
        setReceive(null);
        setEmail(null);
      }
      // starting is last: it reads the store, which may not answer
      if (shownSend) await turn();
    });
    if (done) say(tr('common.saved'));
  }

  return (
    <>
      {unsigned && <p className="sale-alert">{tr('sale.noSecret')}</p>}
      {unsigned && !dirty && (
        <div className="row-actions">
          <button type="button" onClick={onConnection}>
            {tr('store.openPart', { part: tr('store.connection') })}
          </button>
        </div>
      )}
      {!unsigned && !sales.paused && !store.active && (
        <p className="sale-muted">{tr('sale.whenOn')}</p>
      )}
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
      <form className="store-form" onSubmit={submit} aria-label={tr('sale.rules')}>
        <Switch
          label={tr('sale.send')}
          description={tr('sale.sendHint')}
          checked={shownSend}
          disabled={busy !== null}
          onChange={(on) => setSend(on === !sales.paused ? null : on)}
        />
        {choices.length === 1 ? (
          shownSend && <Hint id="sale-email-help">{tr('sale.noEmailFields')}</Hint>
        ) : (
          <label>
            {tr('sale.emailField')}
            <select
              value={shownEmail}
              onChange={(e) =>
                setEmail(e.target.value === (sales.emailField ?? '') ? null : e.target.value)
              }
            >
              {choices.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <Switch
          label={tr('sale.agentsReceive')}
          description={tr('sale.agentsReceiveHint')}
          checked={shownReceive}
          disabled={busy !== null}
          onChange={(on) => setReceive(on === sales.agentsMarkReceived ? null : on)}
        />
        <label>
          {tr('sale.agentDiscount')}
          <input
            aria-describedby="sale-discount-help"
            inputMode="numeric"
            className="sale-percent"
            value={shownPercent}
            maxLength={3}
            onChange={(e) =>
              setPercent(
                e.target.value === String(sales.agentDiscountPercent) ? null : e.target.value,
              )
            }
          />
          <Hint id="sale-discount-help">
            {sales.maxDiscountPercent === null
              ? tr('sale.agentDiscountHint')
              : tr('sale.agentDiscountHintMax', { max: sales.maxDiscountPercent })}
          </Hint>
        </label>
        <ErrorLine error={error} />
        <div className="row-actions">
          <button type="submit" className="primary" disabled={busy !== null || !dirty}>
            {busy === 'save' ? tr('common.saving') : tr('common.save')}
          </button>
        </div>
      </form>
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
                  void save();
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

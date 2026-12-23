'use client';

import { Bone, Bones, Skeleton, Switch } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { timeLabel } from '../../../lib/format';
import type { Translate } from '../../../lib/i18n';
import type { NumberItem } from '../../../lib/types';
import {
  callText,
  draftOfWebhook,
  newWebhookDraft,
  WEBHOOK_NAME_MAX,
  WEBHOOK_VARS_MAX,
  WEBHOOKS_PER_FLOW,
  type Webhook,
  type WebhookDraft,
  webhookAddress,
  webhookBody,
  webhookErrorText,
  webhookExample,
} from '../../../lib/webhooks';
import { useT } from '../../i18n';
import { ErrorLine, Hint, Modal, MoreMenu } from '../../ui';
import { Icon } from '../../visual';

const errorOf = (tr: Translate, err: unknown) =>
  webhookErrorText(
    tr,
    err instanceof ApiError ? err.code : undefined,
    err instanceof ApiError ? err.body : {},
  );

type Made = Webhook & { secret: string };

/** "Webhooks" in the trigger block's panel (51-http-integrations criteria 21, 22, 31). */
export function Webhooks({
  agentId,
  companyId,
  items,
  onChanged,
}: {
  agentId: string;
  companyId: string;
  /** Null while loading; 'failed' when the list could not be read. */
  items: Webhook[] | null | 'failed';
  onChanged: () => Promise<void>;
}) {
  const tr = useT();
  const [editing, setEditing] = useState<{ current: Webhook | null } | null>(null);
  const [made, setMade] = useState<Made | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The company's WhatsApp numbers. */
  const [numbers, setNumbers] = useState<{ id: string; label: string }[] | null | 'failed'>(null);
  useEffect(() => {
    api<NumberItem[]>('/numbers').then(
      (all) => setNumbers(all.filter((n) => n.company.id === companyId)),
      () => setNumbers('failed'),
    );
  }, [companyId]);

  async function save(d: WebhookDraft) {
    const body = webhookBody(d);
    if (editing?.current) {
      await api(`/bot-webhooks/${editing.current.id}`, { method: 'PATCH', body });
    } else {
      setMade(await api<Made>(`/bot-agents/${agentId}/webhooks`, { method: 'POST', body }));
    }
    setEditing(null);
    await onChanged();
  }

  async function run(fn: () => Promise<void>) {
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorOf(tr, err));
    }
    await onChanged();
  }

  const list = Array.isArray(items) ? items : [];
  const failed = items === 'failed' || numbers === 'failed';
  const ready = Array.isArray(items) && Array.isArray(numbers);
  return (
    <section className="webhooks" aria-label={tr('webhooks.webhooks')}>
      <h3>{tr('webhooks.webhooks')}</h3>
      <p className="muted">{tr('webhooks.startThisFlowWhenSomethingHappens')}</p>
      {failed && <p className="muted">{tr('webhooks.couldntLoadTheWebhooks')}</p>}
      {!failed && !ready && <WebhooksSkeleton />}
      {ready && list.length > 0 && (
        <ul className="mcp-list" aria-label={tr('webhooks.flowWebhooks')}>
          {list.map((w) => (
            <li key={w.id} className="mcp-item">
              <strong>{w.name}</strong>
              <span className="muted">
                {w.number.label}
                {w.active ? '' : tr('webhooks.off')}
              </span>
              <div className="row-actions">
                <button type="button" onClick={() => setEditing({ current: w })}>
                  {tr('common.edit')}
                </button>
                <MoreMenu
                  name={w.name}
                  items={[
                    {
                      id: 'rotate',
                      label: tr('webhooks.generateNewAddress'),
                      question: tr('webhooks.generateANewAddressTheCurrent'),
                      onSelect: () =>
                        run(async () => {
                          setMade(
                            await api<Made>(`/bot-webhooks/${w.id}/rotate`, { method: 'POST' }),
                          );
                        }),
                    },
                    {
                      id: 'delete',
                      label: tr('common.delete'),
                      danger: true,
                      question: tr('webhooks.deleteTheWebhookWItsAddress', { w: w.name }),
                      onSelect: () =>
                        run(async () => {
                          await api(`/bot-webhooks/${w.id}`, { method: 'DELETE' });
                        }),
                    },
                  ]}
                />
              </div>
              <details>
                <summary>{tr('webhooks.latestCalls')}</summary>
                {w.calls.length === 0 ? (
                  <p className="muted">{tr('webhooks.noCalls')}</p>
                ) : (
                  <ul className="webhook-calls">
                    {w.calls.map((c) => (
                      <li key={c.id}>
                        <time dateTime={c.at}>{timeLabel(tr, c.at)}</time> {callText(tr, c)}
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            </li>
          ))}
        </ul>
      )}
      <ErrorLine error={error} />
      {ready && list.length < WEBHOOKS_PER_FLOW && (
        <button type="button" onClick={() => setEditing({ current: null })}>
          <Icon name="plus" />

          {tr('webhooks.newWebhook')}
        </button>
      )}
      {editing && Array.isArray(numbers) && (
        <WebhookForm
          current={editing.current}
          numbers={numbers}
          onSave={save}
          onClose={() => setEditing(null)}
        />
      )}
      {made && <Address made={made} onClose={() => setMade(null)} />}
    </section>
  );
}

function WebhookForm({
  current,
  numbers,
  onSave,
  onClose,
}: {
  current: Webhook | null;
  numbers: { id: string; label: string }[];
  onSave: (d: WebhookDraft) => Promise<void>;
  onClose: () => void;
}) {
  const tr = useT();
  const [draft, setDraft] = useState(
    current ? draftOfWebhook(current) : newWebhookDraft(numbers[0]?.id ?? ''),
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (p: Partial<WebhookDraft>) => setDraft((d) => ({ ...d, ...p }));
  const setVar = (i: number, v: Partial<{ path: string; name: string }>) =>
    set({ vars: draft.vars.map((x, j) => (j === i ? { ...x, ...v } : x)) });
  const title = current ? tr('webhooks.editWebhook') : tr('webhooks.newWebhook');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
    } catch (err) {
      setError(errorOf(tr, err));
      setSaving(false);
    }
  }

  return (
    <Modal label={title} title={title} size="wide" onClose={onClose}>
      <form className="mcp-form" onSubmit={submit} aria-label={title}>
        <label>
          {tr('common.name')}
          <input
            value={draft.name}
            maxLength={WEBHOOK_NAME_MAX}
            placeholder={tr('webhooks.eGPaidOrder')}
            required
            onChange={(e) => set({ name: e.target.value })}
          />
        </label>
        <label>
          {tr('webhooks.whatsappNumber')}
          <select
            value={draft.numberId}
            required
            onChange={(e) => set({ numberId: e.target.value })}
          >
            <option value="">{tr('webhooks.chooseANumber')}</option>
            {numbers.map((n) => (
              <option key={n.id} value={n.id}>
                {n.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          {tr('webhooks.phoneField')}
          <input
            value={draft.phonePath}
            maxLength={200}
            placeholder={tr('webhooks.customerPhone')}
            required
            onChange={(e) => set({ phonePath: e.target.value })}
          />
          <span className="muted">{tr('webhooks.phonesFromOutsideBrazilComeWith')}</span>
        </label>
        <label>
          {tr('webhooks.nameField')}
          <input
            aria-describedby="webhook-name-help"
            value={draft.namePath}
            maxLength={200}
            placeholder={tr('webhooks.customerName')}
            onChange={(e) => set({ namePath: e.target.value })}
          />
          <Hint id="webhook-name-help">{tr('common.optional')}</Hint>
        </label>
        <fieldset className="mcp-headers">
          <legend>{tr('webhooks.variables')}</legend>
          {draft.vars.map((v, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id of their own
            <div className="mcp-header" key={i}>
              <input
                aria-label={tr('webhooks.receivedFieldI', { i: i + 1 })}
                value={v.path}
                maxLength={200}
                placeholder={tr('webhooks.orderNumber')}
                onChange={(e) => setVar(i, { path: e.target.value })}
              />
              <input
                aria-label={tr('webhooks.variableI', { i: i + 1 })}
                value={v.name}
                maxLength={40}
                placeholder={tr('webhooks.number')}
                onChange={(e) => setVar(i, { name: e.target.value.toLowerCase() })}
              />
              <button
                type="button"
                aria-label={tr('webhooks.removeVariableI', { i: i + 1 })}
                onClick={() => set({ vars: draft.vars.filter((_, j) => j !== i) })}
              >
                <Icon name="close" />
              </button>
            </div>
          ))}
          {draft.vars.length < WEBHOOK_VARS_MAX && (
            <button
              type="button"
              onClick={() => set({ vars: [...draft.vars, { path: '', name: '' }] })}
            >
              <Icon name="plus" />

              {tr('webhooks.addVariable')}
            </button>
          )}
          <span className="muted">{tr('webhooks.enterTheReceivedFieldAndThe')}</span>
        </fieldset>
        <Switch
          label={tr('webhooks.startConversationsWithNewContacts')}
          description={tr('webhooks.useItWithPeopleWhoExpect')}
          checked={draft.allowNew}
          onChange={(allowNew) => set({ allowNew })}
        />
        <Switch
          label={tr('webhooks.checkSignature')}
          description={tr('webhooks.forSystemsThatSignWhatThey')}
          checked={draft.signed}
          onChange={(signed) => set({ signed })}
        />
        {draft.signed && (
          <>
            <label>
              {tr('webhooks.signatureHeader')}
              <input
                value={draft.signHeader}
                maxLength={100}
                placeholder="X-Hub-Signature-256"
                required
                onChange={(e) => set({ signHeader: e.target.value })}
              />
            </label>
            <label>
              {tr('webhooks.signatureSecret')}
              <input
                type="password"
                autoComplete="new-password"
                value={draft.signSecret}
                maxLength={500}
                required={!current?.signHeader}
                onChange={(e) => set({ signSecret: e.target.value })}
              />
              {current?.signHeader && (
                <span className="muted">{tr('webhooks.leaveBlankToKeepTheCurrent')}</span>
              )}
            </label>
          </>
        )}
        {current && (
          <Switch
            label={tr('common.active')}
            checked={draft.active}
            onChange={(active) => set({ active })}
          />
        )}
        <ErrorLine error={error} />
        <div className="row-actions">
          <button type="submit" className="primary" disabled={saving}>
            {saving ? tr('common.saving') : tr('common.save')}
          </button>
          <button type="button" onClick={onClose}>
            {tr('common.cancel')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** The address, once (criterion 22), and what the other system should send to it. */
function Address({ made, onClose }: { made: Made; onClose: () => void }) {
  const tr = useT();
  const [copied, setCopied] = useState(false);
  const url = webhookAddress(window.location.origin, made.id, made.secret);
  return (
    <Modal
      label={tr('webhooks.webhookAddress')}
      title={tr('webhooks.webhookAddress')}
      size="wide"
      onClose={onClose}
    >
      <div className="once">
        <code>{url}</code>
        <p className="muted">{tr('webhooks.copyTheAddressNowItWont')}</p>
        <div className="row-actions">
          <button
            type="button"
            className="primary"
            onClick={() =>
              void navigator.clipboard.writeText(url).then(
                () => setCopied(true),
                () => setCopied(false),
              )
            }
          >
            {copied ? tr('common.copied') : tr('common.copy')}
          </button>
          <button type="button" onClick={onClose}>
            {tr('common.close')}
          </button>
        </div>
      </div>
      <p>{tr('webhooks.setTheOtherSystemToSend')}</p>
      <pre className="webhook-example">{webhookExample(tr, made)}</pre>
    </Modal>
  );
}

function WebhooksSkeleton() {
  return (
    <Skeleton>
      <ul className="mcp-list">
        <Bones n={2}>
          {(i) => (
            <li className="mcp-item">
              <strong>
                <Bone w={120 + i * 40} />
              </strong>
              <span className="muted">
                <Bone w={150} />
              </span>
              <div className="row-actions">
                <Bone kind="button" w={78} />
                <Bone kind="button" w={40} />
              </div>
              <Bone w={110} />
            </li>
          )}
        </Bones>
      </ul>
    </Skeleton>
  );
}

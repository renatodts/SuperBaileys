'use client';

import { Card } from '@superbaileys/ui';
import { type ReactNode, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { dateTimeText } from '../../../lib/dates';
import { fieldsToSend, invalidFieldText } from '../../../lib/field-input';
import {
  type DealDetail,
  dayLabel,
  dealChanges,
  moneyInput,
  ownerLabel,
  parseMoney,
  salesErrorText,
} from '../../../lib/sales';
import { FieldInput, inputValue } from '../../contacts/field-input';
import { FieldText } from '../../contacts/fields';
import { DiscardDialog } from '../../discard';
import { useT } from '../../i18n';
import { ErrorLine, Hint, Modal } from '../../ui';
import { StageOptions } from '../funnels';

/** The deal's own data: read here, changed in one dialog (85-deal-page criterion 9). */
export function DataCard({
  deal,
  newTab = false,
  reload,
}: {
  deal: DealDetail;
  newTab?: boolean;
  reload: () => void;
}) {
  const tr = useT();
  const [editing, setEditing] = useState(false);
  const closed = deal.status !== 'open';
  const facts: { key: string; label: string; value: ReactNode }[] = [
    ...deal.definitions.map((d) => ({
      key: d.id,
      label: d.label,
      value: <FieldText def={d} value={deal.fields[d.key]} />,
    })),
    {
      key: 'expected',
      label: tr('sales.expectedCloseDate2'),
      value: deal.expectedCloseOn ? (
        dayLabel(tr, deal.expectedCloseOn)
      ) : (
        <span className="muted">—</span>
      ),
    },
    { key: 'owner', label: tr('sales.owner2'), value: ownerLabel(tr, deal.owner) },
    ...(deal.pipelines.length > 1
      ? [{ key: 'pipeline', label: tr('sales.pipeline'), value: deal.pipeline.name }]
      : []),
    ...(closed ? [{ key: 'stage', label: tr('sales.stage'), value: deal.stage.name }] : []),
    ...(deal.closedAt
      ? [
          {
            key: 'closed',
            label: tr(deal.status === 'won' ? 'sales.wonOn' : 'sales.lostOn'),
            value: dateTimeText(tr, deal.closedAt),
          },
        ]
      : []),
    ...(deal.status === 'lost' && deal.lostReason
      ? [{ key: 'reason', label: tr('dealPage.lostReason'), value: deal.lostReason }]
      : []),
  ];
  return (
    <Card
      title={tr('sales.data')}
      actions={
        <button type="button" onClick={() => setEditing(true)}>
          {tr('common.edit')}
        </button>
      }
    >
      <dl className="field-list deal-data">
        {facts.map((f) => (
          <div key={f.key}>
            <dt>{f.label}</dt>
            <dd>{f.value}</dd>
          </div>
        ))}
      </dl>
      {deal.canManage && deal.definitions.length === 0 && (
        <p>
          <a
            href={`/settings/sales?tab=fields&company=${deal.company.id}`}
            {...(newTab ? { target: '_blank', rel: 'noopener' } : {})}
          >
            {tr('sales.createDealFields')}
          </a>
        </p>
      )}
      {editing && (
        <DataDialog
          deal={deal}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            reload();
          }}
        />
      )}
    </Card>
  );
}

function DataDialog({
  deal: live,
  onClose,
  onSaved,
}: {
  deal: DealDetail;
  onClose: () => void;
  onSaved: () => void;
}) {
  const tr = useT();
  // as it was when it opened: only what the person changed from it is sent
  const [deal] = useState(live);
  const [opened] = useState(() => ({
    title: deal.title,
    value: moneyInput(tr, deal.valueCents),
    ownerId: deal.owner?.id ?? '',
    closeOn: deal.expectedCloseOn ?? '',
    stageId: deal.stage.id,
  }));
  const [fields] = useState(() =>
    Object.fromEntries(deal.definitions.map((d) => [d.key, inputValue(tr, deal.fields[d.key])])),
  );
  const [form, setForm] = useState(opened);
  const [draft, setDraft] = useState<Record<string, string>>(fields);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);
  const type = (over: Partial<typeof opened>) => setForm((f) => ({ ...f, ...over }));
  const dirty = JSON.stringify([form, draft]) !== JSON.stringify([opened, fields]);
  // a former member stays selectable as the current owner, marked (09-sales criterion 32)
  const former = deal.owner && !deal.owner.active ? deal.owner : null;
  const hasProducts = deal.products.items.length > 0;

  async function save() {
    if (saving) return;
    const money = parseMoney(tr, form.value);
    if (!form.title.trim()) return setError(tr('sales.giveTheDealATitle'));
    if (!money.ok) return setError(tr('sales.invalidValueUseForExample1'));
    const own = fieldsToSend(tr, deal.definitions, fields, draft);
    if (!own.ok) return setError(own.text);
    const body = {
      ...dealChanges(
        {
          title: deal.title,
          valueCents: deal.valueCents,
          ownerId: deal.owner?.id ?? null,
          expectedCloseOn: deal.expectedCloseOn,
        },
        {
          title: form.title,
          valueCents: money.cents,
          ownerId: form.ownerId || null,
          expectedCloseOn: form.closeOn || null,
        },
      ),
      ...(form.stageId === opened.stageId ? {} : { stageId: form.stageId }),
      ...(Object.keys(own.fields).length > 0 ? { fields: own.fields } : {}),
    };
    if (Object.keys(body).length === 0) return onClose();
    setSaving(true);
    setError(null);
    try {
      await api(`/deals/${deal.id}`, { method: 'PATCH', body });
      onSaved();
    } catch (err) {
      const known = err instanceof ApiError ? err : null;
      const refused =
        known?.code === 'invalid_field' && deal.definitions.find((d) => d.key === known.body.key);
      setError(
        refused ? invalidFieldText(tr, refused) : salesErrorText(tr, known?.code, known?.body),
      );
      setSaving(false);
    }
  }

  const leave = () => {
    if (saving) return;
    if (dirty) setAsking(true);
    else onClose();
  };

  return (
    <Modal
      label={tr('dealPage.editData')}
      title={tr('dealPage.editData')}
      size="wide"
      onClose={leave}
      footer={
        <>
          <button type="submit" form="deal-data" className="primary" disabled={saving}>
            {saving ? tr('common.saving') : tr('common.save')}
          </button>
          <button type="button" disabled={saving} onClick={leave}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      <form
        id="deal-data"
        className="deal-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="new-deal-grid">
          <label>
            {tr('common.title')}
            <input
              value={form.title}
              maxLength={120}
              onChange={(e) => type({ title: e.target.value })}
            />
          </label>
          {!hasProducts && (
            <label>
              {tr('common.value')}
              <input
                aria-describedby="deal-value-help"
                inputMode="decimal"
                placeholder={tr('sales.n000')}
                value={form.value}
                onChange={(e) => type({ value: e.target.value })}
              />
              <Hint id="deal-value-help">{tr('sales.inReais')}</Hint>
            </label>
          )}
          <label>
            {tr('sales.owner2')}
            <select value={form.ownerId} onChange={(e) => type({ ownerId: e.target.value })}>
              <option value="">{tr('sales.noOwner')}</option>
              {former && <option value={former.id}>{ownerLabel(tr, former)}</option>}
              {deal.assignees.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {tr('sales.expectedCloseDate2')}
            <input
              type="date"
              value={form.closeOn}
              onChange={(e) => type({ closeOn: e.target.value })}
            />
          </label>
          {deal.status !== 'open' && (
            <label>
              {tr('sales.stage')}
              <select value={form.stageId} onChange={(e) => type({ stageId: e.target.value })}>
                <StageOptions funnels={live.pipelines} current={deal.stage} />
              </select>
            </label>
          )}
        </div>
        {deal.definitions.length > 0 && (
          <section aria-label={tr('sales.fields')} className="new-deal-grid field-form">
            {deal.definitions.map((d) => (
              <FieldInput
                key={d.id}
                def={d}
                inputId={`deal-field-${d.key}`}
                value={draft[d.key] ?? ''}
                onChange={(v) => setDraft((prev) => ({ ...prev, [d.key]: v }))}
              />
            ))}
          </section>
        )}
        <ErrorLine error={error} />
      </form>
      {asking && (
        <DiscardDialog
          text={tr('dealPage.discard')}
          onDiscard={onClose}
          onKeep={() => setAsking(false)}
        />
      )}
    </Modal>
  );
}

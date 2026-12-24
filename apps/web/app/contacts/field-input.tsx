'use client';

import { Switch } from '@superbaileys/ui';
import type { FieldDef } from '../../lib/crm';
import type { Translate } from '../../lib/i18n';
import { numberInput } from '../../lib/i18n/numbers';
import { moneyInput } from '../../lib/money';
import { STORED } from '../../lib/server-text';
import { useT } from '../i18n';
import { MoneyInput } from '../money-input';

const INPUT_MODE: Partial<Record<FieldDef['type'], 'decimal' | 'email' | 'url'>> = {
  number: 'decimal',
  email: 'email',
  url: 'url',
};
const placeholders = (tr: Translate): Partial<Record<FieldDef['type'], string>> => ({
  email: tr('contacts.nameWorkspaceCom'),
  url: tr('contacts.wwwWorkspaceCom'),
});
const MAX_LENGTH: Partial<Record<FieldDef['type'], number>> = { text: 500, url: 500, email: 254 };

/** The value a form input holds for a stored value; several choices, one per line. */
export const inputValue = (tr: Translate, v: unknown, type: FieldDef['type']) =>
  v === undefined || v === null
    ? ''
    : Array.isArray(v)
      ? v.join('\n')
      : typeof v === 'number'
        ? type === 'money'
          ? moneyInput(tr, Math.round(v * 100))
          : numberInput(v, tr.locale)
        : String(v);

/** Several choices as switches; one the workspace removed stays until it is turned off. */
function Choices({
  def,
  value,
  onChange,
}: {
  def: FieldDef;
  value: string;
  onChange: (value: string) => void;
}) {
  const tr = useT();
  const picked = value ? value.split('\n') : [];
  const removed = picked.filter((p) => !def.options.includes(p));
  const all = [...def.options, ...removed];
  return (
    <fieldset className="choices">
      <legend>{def.label}</legend>
      {all.map((o) => (
        <Switch
          key={o}
          label={removed.includes(o) ? tr('contacts.oOptionRemoved', { o }) : o}
          checked={picked.includes(o)}
          onChange={(on) =>
            onChange(all.filter((x) => (x === o ? on : picked.includes(x))).join('\n'))
          }
        />
      ))}
    </fieldset>
  );
}

/** The input of one of the workspace's own fields, by its type, with its label. */
export function FieldInput({
  def: d,
  inputId,
  value,
  onChange: set,
}: {
  def: FieldDef;
  inputId: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const tr = useT();
  return (
    <div className={d.type === 'multiselect' ? 'field wide' : 'field'}>
      {d.type === 'multiselect' ? (
        <Choices def={d} value={value} onChange={set} />
      ) : (
        <label htmlFor={inputId}>{d.label}</label>
      )}
      {d.type === 'multiselect' ? null : d.type === 'select' || d.type === 'boolean' ? (
        <select id={inputId} value={value} onChange={(e) => set(e.target.value)}>
          <option value="">—</option>
          {d.type === 'select' && value && !d.options.includes(value) && (
            <option value={value}>{tr('contacts.valueOptionRemoved', { value })} </option>
          )}
          {d.type === 'boolean' ? (
            <>
              <option value={STORED.yes}>{tr('common.yes')}</option>
              <option value={STORED.no}>{tr('common.no')}</option>
            </>
          ) : (
            d.options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))
          )}
        </select>
      ) : d.type === 'money' ? (
        <MoneyInput id={inputId} value={value} onChange={set} />
      ) : (
        <input
          id={inputId}
          type={d.type === 'date' ? 'date' : 'text'}
          inputMode={INPUT_MODE[d.type]}
          placeholder={placeholders(tr)[d.type]}
          maxLength={MAX_LENGTH[d.type] ?? 40}
          value={value}
          onChange={(e) => set(e.target.value)}
        />
      )}
    </div>
  );
}

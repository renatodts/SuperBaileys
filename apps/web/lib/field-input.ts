// What a person typed in a contact's or a deal's own fields, as the api reads it (65-i18n-web
// criterion 13). The api reads numbers the Portuguese way, so English is converted before it leaves.

import { changedFields, type FieldDef } from './crm';
import type { Translate } from './i18n';
import { numberToSend } from './i18n/numbers';
import { parseMoney } from './money';

type Field = Pick<FieldDef, 'key' | 'label' | 'type'>;

/** An invalid value, with a valid one as an example when the field holds a number or an amount. */
export function invalidFieldText(tr: Translate, f: Pick<Field, 'label' | 'type'>): string {
  const { label } = f;
  if (f.type === 'number') return tr('contacts.invalidNumberInLabel', { label });
  if (f.type === 'money') return tr('contacts.invalidAmountInLabel', { label });
  return tr('contacts.invalidValueInBody', { body: label });
}

/** The value to send, or `undefined` when the text is not valid in the panel's language. */
function toSend(tr: Translate, type: FieldDef['type'], raw: string): unknown {
  if (type === 'money') {
    const money = parseMoney(tr, raw);
    if (!money.ok) return undefined;
    return money.cents === null ? null : money.cents / 100;
  }
  if (tr.locale === 'pt-BR') return raw;
  if (type === 'number') return numberToSend(raw, tr.locale) ?? undefined;
  return raw;
}

/** Only the values that changed, or the text that says which one is not valid. */
export function fieldsToSend(
  tr: Translate,
  definitions: readonly Field[],
  base: Record<string, string>,
  draft: Record<string, string>,
): { ok: true; fields: Record<string, unknown> } | { ok: false; text: string } {
  const changed = changedFields(
    definitions.map((d) => d.key),
    base,
    draft,
  );
  const fields: Record<string, unknown> = {};
  for (const d of definitions) {
    const raw = changed[d.key];
    if (raw === undefined) continue;
    const value = raw === null ? null : toSend(tr, d.type, raw);
    if (value === undefined) return { ok: false, text: invalidFieldText(tr, d) };
    fields[d.key] = value;
  }
  return { ok: true, fields };
}

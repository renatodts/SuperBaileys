// How a contact's field value becomes text (61-crm-tools criterion 18). Two forms, and each reader
// keeps one: stored (HTTP variables, the AI, the CSV) and shown (message texts and conditions).

const SEPARATOR = ' | ';

const reais = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

/** Reais as "R$ 1.234,56", with a plain space. */
export const moneyText = (value: number) => reais.format(value).replace(/\s/g, ' ');

/** The value as stored: `2026-02-28`, `1234.56`, several choices as `A | B`. */
export function storedText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) {
    const items = v.map(String);
    // a choice with the separator in it: only a JSON list reads back as the same choices
    return items.some((i) => i.includes('|')) ? JSON.stringify(items) : items.join(SEPARATOR);
  }
  return String(v);
}

/** The value as a person reads it: `28/02/2026`, `R$ 1.234,56` for money, `A, B`. */
export function shownText(v: unknown, money = false): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map(String).join(', ');
  if (typeof v === 'string') {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : v;
  }
  return money && typeof v === 'number' ? moneyText(v) : String(v);
}

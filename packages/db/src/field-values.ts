import {
  type Currency,
  clip,
  currencyName,
  DEAL_VALUE_MAX,
  parseMoney,
  type RunContext,
  storedText,
} from '@superbaileys/bot-engine';
import type { customFields } from './schema.js';
import { CONTROL_CHARS, fold } from './text.js';

// What a custom field accepts and how it is stored (08-crm criterion 26, 61-crm-tools criterion
// 17). The contact page, the import, flows, "Test" and the AI all go through `parseFieldValue`.

export const FIELD_TYPES = [
  'text',
  'number',
  'date',
  'select',
  'boolean',
  'multiselect',
  'email',
  'url',
  'money',
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export type FieldValue = string | number | string[];

export const FIELD_TEXT_MAX = 500;
const EMAIL_MAX = 254;
/** Options told to the AI for one field, in characters. */
const HINT_OPTIONS_MAX = 1500;

/** The stored texts of a yes or no field. */
export const YES = 'Sim';
export const NO = 'Não';
const YES_WORDS = new Set(['sim', 's', 'yes', 'y', 'true', 'verdadeiro', '1']);
const NO_WORDS = new Set(['nao', 'n', 'no', 'false', 'falso', '0']);

export const hasOptions = (type: FieldType) => type === 'select' || type === 'multiselect';

const isRealDate = (s: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === s;
};

/** `store.com/a` -> `https://store.com/a`; null when it is not a web address. */
function webAddress(v: string): string | null {
  const address = /^https?:\/\//i.test(v) ? v : `https://${v}`;
  if (/\s/.test(address) || address.length > FIELD_TEXT_MAX) return null;
  try {
    const u = new URL(address);
    const web = u.protocol === 'https:' || u.protocol === 'http:';
    return web && u.hostname.includes('.') && !u.username && !u.password ? address : null;
  } catch {
    return null;
  }
}

/** An amount with two decimals; a lone comma before three digits is refused, it reads both ways. */
function amountOf(v: string, currency: Currency): number | null {
  if (/^\D*\d{1,3}(,\d{3})+\D*$/.test(v)) return null;
  const cents = parseMoney(v, currency);
  return cents === null ? null : cents / 100;
}

/**
 * The choices in a text, separated by comma, `;`, `|` or line, or in a JSON list. The longest choice
 * that fits is taken at each point, so a choice with a comma in it is still found.
 */
function choicesIn(text: string, options: readonly string[]): string[] | null {
  if (text.startsWith('[')) {
    try {
      const list: unknown = JSON.parse(text);
      if (Array.isArray(list)) return choicesOf(list, options);
    } catch {
      // not a list: read as text below
    }
  }
  // the stored form, read back before anything is guessed
  const stored = choicesOf(text.split(' | '), options);
  if (stored) return stored;
  const byLength = options
    .map((o) => ({ option: o, folded: fold(o) }))
    .sort((a, b) => b.folded.length - a.folded.length);
  let rest = fold(text.replace(/[ \t]+/g, ' '));
  const found: string[] = [];
  for (;;) {
    rest = rest.replace(/^[\s,;|]+/, '');
    if (rest === '') return found;
    const hit = byLength.find(
      (o) => rest.startsWith(o.folded) && /^\s*($|[,;|\n\r])/.test(rest.slice(o.folded.length)),
    );
    if (!hit) return null;
    found.push(hit.option);
    rest = rest.slice(hit.folded.length);
  }
}

function choicesOf(list: readonly unknown[], options: readonly string[]): string[] | null {
  const found = list.map((i) =>
    typeof i === 'string' ? options.find((o) => fold(o) === fold(i)) : undefined,
  );
  return found.every((f) => f !== undefined) ? found : null;
}

type ParsedValue = { ok: true; value: FieldValue | null } | { ok: false };

/**
 * A field value as stored; null, '' or no choice removes it. `current` is what the contact holds:
 * a choice the workspace removed meanwhile is still accepted where it already is.
 */
export function parseFieldValue(def: { type: 'date' | 'email' }, raw: unknown): ParsedValue;
export function parseFieldValue(
  def: { type: FieldType; options: string[] },
  raw: unknown,
  currency: Currency,
  current?: unknown,
): ParsedValue;
export function parseFieldValue(
  { type, options: own = [] }: { type: FieldType; options?: string[] },
  raw: unknown,
  currency: Currency = 'BRL',
  current?: unknown,
): ParsedValue {
  const def = { type, options: own };
  const bad = { ok: false } as const;
  const good = (value: FieldValue | null) => ({ ok: true, value }) as const;
  if (raw === null || raw === undefined) return good(null);
  const held = (Array.isArray(current) ? current : [current]).filter(
    (c): c is string => typeof c === 'string' && !def.options.includes(c),
  );
  const options = hasOptions(def.type) ? [...def.options, ...held] : [];
  const choices = (found: string[] | null) => {
    if (!found) return bad;
    const inOrder = options.filter((o) => found.includes(o));
    return good(inOrder.length > 0 ? inOrder : null);
  };
  if (Array.isArray(raw)) {
    return def.type === 'multiselect' ? choices(choicesOf(raw, options)) : bad;
  }
  if (typeof raw === 'boolean') {
    return def.type === 'boolean' ? good(raw ? YES : NO) : bad;
  }
  if (typeof raw === 'number') {
    if (def.type === 'number') return Number.isFinite(raw) ? good(raw) : bad;
    if (def.type !== 'money') return bad;
    const cents = Math.round(raw * 100);
    const exact = Math.abs(raw * 100 - cents) < 1e-4;
    return exact && cents >= 0 && cents <= DEAL_VALUE_MAX ? good(cents / 100) : bad;
  }
  if (typeof raw !== 'string') return bad;
  const v = raw.trim();
  if (v === '') return good(null);
  if (CONTROL_CHARS.test(v)) return bad;
  switch (def.type) {
    case 'text':
      return v.length <= FIELD_TEXT_MAX ? good(v) : bad;
    case 'number':
      return /^-?\d{1,15}([.,]\d{1,10})?$/.test(v) ? good(Number(v.replace(',', '.'))) : bad;
    case 'date':
      return isRealDate(v) ? good(v) : bad;
    case 'select':
      return options.includes(v) ? good(v) : bad;
    case 'multiselect':
      return choices(choicesIn(v, options));
    case 'boolean': {
      const word = fold(v);
      return YES_WORDS.has(word) ? good(YES) : NO_WORDS.has(word) ? good(NO) : bad;
    }
    case 'email': {
      const email = v.toLowerCase();
      const shaped = /^[^\s@,;<>"]+@[^\s@,;<>".]+(\.[^\s@,;<>".]+)+$/.test(email);
      return shaped && email.length <= EMAIL_MAX ? good(email) : bad;
    }
    case 'url': {
      const address = webAddress(v);
      return address ? good(address) : bad;
    }
    case 'money': {
      const value = amountOf(v, currency);
      return value === null ? bad : good(value);
    }
  }
}

type FieldRow = Pick<typeof customFields.$inferSelect, 'key' | 'type' | 'options'>;

export const optionsOf = (f: { options: unknown }) =>
  Array.isArray(f.options) ? (f.options as string[]) : [];

/** What a flow's run knows of the workspace's fields: how to read an answer, and which are money. */
export function fieldContext(
  defs: FieldRow[],
  currency: Currency,
): Pick<RunContext, 'currency' | 'moneyFields' | 'parseField'> {
  return {
    currency,
    moneyFields: new Set(defs.filter((d) => d.type === 'money').map((d) => d.key)),
    parseField: (key, raw) => {
      const def = defs.find((d) => d.key === key);
      if (!def) return 'missing';
      const parsed = parseFieldValue({ type: def.type, options: optionsOf(def) }, raw, currency);
      if (!parsed.ok || parsed.value === null) return { ok: false };
      return { ok: true, value: parsed.value };
    },
  };
}

/** Whether two stored values are the same; lists by their choices. */
export const sameValue = (a: unknown, b: unknown) => storedText(a) === storedText(b);

/** What a field accepts, in words for the AI (criterion 20); '' when anything fits. */
export function fieldHint(def: { type: FieldType; options: string[] }, currency: Currency): string {
  const list = clip(def.options.map((o) => `"${o}"`).join(', '), HINT_OPTIONS_MAX);
  switch (def.type) {
    case 'text':
      return '';
    case 'number':
      return 'um número, como 12,5';
    case 'date':
      return 'uma data AAAA-MM-DD';
    case 'select':
      return `exatamente uma destas opções: ${list}`;
    case 'multiselect':
      return `uma ou mais destas opções, separadas por |: ${list}; o valor salvo troca a lista inteira, então inclua as que continuam valendo`;
    case 'boolean':
      return `${YES} ou ${NO}`;
    case 'email':
      return 'um e-mail';
    case 'url':
      return 'um endereço de site';
    case 'money':
      return `um valor em ${currencyName(currency)}, como 1234,56`;
  }
}

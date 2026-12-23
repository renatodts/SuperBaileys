// The currency of the installation (96-platform-currency, AD-118) as customers and models read and
// write it, in Portuguese. All of them have two decimals: a stored amount is in hundredths.

export const CURRENCIES = [
  'BRL',
  'USD',
  'EUR',
  'GBP',
  'CAD',
  'AUD',
  'CHF',
  'MXN',
  'ARS',
  'COP',
  'PEN',
  'UYU',
] as const;
export type Currency = (typeof CURRENCIES)[number];

export const isCurrency = (v: unknown): v is Currency => CURRENCIES.includes(v as Currency);

/** How the model is told of it, the marks people write before an amount, and the words after it. */
const WRITTEN: Record<Currency, { name: string; marks: string[]; words: string }> = {
  BRL: { name: 'reais', marks: ['R$'], words: 'reais|real' },
  USD: { name: 'dólares americanos', marks: ['US$', 'U$', '$'], words: 'd[óo]lar(?:es)?' },
  EUR: { name: 'euros', marks: ['€'], words: 'euros?' },
  GBP: { name: 'libras esterlinas', marks: ['£'], words: 'libras?' },
  CAD: { name: 'dólares canadenses', marks: ['CA$', 'C$', '$'], words: 'd[óo]lar(?:es)?' },
  AUD: { name: 'dólares australianos', marks: ['AU$', 'A$', '$'], words: 'd[óo]lar(?:es)?' },
  CHF: { name: 'francos suíços', marks: ['Fr.'], words: 'francos?' },
  MXN: { name: 'pesos mexicanos', marks: ['MX$', '$'], words: 'pesos?' },
  ARS: { name: 'pesos argentinos', marks: ['AR$', '$'], words: 'pesos?' },
  COP: { name: 'pesos colombianos', marks: ['COL$', '$'], words: 'pesos?' },
  PEN: { name: 'sóis peruanos', marks: ['S/'], words: 's[óo]is|soles' },
  UYU: { name: 'pesos uruguaios', marks: ['$U', 'UY$', '$'], words: 'pesos?' },
};

/** "reais", "dólares americanos": what an amount is in, for the model. */
export const currencyName = (currency: Currency): string => WRITTEN[currency].name;

/** "R$", "US$": how `moneyText` marks an amount. */
export const currencySymbol = (currency: Currency): string =>
  moneyText(0, currency).replace(/[\d.,\s]/g, '');

const READERS = new Map<Currency, { before: RegExp; after: RegExp }>();

function readerOf(currency: Currency) {
  let r = READERS.get(currency);
  if (!r) {
    const { marks, words } = WRITTEN[currency];
    const before = [...marks, currency].map((m) => m.replace(/[$./]/g, '\\$&')).join('|');
    // "50 €", never the sign of another currency
    const after = marks.map((m) => m.replace(/[$./]/g, '\\$&')).join('|');
    r = {
      before: new RegExp(`^(?:${before})\\s*`, 'i'),
      after: new RegExp(`\\s*(?:${after}|${currency}|${words})$`, 'i'),
    };
    READERS.set(currency, r);
  }
  return r;
}

/** The amount alone; the mark or the name of another currency stays, so it is not read as this one. */
export function withoutCurrency(raw: string, currency: Currency): string {
  const { before, after } = readerOf(currency);
  return raw.trim().replace(before, '').replace(after, '');
}

const FORMATS = new Map<Currency, Intl.NumberFormat>();

/** "R$ 1.234,56", with a plain space. */
export function moneyText(value: number, currency: Currency): string {
  let f = FORMATS.get(currency);
  if (!f) {
    // some currencies are written without cents by default
    f = new Intl.NumberFormat('pt-BR', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    FORMATS.set(currency, f);
  }
  return f.format(value).replace(/\s/g, ' ');
}

// The currencies an installation may work in (103-platform-currency, AD-121), the same list as
// `packages/bot-engine/src/currency.ts`. All have two decimals.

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

/** What this browser saw last, for a page drawn before the api answered. */
export const CURRENCY_COOKIE = 'sb_currency';

export const currencyCookie = (currency: Currency) =>
  `${CURRENCY_COOKIE}=${currency}; Path=/; Max-Age=31536000; SameSite=Lax`;

/** The currency of a page: what the api says, else what the browser remembers, else reais. */
export const pickCurrency = (said: unknown, cookie: string | undefined): Currency =>
  isCurrency(said) ? said : isCurrency(cookie) ? cookie : 'BRL';

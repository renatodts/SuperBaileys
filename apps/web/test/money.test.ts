import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { translator } from '../lib/i18n';
import { CURRENCIES, pickCurrency } from '../lib/i18n/currency';
import {
  amountMistake,
  changeOf,
  moneyLabel,
  moneyValue,
  orderMoneyLabel,
  parseMoney,
  typeMoney,
} from '../lib/money';
import { en, pt } from './tr';

// 103-platform-currency: the platform's currency on screen, and the mask of a field of an amount.

const usd = translator('pt-BR', 'USD');
const plain = (s: string) => s.replace(/\s/g, ' ');

/** Types `keys` one by one at the end; `<` deletes the last character. */
function press(tr: typeof pt, keys: string, from = '') {
  let text = from;
  for (const k of keys) {
    const next = k === '<' ? text.slice(0, -1) : text + k;
    text = typeMoney(tr, text, next, next.length, k === '<' ? 'delete' : 'key').text;
  }
  return { text, held: moneyValue(tr, text) };
}

describe('the mask (criteria 7, 8)', () => {
  it.each([
    [pt, '50', '50', '50,00'],
    [pt, '50,', '50,', '50,00'],
    [pt, '1234567,8', '1.234.567,8', '1.234.567,80'],
    [pt, '2.500', '2.500', '2.500,00'],
    [pt, '2.5', '2.5', '2,50'],
    [pt, '1234.56', '1.234.56', '1.234,56'],
    [pt, '12,345', '12,34', '12,34'],
    [pt, '-1a2 ,b5', '12,5', '12,50'],
    [pt, '007', '7', '7,00'],
    [pt, ',5', ',5', '0,50'],
    [pt, '9999999999', '999.999.999', '999.999.999,00'],
    [pt, '2.500<', '250', '250,00'],
    [pt, '2.50<', '2.5', '2,50'],
    [pt, '5<', '', ''],
    [en, '1,234', '1,234', '1,234.00'],
    [en, '1234.5', '1,234.5', '1,234.50'],
    [en, '2,5', '2,5', '2.50'],
  ])('%# typed %s', (tr, keys, text, held) => {
    expect(press(tr, keys)).toEqual({ text, held });
  });

  it('reads a paste whole, or leaves it for the save to refuse', () => {
    const paste = (tr: typeof pt, s: string) =>
      typeMoney(tr, '1.200,00', s, s.length, 'whole').text;
    expect(paste(pt, '49.90')).toBe('49,90');
    expect(paste(pt, '1.234')).toBe('1.234,00');
    expect(paste(pt, 'R$ 1.234,56')).toBe('1.234,56');
    expect(paste(pt, '1234.5')).toBe('1.234,50');
    expect(paste(usd, 'US$ 50')).toBe('50,00');
    for (const bad of ['12,345', 'muito', '1,234.56', 'US$ 50', '1.23.4', '-50']) {
      expect(paste(pt, bad)).toBe(bad);
      expect(parseMoney(pt, moneyValue(pt, bad))).toEqual({ ok: false });
    }
    expect(paste(usd, 'R$ 50')).toBe('R$ 50');
  });

  it('groups an amount that is too high, tells it apart, and lets it be shortened', () => {
    const high = typeMoney(pt, '', '9999999999999', 13, 'whole').text;
    expect(high).toBe('9.999.999.999.999');
    expect(moneyValue(pt, high)).toBe(high);
    expect(amountMistake(pt, high)).toBe(pt('currency.tooHigh'));
    expect(amountMistake(pt, 'muito')).toBe(pt('sales.invalidValueUseForExample1'));
    expect(typeMoney(pt, high, high.slice(0, -1), 16, 'delete').text).toBe('999.999.999.999');
    expect(typeMoney(pt, high, `${high}1`, 18, 'key').text).toBe(high);
  });

  it('never makes decimals of the mark that groups', () => {
    // a digit typed over "34", then over "234"
    expect(typeMoney(pt, '1.234', '1.25', 4, 'key').text).toBe('125');
    expect(typeMoney(pt, '1.234,00', '1.5', 3, 'key').text).toBe('15');
  });

  it('knows a key from a deletion and from a text put in whole', () => {
    const of = (inputType: string, data: string | null) => changeOf({ inputType, data }, '5', '50');
    expect(of('insertText', '0')).toBe('key');
    expect(of('insertCompositionText', '50')).toBe('key');
    expect(of('insertText', '50')).toBe('whole');
    expect(of('insertFromPaste', null)).toBe('whole');
    expect(of('deleteContentBackward', null)).toBe('delete');
    expect(changeOf({}, '1.234', '7')).toBe('delete');
  });

  it('keeps the cursor after the same digit', () => {
    // 1|234 -> 19|.234, and 1.2|34,00 without its 2 -> 1|34,00
    expect(typeMoney(pt, '1.234', '19.234', 2, 'key')).toEqual({ text: '19.234', caret: 2 });
    expect(typeMoney(pt, '123', '1923', 2, 'key')).toEqual({ text: '1.923', caret: 3 });
    expect(typeMoney(pt, '1.234,00', '1.34,00', 2, 'delete')).toEqual({ text: '134,00', caret: 1 });
    expect(typeMoney(pt, '50,00', '50,x00', 4, 'key')).toEqual({ text: '50,00', caret: 3 });
  });

  it('a complete amount is its own text, so opening a field changes nothing (9)', () => {
    for (const s of ['', '0,00', '50,00', '1.234,56']) expect(moneyValue(pt, s)).toBe(s);
  });
});

describe('the currency on screen (criteria 6, 12)', () => {
  it('shows every currency with its cents, and reads back what it shows', () => {
    expect(plain(moneyLabel(usd, 123450))).toBe('US$ 1.234,50');
    for (const c of CURRENCIES)
      for (const locale of ['pt-BR', 'en'] as const) {
        const tr = translator(locale, c);
        expect(moneyLabel(tr, 123450)).toContain(locale === 'en' ? '1,234.50' : '1.234,50');
        expect(parseMoney(tr, moneyLabel(tr, 123450)), c).toEqual({ ok: true, cents: 123450 });
      }
  });

  it('is the list of the engine, which the api checks', () => {
    const engine = readFileSync('../../packages/bot-engine/src/currency.ts', 'utf8');
    const list = /CURRENCIES = \[([^\]]*)\]/.exec(engine)?.[1]?.match(/[A-Z]{3}/g);
    expect(list).toEqual([...CURRENCIES]);
  });

  it("shows an order in its own currency, one that is not the platform's list too", () => {
    expect(plain(orderMoneyLabel(usd, { currency: 'BRL' }, 5000))).toBe('R$ 50,00');
    expect(plain(orderMoneyLabel(usd, { currency: 'USD' }, 5000))).toBe('US$ 50,00');
    expect(orderMoneyLabel(usd, { currency: 'ZZZ' }, 5000)).toContain('50,00');
  });

  it('goes by the api, then by what the browser saw, then reais', () => {
    expect(pickCurrency('USD', 'EUR')).toBe('USD');
    expect(pickCurrency(undefined, 'EUR')).toBe('EUR');
    expect(pickCurrency(undefined, 'XXX')).toBe('BRL');
  });
});

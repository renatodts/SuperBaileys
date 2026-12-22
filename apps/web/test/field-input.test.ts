import { describe, expect, it } from 'vitest';
import { fieldsToSend, invalidFieldText } from '../lib/field-input';
import { en, pt } from './tr';

// 65-i18n-web criterion 13: the company's own number and amount fields, typed in each language.

const number = { key: 'n', label: 'Seats', type: 'number' } as const;
const money = { key: 'm', label: 'Fee', type: 'money' } as const;
const text = { key: 't', label: 'Note', type: 'text' } as const;
const REFUSED = 'refused';

const sent = (tr: typeof en, f: typeof number | typeof money | typeof text, raw: string) => {
  const r = fieldsToSend(tr, [f], { [f.key]: 'before' }, { [f.key]: raw });
  return r.ok ? r.fields[f.key] : REFUSED;
};

describe('fieldsToSend', () => {
  it.each([
    ['1,234', '1234'],
    ['1,234.56', '1234.56'],
    ['-1.5', '-1.5'],
    ['1.234', '1.234'],
    ['1,5', REFUSED],
    ['1.234,56', REFUSED],
    ['', null],
  ])('reads the number %s in English as %s', (raw, value) => {
    expect(sent(en, number, raw)).toBe(value);
  });

  it.each([
    ['1,234', 1234],
    ['1,234.56', 1234.56],
    ['R$ 1,234.5', 1234.5],
    ['1.234', REFUSED],
    ['1,5', REFUSED],
    ['1.234,56', REFUSED],
    [' ', null],
  ])('reads the amount %s in English as %s', (raw, value) => {
    expect(sent(en, money, raw)).toBe(value);
  });

  it('sends Portuguese and the other types as typed, for the api to read', () => {
    expect(sent(pt, number, '1,5')).toBe('1,5');
    expect(sent(pt, money, '1.234,56')).toBe('1.234,56');
    expect(sent(en, text, '1,5')).toBe('1,5');
  });

  it('sends only what changed, and names the field that is not valid with an example', () => {
    const defs = [number, money];
    const base = { n: '1.5', m: '2.50' };
    expect(fieldsToSend(en, defs, base, { ...base, m: '3' })).toEqual({
      ok: true,
      fields: { m: 3 },
    });
    expect(fieldsToSend(en, defs, base, { ...base, n: '1,5' })).toEqual({
      ok: false,
      text: 'Invalid value in Seats. Use, for example, 1,234.56.',
    });
    expect(invalidFieldText(pt, money)).toBe('Valor inválido em Fee. Use, por exemplo, 1.234,56.');
    expect(invalidFieldText(en, text)).toBe('Invalid value in Note.');
  });
});

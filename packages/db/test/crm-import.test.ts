import { describe, expect, it } from 'vitest';
import {
  decodeCsv,
  detectDelimiter,
  mapColumns,
  parseCsv,
  splitTags,
} from '../src/contacts-csv.js';
import { jidDigits, normalizePhone, phoneVariants } from '../src/phone.js';

describe('normalizePhone (08-crm criterion 33)', () => {
  it.each([
    ['(11) 98765-4321', '5511987654321'],
    ['(011) 98765-4321', '5511987654321'],
    ['55 11 98765-4321', '5511987654321'],
    ['+55 (11) 98765-4321', '5511987654321'],
    ['+351 912 345 678', '351912345678'],
    ['0044 7700 900123', '447700900123'],
    ['12025550123', '5512025550123'],
    ['1133334444', '551133334444'],
  ])('%s → %s', (raw, want) => {
    expect(normalizePhone(raw)).toBe(want);
  });

  it.each(['12345', '', '   ', 'ramal 12', '+12', '999999999999999999'])('rejects %j', (raw) => {
    expect(normalizePhone(raw)).toBeNull();
  });
});

describe('phoneVariants (criterion 34)', () => {
  it('pairs Brazilian mobiles with and without the ninth digit', () => {
    expect(phoneVariants('5511987654321')).toEqual(['5511987654321', '551187654321']);
    expect(phoneVariants('551187654321')).toEqual(['551187654321', '5511987654321']);
  });
  it('leaves landlines and foreign numbers alone', () => {
    expect(phoneVariants('551133334444')).toEqual(['551133334444']);
    expect(phoneVariants('351912345678')).toEqual(['351912345678']);
  });
  it('reads phone digits from a WhatsApp jid only', () => {
    expect(jidDigits('5511987654321@s.whatsapp.net')).toBe('5511987654321');
    expect(jidDigits('123@lid')).toBeNull();
    expect(jidDigits(null)).toBeNull();
  });
});

describe('CSV parsing (criterion 41, door 2)', () => {
  it('detects ; and , and keeps quoted delimiters, quotes and line breaks', () => {
    expect(detectDelimiter('nome;telefone\n')).toBe(';');
    expect(detectDelimiter('nome,telefone\n')).toBe(',');
    const { header, rows } = parseCsv('nome;obs\n"Silva; Ana";"diz ""oi""\nlinha 2"\n\nBia;x\n');
    expect(header).toEqual(['nome', 'obs']);
    expect(rows).toEqual([
      { line: 2, cells: ['Silva; Ana', 'diz "oi"\nlinha 2'] },
      { line: 5, cells: ['Bia', 'x'] },
    ]);
  });

  it('decodes UTF-8 with BOM and falls back to Windows-1252', () => {
    const utf8 = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('nome\nJoão')]);
    expect(decodeCsv(utf8)).toBe('nome\nJoão');
    const cp1252 = new Uint8Array([...new TextEncoder().encode('nome\nJo'), 0xe3, 0x6f]);
    expect(decodeCsv(cp1252)).toBe('nome\nJoão');
  });

  it('flags more rows than the limit', () => {
    const text = `telefone\n${Array.from({ length: 6 }, (_, i) => `1199999000${i}`).join('\n')}`;
    expect(parseCsv(text, 5).tooMany).toBe(true);
    expect(parseCsv(text, 6).tooMany).toBe(false);
  });

  it('splits tags on , and |, trimming and dropping empties', () => {
    expect(splitTags(' VIP | Lead quente,, ')).toEqual(['VIP', 'Lead quente']);
  });
});

describe('mapColumns (criteria 32, 33a; break H2)', () => {
  const fields = [
    { key: 'plano', label: 'Plano' },
    { key: 'telefone_fixo', label: 'Telefone' },
  ];

  it('orders phone columns whatsapp, mobile, then phone, in Portuguese or English', () => {
    const cols = mapColumns(['Telefone', 'Nome', 'Celular', 'WhatsApp'], []);
    expect(cols.name).toBe(1);
    expect(cols.phones).toEqual([3, 2, 0]);
  });

  it('a phone column is the phone even with a field of the same label (33a)', () => {
    const cols = mapColumns(
      ['Nome', 'Telefone', 'Celular', 'Plano', 'Cidade', 'Etiquetas', 'telefone_fixo'],
      fields,
    );
    expect(cols.phones).toEqual([2, 1]);
    expect(cols.fields.get('telefone_fixo')).toBe(6);
    expect(cols.fields.get('plano')).toBe(3);
    expect(cols.tags).toBe(5);
    expect(cols.unknown).toEqual(['Cidade']);
  });

  it('matches headers ignoring case and accents', () => {
    const cols = mapColumns(['NOME', 'telefone', 'Etiquetas'], []);
    expect(cols).toMatchObject({ name: 0, phones: [1], tags: 2 });
  });
});

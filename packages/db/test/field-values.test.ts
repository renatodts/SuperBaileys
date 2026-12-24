// 61-crm-tools S5 and the CSV cells of S2, the pure part.

import { shownText, storedText } from '@superbaileys/bot-engine';
import { describe, expect, it } from 'vitest';
import {
  contactsCsv,
  decodeCsv,
  mapColumns,
  parseCsv,
  plainCell,
  splitTags,
} from '../src/contacts-csv.js';
import { type FieldType, fieldContext, fieldHint, parseFieldValue } from '../src/field-values.js';
import { normalizePhone } from '../src/phone.js';

const parse = (type: FieldType, raw: unknown, options: string[] = [], current?: unknown) => {
  const p = parseFieldValue({ type, options }, raw, 'BRL', current);
  return p.ok ? p.value : 'invalid';
};

describe('parseFieldValue, the new types (criterion 17)', () => {
  it.each<[FieldType, unknown, unknown]>([
    ['email', ' Ana@X.com ', 'ana@x.com'],
    ['email', 'ana@', 'invalid'],
    ['email', 'ana@x', 'invalid'],
    ['email', 'ana@x.com, bia@x.com', 'invalid'],
    ['url', 'loja.com/a', 'https://loja.com/a'],
    ['url', 'http://loja.com', 'http://loja.com'],
    ['url', 'loja.com:8080/a?b=1', 'https://loja.com:8080/a?b=1'],
    ['url', 'javascript:x', 'invalid'],
    ['url', 'javascript://loja.com/%0aalert(1)', 'invalid'],
    ['url', 'data:text/html,x', 'invalid'],
    ['url', 'ftp://loja.com', 'invalid'],
    ['url', 'https://loja.com@evil.com', 'invalid'],
    ['url', 'uma loja.com', 'invalid'],
    ['money', 'R$ 1.234,56', 1234.56],
    ['money', '1234.56', 1234.56],
    ['money', '1.234', 1234],
    ['money', '12,345', 'invalid'],
    ['money', 'muito', 'invalid'],
    ['money', 10.5, 10.5],
    ['money', 10.555, 'invalid'],
    ['boolean', 'SIM', 'Sim'],
    ['boolean', 'não', 'Não'],
    ['boolean', false, 'Não'],
    ['boolean', 'talvez', 'invalid'],
    ['boolean', '', null],
    ['text', ['a'], 'invalid'],
    ['number', true, 'invalid'],
  ])('%s %j -> %j', (type, raw, want) => {
    expect(parse(type, raw)).toEqual(want);
  });

  const cities = ['Campinas, SP', 'Campinas', 'São Paulo', 'Rio'];
  it.each<[unknown, unknown]>([
    ['rio, campinas, sp', ['Campinas, SP', 'Rio']],
    ['Campinas; Rio', ['Campinas', 'Rio']],
    ['Rio | sao paulo\nCampinas', ['Campinas', 'São Paulo', 'Rio']],
    [
      ['Rio', 'Rio', 'Campinas'],
      ['Campinas', 'Rio'],
    ],
    ['Rio, Manaus', 'invalid'],
    [['Manaus'], 'invalid'],
    ['Riode', 'invalid'],
    [' , ', null],
    [[], null],
  ])('several choices %j -> %j', (raw, want) => {
    expect(parse('multiselect', raw, cities)).toEqual(want);
  });

  it('a choice the workspace removed is accepted only where it already is', () => {
    expect(parse('multiselect', ['Rio', 'Manaus'], cities, ['Manaus'])).toEqual(['Rio', 'Manaus']);
    expect(parse('select', 'Manaus', cities, 'Manaus')).toBe('Manaus');
    expect(parse('select', 'Manaus', cities)).toBe('invalid');
  });

  it('the types that existed read as before (19)', () => {
    expect(parse('number', '1,5')).toBe(1.5);
    expect(parse('number', '1.234,5')).toBe('invalid');
    expect(parse('date', '2026-02-30')).toBe('invalid');
    expect(parse('select', 'rio', cities)).toBe('invalid');
    expect(parse('text', 12)).toBe('invalid');
  });

  it('an answer in a flow goes through the same rules, and money fields are known (18)', () => {
    const ctx = fieldContext(
      [
        { key: 'renda', type: 'money', options: [] },
        { key: 'cidades', type: 'multiselect', options: cities },
      ],
      'USD',
    );
    // 103-platform-currency criterion 10
    expect(ctx.parseField('renda', 'US$ 50')).toEqual({ ok: true, value: 50 });
    expect(ctx.parseField('renda', 'R$ 50')).toEqual({ ok: false });
    expect(ctx.moneyFields?.has('renda')).toBe(true);
    expect(ctx.parseField('cidades', 'rio')).toEqual({ ok: true, value: ['Rio'] });
    expect(ctx.parseField('outro', 'x')).toBe('missing');
  });

  it('the AI is told the options and the formats (20)', () => {
    expect(fieldHint({ type: 'text', options: [] }, 'BRL')).toBe('');
    expect(fieldHint({ type: 'select', options: ['Ouro', 'Prata'] }, 'BRL')).toContain(
      '"Ouro", "Prata"',
    );
    expect(fieldHint({ type: 'multiselect', options: ['A'] }, 'BRL')).toContain(
      'troca a lista inteira',
    );
    expect(fieldHint({ type: 'money', options: [] }, 'USD')).toContain('dólares americanos');
  });
});

describe('a value as text (criterion 18)', () => {
  it('stored for HTTP and the AI, shown for people', () => {
    expect([storedText(1234.5), shownText(1234.5), shownText(1234.5, 'BRL')]).toEqual([
      '1234.5',
      '1234.5',
      'R$ 1.234,50',
    ]);
    expect([storedText('2026-02-28'), shownText('2026-02-28')]).toEqual([
      '2026-02-28',
      '28/02/2026',
    ]);
    expect([storedText(['A', 'B, C']), shownText(['A', 'B, C'])]).toEqual(['A | B, C', 'A, B, C']);
    expect([storedText(null), shownText(undefined)]).toEqual(['', '']);
  });

  it('the stored form of several choices reads back as the same ones', () => {
    const options = ['A', 'B', 'A, B', 'A | B', '"x"'];
    for (const pick of [['A', 'B'], ['A, B'], ['A | B'], ['A', 'B', 'A | B'], ['"x"']]) {
      expect(parse('multiselect', storedText(pick), options)).toEqual(pick);
    }
  });
});

describe('the exported file reads back (criteria 10, 11)', () => {
  const fields = [
    { key: 'cel2', label: 'Celular' },
    { key: 'plano', label: 'Plano' },
    { key: 'plano_b', label: 'plano' },
    { key: 'renda', label: '=Renda' },
    { key: 'cidades', label: 'Cidades' },
  ];
  const row = {
    name: '=1+1; "x"\nfim',
    phone: '351912345678',
    tags: ['SP, capital', 'a|b', '"q"', 'VIP'],
    fields: { cel2: '-1', plano: "'=y", renda: 1234.5, cidades: ['A', 'B, C'] },
  };
  const text = decodeCsv(new TextEncoder().encode(contactsCsv([row], fields)));
  const { header, rows } = parseCsv(text);
  const cols = mapColumns(header, fields);
  const cell = (col: number | null | undefined) => plainCell(rows[0]?.cells[col ?? -1] ?? '');

  it('opens with BOM and `;`, and no cell runs as a formula', () => {
    const file = contactsCsv([row], fields);
    expect(file.startsWith('\uFEFFNome;Telefone;Etiquetas;')).toBe(true);
    for (const c of [...header, ...(rows[0]?.cells ?? [])]) {
      if (c.startsWith('+351')) continue;
      expect(c).not.toMatch(/^[=+@-]/);
    }
  });

  it('gives back name, phone, tags and values, each in its own field', () => {
    expect(cols.unknown).toEqual([]);
    expect(cell(cols.name)).toBe(row.name);
    expect(normalizePhone(cell(cols.phones[0]))).toBe(row.phone);
    expect(cols.phones).toHaveLength(1);
    expect(splitTags(cell(cols.tags))).toEqual(row.tags);
    expect(cell(cols.fields.get('cel2'))).toBe('-1');
    expect(cell(cols.fields.get('plano'))).toBe("'=y");
    expect(cell(cols.fields.get('renda'))).toBe('1234,5');
    expect(parse('multiselect', cell(cols.fields.get('cidades')), ['A', 'B, C'])).toEqual([
      'A',
      'B, C',
    ]);
  });

  it('phones keep every digit in a spreadsheet and in the import', () => {
    for (const phone of ['5511987654321', '551133334444', '14155552671', '351912345678']) {
      const out = parseCsv(contactsCsv([{ ...row, phone }], [])).rows[0]?.cells[1] ?? '';
      expect(out).toContain(' ');
      expect(normalizePhone(out)).toBe(phone);
    }
  });

  it('a tag cell written by hand splits as before', () => {
    expect(splitTags(' VIP | Lead "quente",, ')).toEqual(['VIP', 'Lead "quente"']);
  });
});

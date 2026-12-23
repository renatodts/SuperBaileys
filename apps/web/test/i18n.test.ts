import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { crmErrorText, lostText } from '../lib/crm';
import { dateText, dateTimeText, monthLabel, storedDayText, timeText } from '../lib/dates';
import { messageOf } from '../lib/i18n';
import { en as EN } from '../lib/i18n/en';
import { fromAcceptLanguage, localeCookie, pickLocale } from '../lib/i18n/locale';
import { formatMessage, placeholders } from '../lib/i18n/message';
import { numberInput, numberToSend, plainNumber, wholeNumber } from '../lib/i18n/numbers';
import { pt as PT } from '../lib/i18n/pt';
import { moneyLabel } from '../lib/money';
import { proposalLines, proposalText } from '../lib/proposal';
import {
  addressExample,
  builderReply,
  fieldName,
  previewLine,
  simulatedResult,
  skippedReason,
  toolName,
  toolReason,
  yesNoText,
} from '../lib/server-text';
import { en, pt } from './tr';

// 65-i18n-web: the panel in English and Portuguese.

const areas = Object.keys(EN) as (keyof typeof EN)[];
const WEB = join(__dirname, '..');

function source(dir: string): string {
  return readdirSync(dir, { withFileTypes: true })
    .map((e) => {
      const p = join(dir, e.name);
      if (e.isDirectory()) return /i18n$/.test(p) ? '' : source(p);
      return /\.tsx?$/.test(e.name) ? readFileSync(p, 'utf8') : '';
    })
    .join('\n');
}
const code = source(join(WEB, 'app')) + source(join(WEB, 'lib'));

describe('the language of a page', () => {
  it.each([
    ['pt-PT,pt;q=0.9,en;q=0.8', 'pt-BR'],
    ['en-US,en;q=0.9,pt;q=0.8', 'en'],
    ['fr,pt;q=0.5', 'pt-BR'],
    ['pt;q=0,en', 'en'],
    ['es', 'en'],
    ['*', 'en'],
    ['', 'en'],
    [';;q=x,,', 'en'],
    ['en;q=0.4, PT-br;q=0.5', 'pt-BR'],
  ])('reads "%s" as %s (criterion 2)', (header, locale) => {
    expect(fromAcceptLanguage(header)).toBe(locale);
  });

  it('is the saved one, then the browser cookie when signed out, then the header (1, 4, 6)', () => {
    const acceptLanguage = 'pt-BR';
    expect(pickLocale({ saved: 'en', cookie: 'pt-BR', acceptLanguage })).toBe('en');
    // signed in with nothing saved: what somebody else picked in this browser does not count
    expect(pickLocale({ saved: null, cookie: 'en', acceptLanguage })).toBe('pt-BR');
    expect(pickLocale({ saved: undefined, cookie: 'en', acceptLanguage })).toBe('en');
    expect(pickLocale({ saved: undefined, cookie: 'fr', acceptLanguage })).toBe('pt-BR');
    expect(localeCookie('en')).toMatch(/^sb_lang=en; .*Max-Age=31536000/);
    expect(localeCookie(null)).toMatch(/^sb_lang=; .*Max-Age=0/);
  });
});

describe('the catalogs (criterion 7)', () => {
  it('have the same keys and the same values in each text', () => {
    expect(Object.keys(PT).sort()).toEqual([...areas].sort());
    for (const a of areas) {
      const pts = PT[a] as Record<string, string>;
      const ens = EN[a] as Record<string, string>;
      expect(Object.keys(pts).sort(), a).toEqual(Object.keys(ens).sort());
      for (const [k, text] of Object.entries(ens)) {
        expect(text.trim(), `${a}.${k}`).not.toBe('');
        expect((pts[k] as string).trim(), `${a}.${k}`).not.toBe('');
        expect(placeholders(pts[k] as string), `${a}.${k}`).toEqual(placeholders(text));
      }
    }
  });

  it('have no text that no screen uses', () => {
    const used = new Set([...code.matchAll(/'(\w+\.\w+)'/g)].map((m) => m[1]));
    const unused = areas
      .filter((a) => a !== 'proposal')
      .flatMap((a) => Object.keys(EN[a]).map((k) => `${a}.${k}`))
      .filter((k) => !used.has(k));
    expect(unused).toEqual([]);
  });

  it('name every line the bot builder can send, and no other', () => {
    const engine = readFileSync(join(WEB, '../../packages/bot-engine/src/builder.ts'), 'utf8');
    const preview = engine.slice(engine.indexOf('export type PreviewText'));
    const codes = [
      ...[...preview.matchAll(/code: '(\w+)'/g)].map((m) => m[1]),
      ...[...preview.matchAll(/\b(?:line|warn|row|diff)\(\s*'(\w+)'/g)].map((m) => m[1]),
      ...[...preview.matchAll(/field: '(\w+)'/g)].map((m) => m[1]),
      ...[...preview.matchAll(/\? '(\w+)' : '(\w+)', \{/g)].flatMap((m) => [m[1], m[2]]),
      ...[...engine.matchAll(/\{ code: '(gone|otherConnection|pickOwner|pickCloseOn)' \}/g)].map(
        (m) => m[1],
      ),
      ...['day0', 'day1', 'day2', 'day3', 'day4', 'day5', 'day6', 'droppedFrom'],
    ];
    expect([...new Set(codes)].sort()).toEqual(Object.keys(EN.proposal).sort());
  });
});

describe('a message', () => {
  it('takes values and counts, and keeps what a bot text writes in double braces', () => {
    const m = '{n, plural, one {# contact} other {# contacts}} in {place}';
    expect(formatMessage(m, { n: 1, place: 'x' })).toBe('1 contact in x');
    expect(formatMessage(m, { n: 0, place: '{n}' })).toBe('0 contacts in {n}');
    expect(formatMessage('Hi {{nome}}, {who}', { who: 'Ana' })).toBe('Hi {{nome}}, Ana');
    expect(formatMessage('a{x}b', { x: null })).toBe('ab');
  });
});

describe('dates and amounts', () => {
  const at = new Date(2027, 1, 28, 14, 30);
  it('follow the language (criteria 11, 12)', () => {
    expect([dateText(pt, at), dateText(en, at)]).toEqual(['28/02/2027', 'Feb 28, 2027']);
    expect([timeText(pt, at), timeText(en, at)]).toEqual(['14:30', '2:30 PM']);
    expect([dateTimeText(pt, at), dateTimeText(en, at)]).toEqual([
      '28/02/2027, 14:30',
      'Feb 28, 2027, 2:30 PM',
    ]);
    expect([storedDayText(pt, '2027-02-28'), storedDayText(en, '2027-02-28')]).toEqual([
      '28/02/2027',
      'Feb 28, 2027',
    ]);
    expect(storedDayText(en, 'Yesterday')).toBe('Yesterday');
    expect([monthLabel(pt, '2027-02'), monthLabel(en, '2027-02')]).toEqual([
      'fevereiro de 2027',
      'February 2027',
    ]);
    expect([moneyLabel(pt, 123456), moneyLabel(en, 123456)]).toEqual(['R$ 1.234,56', 'R$1,234.56']);
  });

  it('are read in the language shown, and refused in the other (criterion 13)', () => {
    expect(plainNumber('1,234.56', 'en')).toBe('1234.56');
    expect(plainNumber('1,234', 'en')).toBe('1234');
    expect(plainNumber('1.5', 'en')).toBe('1.5');
    expect(plainNumber('1.234,56', 'en')).toBeNull();
    expect(plainNumber('1,5', 'en')).toBeNull();
    expect(plainNumber('1.234,56', 'pt-BR')).toBe('1234.56');
    expect(plainNumber('1,5', 'pt-BR')).toBe('1.5');
    expect(plainNumber('1,234.56', 'pt-BR')).toBeNull();
    expect(numberToSend('1,234', 'en')).toBe('1234');
    expect(numberToSend('1,5', 'en')).toBeNull();
    expect(numberToSend('', 'en')).toBe('');
    expect([wholeNumber('2,000,000', 'en'), wholeNumber('2.000.000', 'pt-BR')]).toEqual([
      2_000_000, 2_000_000,
    ]);
    expect(wholeNumber('2.000.000', 'en')).toBeUndefined();
  });

  it.each([0.1, 1234.5, -3, 1e21, 0.0000001])('%s keeps its value when nothing changes', (n) => {
    expect(Number(plainNumber(numberInput(n, 'en'), 'en') ?? n)).toBe(n);
    expect(Number(plainNumber(numberInput(n, 'pt-BR'), 'pt-BR') ?? n)).toBe(n);
  });
});

describe('texts of the api (criterion 10)', () => {
  it('are said by their code, and an unknown one as it came', () => {
    expect(toolName(en, { id: 'create_deal', label: 'x' })).toBe('Create deal');
    expect(toolName(en, { id: 'mcp_1', label: 'MCP Stock: find' })).toBe('MCP Stock: find');
    expect(toolReason(en, { reason: 'x', reasonCode: 'hidden' })).toBe(
      'Hidden by the organization',
    );
    expect(toolReason(en, { reason: 'x', reasonCode: 'toString' })).toBe('x');
    expect(builderReply(en, { reply: 'x', replyCode: 'ready' })).toBe('The proposal is ready.');
    expect(builderReply(en, { reply: 'Qual tom?' })).toBe('Qual tom?');
    expect(skippedReason(en, { line: 3, reason: 'x', code: 'repeated', first: 2 })).toBe(
      'repeated phone (row 2)',
    );
    expect(crmErrorText(en, 'made_up')).toBe(messageOf('en', 'common.couldntFinishTryAgain'));
    expect(addressExample(en, 'https://a/<ID da conta>/v1')).toBe('https://a/<ACCOUNT ID>/v1');
  });

  it('say what a simulated tool would do', () => {
    const args = { title: 'Pedido', value: '10' };
    expect(simulatedResult(en, { name: 'create_deal', args, result: 'x' })).toBe(
      'nothing was saved (a real conversation would create the deal Pedido (R$10.00))',
    );
    expect(simulatedResult(en, { name: 'mcp_1', result: 'x' })).toContain('nothing was run');
  });

  it('show a stored text in the language, and keep the stored value (criterion 9a)', () => {
    expect([yesNoText(en, 'Sim'), yesNoText(en, 'Não'), yesNoText(en, 'x')]).toEqual([
      'Yes',
      'No',
      'x',
    ]);
    expect([fieldName(en, 'Telefone'), fieldName(en, 'Plano')]).toEqual(['Phone', 'Plano']);
    expect(lostText(en, { field: 'Telefone', value: '5511987654321' })).toBe(
      'Phone: +55 11 98765-4321',
    );
    expect(previewLine(en, '[Imagem] Olha')).toBe('[Image] Olha');
    expect(previewLine(en, '[Áudio 0:12]')).toBe('[Audio 0:12]');
    expect(previewLine(en, '[Áudio]')).toBe('[Audio]');
    expect(previewLine(en, '[Imagens]')).toBe('[Imagens]');
    expect(previewLine(pt, '[Áudio 0:12]')).toBe('[Áudio 0:12]');
    expect(previewLine(en, 'Bom dia')).toBe('Bom dia');
  });

  it('say what the builder proposes, a line at a time', () => {
    const lines = [
      'Qual o pedido?',
      { code: 'savesTo', values: { where: { code: 'name' } }, next: 'fim' },
    ];
    expect(proposalLines(en, lines)).toBe('Qual o pedido?\nSaved in: Name → fim');
    expect(proposalLines(pt, lines)).toBe('Qual o pedido?\nGuarda em: Nome → fim');
    const hours = [
      { code: 'dayHours', values: { day: { code: 'day1' }, time: '08:00-12:00' } },
      { code: 'dayHours', values: { day: { code: 'day1' }, time: '13:00-18:00' } },
    ];
    expect(proposalText(en, { code: 'outsideHours', values: { hours } })).toBe(
      'Outside working hours (Mon 08:00-12:00, Mon 13:00-18:00)',
    );
    expect(proposalText(en, { code: 'tool', values: { id: 'calculator' } })).toBe('Calculator');
    expect(proposalText(en, { code: 'fromTheFuture', values: { a: 'x' } })).toBe('x');
  });
});

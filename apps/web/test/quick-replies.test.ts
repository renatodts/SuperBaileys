import { describe, expect, it } from 'vitest';
import {
  fillReply,
  insertReply,
  type QuickReply,
  quickOptions,
  quickQuery,
  replyVariables,
  slashSend,
} from '../lib/quick-replies';
import { missingIn } from '../lib/variables';
import { inUse, typingText, viewersText } from '../lib/viewing';
import { pt } from './tr';

// 57-inbox-replies: the rules behind the `/` list, the names in a reply and who is viewing.

const reply = (shortcut: string, text = 'x'): QuickReply => ({
  id: shortcut,
  workspaceId: 'c',
  shortcut,
  text,
});

describe('quick replies (criteria 6-8)', () => {
  it('opens only while the whole message is a slash word', () => {
    expect(quickQuery('/')).toBe('');
    expect(quickQuery('/oi')).toBe('oi');
    for (const t of ['', 'oi /x', '/oi tudo', '/oi\n', 'https://x', '/a/b']) {
      expect(quickQuery(t)).toBeNull();
    }
  });

  it('lists what starts with it first, then what has it, 8 at most, ignoring case and accents', () => {
    const list = [
      reply('entrega', 'Olá, enviamos hoje'),
      reply('ola'),
      reply('horario', 'Abrimos às 8h'),
      reply('volta', 'Até logo'),
    ];
    expect(quickOptions(list, 'OL').map((r) => r.shortcut)).toEqual(['ola', 'entrega', 'volta']);
    expect(quickOptions(list, 'zzz')).toEqual([]);
    const many = Array.from({ length: 20 }, (_, i) => reply(`r${i}`));
    expect(quickOptions(many, '')).toHaveLength(8);
  });

  it('fills the names and drops an empty one with its comma', () => {
    const names = { contact: 'Lia', attendant: 'Ana' };
    expect(fillReply('Olá, {{nome}}! Aqui é {{ atendente }}. {{cpf}}', names)).toBe(
      'Olá, Lia! Aqui é Ana. {{cpf}}',
    );
    expect(fillReply('Olá, {{nome}}!', { ...names, contact: null })).toBe('Olá!');
    expect(fillReply('{{nome}}', { ...names, contact: '$& $1' })).toBe('$& $1');
  });

  it('offers and accepts only the variables it fills (113 criteria 2, 3)', () => {
    const { choices, known } = replyVariables(pt);
    const text = `${choices.map((c) => `{{${c.name}}}`).join('')}{{cpf}}`;
    expect(missingIn(text, known as Set<string>)).toEqual(['{{cpf}}']);
    expect(fillReply(text, { contact: 'Lia', attendant: 'Ana' })).toBe('LiaAna{{cpf}}');
  });

  it('replaces the slash word, or keeps what was typed when opened from the button', () => {
    expect(insertReply('/oi', null, 'Olá!')).toEqual({ text: 'Olá!', caret: 4 });
    expect(insertReply('Bom dia', 7, 'Olá!')).toEqual({ text: 'Bom dia Olá!', caret: 12 });
    expect(insertReply('um dois', 2, 'X')).toEqual({ text: 'um X dois', caret: 4 });
    expect(insertReply('a'.repeat(4000), 4000, 'b'.repeat(200))).toBeNull();
    expect(insertReply('/oi', null, 'b'.repeat(4097))).toBeNull();
  });

  it('never sends a slash word while the list is not loaded', () => {
    expect(slashSend({ query: 'oi', loaded: false, options: 0 })).toBe('wait');
    expect(slashSend({ query: 'oi', loaded: true, options: 1 })).toBe('pick');
    expect(slashSend({ query: 'oi', loaded: true, options: 0 })).toBe('send');
    expect(slashSend({ query: null, loaded: false, options: 0 })).toBe('send');
  });
});

describe('viewing and typing (criteria 15, 19, 25)', () => {
  it('names one, two and more people', () => {
    expect(viewersText(pt, [])).toBeNull();
    expect(viewersText(pt, ['Ana'])).toBe('Ana está vendo');
    expect(viewersText(pt, ['Ana', 'Bruno'])).toBe('Ana e Bruno estão vendo');
    expect(viewersText(pt, ['Ana', 'Bruno', 'Caio', 'Duda'])).toBe(
      'Ana, Bruno e mais 2 estão vendo',
    );
  });
  it('says what the customer does, and nothing when paused', () => {
    expect([
      typingText(pt, 'composing'),
      typingText(pt, 'recording'),
      typingText(pt, 'paused'),
    ]).toEqual(['digitando…', 'gravando áudio…', null]);
  });
  it('counts a page as used only when visible and touched in the last 5 min', () => {
    const now = 10_000_000;
    expect(inUse({ visible: true, lastUsedAt: now - 299_000, now })).toBe(true);
    expect(inUse({ visible: true, lastUsedAt: now - 300_000, now })).toBe(false);
    expect(inUse({ visible: false, lastUsedAt: now, now })).toBe(false);
  });
});

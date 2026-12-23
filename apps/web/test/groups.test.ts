import { describe, expect, it } from 'vitest';
import {
  adminsOnlyText,
  encodeMentions,
  groupBlock,
  insertMention,
  leftGroupText,
  mentionOptions,
  mentionQuery,
  mentionSegments,
  participantsLabel,
} from '../lib/groups';
import type { GroupPanel } from '../lib/types';
import { pt } from './tr';

// 24-wa-groups criteria 16, 17, 19, 20: presentation rules of groups in the inbox.

const people: GroupPanel['participants'] = [
  {
    jid: '111111111111111@lid',
    name: 'Ana Souza',
    phone: '+55 11 98888-7777',
    admin: 'admin',
    contactId: null,
  },
  {
    jid: '5511977776666@s.whatsapp.net',
    name: 'Bia',
    phone: null,
    admin: 'member',
    contactId: null,
  },
  { jid: '333@lid', name: 'José', phone: null, admin: 'member', contactId: null },
];

const group = (over: Partial<NonNullable<Parameters<typeof groupBlock>[1]>> = {}) => ({
  id: 'g',
  subject: 'Clientes',
  size: 3,
  leftAt: null,
  announce: false,
  selfAdmin: false,
  ...over,
});

describe('groupBlock (criteria 20, 34)', () => {
  it('blocks replies only when the number left or only admins may send', () => {
    expect(groupBlock(pt, null)).toBeNull();
    expect(groupBlock(pt, group())).toBeNull();
    expect(groupBlock(pt, group({ leftAt: '2026-12-21T00:00:00Z' }))).toBe(leftGroupText(pt));
    expect(groupBlock(pt, group({ announce: true }))).toBe(adminsOnlyText(pt));
    expect(groupBlock(pt, group({ announce: true, selfAdmin: true }))).toBeNull();
  });
});

describe('mentions in the composer (criterion 17)', () => {
  it('finds the @word at the caret, not inside an e-mail', () => {
    expect(mentionQuery('oi @an', 6)).toEqual({ start: 3, query: 'an' });
    expect(mentionQuery('@', 1)).toEqual({ start: 0, query: '' });
    expect(mentionQuery('ana@x', 5)).toBeNull();
    expect(mentionQuery('oi @ana tudo', 12)).toBeNull();
  });

  it('lists Todos first, then matches by name without accents or by digits', () => {
    expect(mentionOptions(pt, people, '').map((o) => o.label)).toEqual([
      'Todos',
      'Ana Souza',
      'Bia',
      'José',
    ]);
    expect(mentionOptions(pt, people, 'jose').map((o) => o.label)).toEqual(['José']);
    expect(mentionOptions(pt, people, 'tod').map((o) => o.label)).toEqual(['Todos']);
    expect(mentionOptions(pt, people, '9777').map((o) => o.label)).toEqual(['Bia']);
    expect(mentionOptions(pt, people, '', 2)).toHaveLength(2);
  });

  it('inserting replaces the typed query and moves the caret after a space', () => {
    const at = { start: 3, query: 'an' };
    const person = mentionOptions(pt, people, 'an')[0];
    if (!person) throw new Error('no option');
    expect(insertMention('oi @an!', at, person)).toEqual({
      text: 'oi @Ana Souza !',
      caret: 14,
      token: '@Ana Souza',
    });
    expect(insertMention('@', { start: 0, query: '' }, { kind: 'all', label: 'Todos' })).toEqual({
      text: '@todos ',
      caret: 7,
      token: '@todos',
    });
  });

  it('encodes picked mentions still in the text; @todos only when Todos was picked', () => {
    expect(
      encodeMentions('@Ana Souza e @Ana e @todos', [
        { token: '@Ana', jid: '999@lid' },
        { token: '@Ana Souza', jid: '111111111111111@lid' },
        { token: '@todos', jid: null },
        { token: '@Bia', jid: '5511977776666@s.whatsapp.net' },
      ]),
    ).toEqual({
      text: '@111111111111111 e @999 e @todos',
      mentions: ['111111111111111@lid', '999@lid'],
      mentionAll: true,
    });
    // review F2: a picked token is a whole word only
    expect(
      encodeMentions('@Ana confere com @Anabela?', [{ token: '@Ana', jid: '111@lid' }]),
    ).toEqual({ text: '@111 confere com @Anabela?', mentions: ['111@lid'], mentionAll: false });
    // review F3: two people with the same name stay two mentions, in the order picked
    expect(
      encodeMentions('@Ana e @Ana', [
        { token: '@Ana', jid: '111@lid' },
        { token: '@Ana', jid: '222@lid' },
      ]),
    ).toEqual({ text: '@111 e @222', mentions: ['111@lid', '222@lid'], mentionAll: false });
    expect(encodeMentions('e-mail x@Ana.', [{ token: '@Ana', jid: '111@lid' }]).mentions).toEqual(
      [],
    );
    expect(encodeMentions('@todos sem escolher', [])).toEqual({
      text: '@todos sem escolher',
      mentions: [],
      mentionAll: false,
    });
  });
});

describe('mentions in a message (criterion 16) and the header (criterion 19)', () => {
  it('shows each mentioned user as a chip with the name; other @digits stay text', () => {
    expect(
      mentionSegments('oi @111 e @222', [{ jid: '111@lid', user: '111', name: 'Ana' }]),
    ).toEqual([
      { kind: 'text', text: 'oi ' },
      { kind: 'mention', text: '@Ana', jid: '111@lid' },
      { kind: 'text', text: ' e @222' },
    ]);
    expect(mentionSegments('sem nada', [])).toEqual([{ kind: 'text', text: 'sem nada' }]);
  });

  // The same cases as `mentionsAsNames` in packages/db/test/mention-preview.test.ts, which writes
  // the chat list preview: the chips and the preview follow one token rule (44-mention-preview).
  it.each([
    ['oi @111 e @222', ['111@lid'], 'oi @Participante e @222'],
    ['@10000000000001 blz?', ['10000000000001@lid'], '@+55 11 9000-0001 blz?'],
    ['ligue 10000000000001', ['10000000000001@lid'], 'ligue 10000000000001'],
    ['@1000000000000199 não', ['10000000000001@lid'], '@1000000000000199 não'],
    ['a@10000000000001', ['10000000000001@lid'], 'a@+55 11 9000-0001'],
    ['@todos reunião', ['111111111111111@lid'], '@todos reunião'],
  ])('renders %s as the preview does', (text, jids, expected) => {
    const names: Record<string, string> = { '10000000000001@lid': '+55 11 9000-0001' };
    const mentions = jids.map((jid) => ({
      jid,
      user: jid.split('@')[0] ?? jid,
      name: names[jid] ?? 'Participante',
    }));
    expect(
      mentionSegments(text, mentions)
        .map((seg) => seg.text)
        .join(''),
    ).toBe(expected);
  });

  it('counts participants', () => {
    expect(participantsLabel(pt, null)).toBe('Grupo');
    expect(participantsLabel(pt, 1)).toBe('1 participante');
    expect(participantsLabel(pt, 12)).toBe('12 participantes');
  });
});

describe('group bot form (25-group-bots criterion 31)', () => {
  it('parses keywords and names the flow for members without the right', async () => {
    const { parseKeywords, groupBotLine } = await import('../lib/groups');
    expect(parseKeywords(' preço,  horário  de hoje ,, ')).toEqual(['preço', 'horário de hoje']);
    expect(parseKeywords('')).toEqual([]);
    expect(groupBotLine(pt, { agentName: 'Atende' })).toBe('Responde neste grupo: Atende');
    expect(groupBotLine(pt, { agentName: null })).toBe('Nenhum bot neste grupo');
  });
});

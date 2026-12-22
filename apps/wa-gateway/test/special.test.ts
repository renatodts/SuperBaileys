import { createHash, randomBytes } from 'node:crypto';
import { SPECIAL_TEXT_MAX, waInboundSchema } from '@superbaileys/shared';
import { messageSecretCrypto, proto, type WAMessage } from 'baileys';
import { describe, expect, it } from 'vitest';
import { toInbound, toPollVote, toUpdates } from '../src/normalize.js';
import { readPollVote } from '../src/socket.js';
import { codeOfUrl, phonesOfVcard } from '../src/special.js';

const ctx = {
  numberId: '0b9e9a2e-9f43-4b7e-8d64-2f8b1f0c9a11',
  agencyId: '1b9e9a2e-9f43-4b7e-8d64-2f8b1f0c9a11',
  companyId: '2b9e9a2e-9f43-4b7e-8d64-2f8b1f0c9a11',
};
const now = new Date('2026-12-22T12:00:00Z');
const jid = '5511888887777@s.whatsapp.net';
const msg = (message: proto.IMessage | null, extra: Partial<WAMessage> = {}): WAMessage =>
  ({
    key: { id: 'M1', remoteJid: jid, fromMe: false },
    message,
    messageTimestamp: 1_800_000_000,
    ...extra,
  }) as WAMessage;
/** As the worker reads it: through the contract. */
const read = (message: proto.IMessage | null, extra: Partial<WAMessage> = {}) => {
  const e = toInbound(ctx, msg(message, extra), 'notify', now);
  return e && waInboundSchema.parse(e);
};
const button = (name: string, params: object) => ({
  name,
  buttonParamsJson: JSON.stringify(params),
});

describe('menus (62-special-messages criteria 1-3)', () => {
  it('buttons, list and template', () => {
    expect(
      read({
        buttonsMessage: {
          contentText: 'Como ajudar?',
          footerText: 'Loja',
          buttons: [{ buttonText: { displayText: 'Vendas' } }, { buttonText: { displayText: '' } }],
          contextInfo: { stanzaId: 'Q1' },
        },
      }),
    ).toMatchObject({
      kind: 'text',
      text: 'Como ajudar?\nLoja\n- Vendas',
      quotedId: 'Q1',
      special: { type: 'menu', body: 'Como ajudar?', actions: [{ type: 'reply', text: 'Vendas' }] },
    });
    expect(
      read({
        listMessage: {
          title: 'Menu',
          description: 'Escolha',
          buttonText: 'Ver opções',
          sections: [
            { title: 'Setores', rows: [{ title: 'Suporte', description: 'Técnico', rowId: '1' }] },
          ],
        },
      }),
    ).toMatchObject({
      text: 'Menu\nEscolha\nSetores:\n- Suporte (Técnico)',
      special: {
        menuLabel: 'Ver opções',
        sections: [{ title: 'Setores', rows: [{ title: 'Suporte', description: 'Técnico' }] }],
      },
    });
    expect(
      read({
        templateMessage: {
          hydratedTemplate: {
            hydratedContentText: 'Pedido enviado',
            hydratedButtons: [
              { index: 1, callButton: { displayText: 'Ligar', phoneNumber: '+5511' } },
              { index: 0, urlButton: { displayText: 'Rastrear', url: 'https://loja.com/1' } },
            ],
          },
        },
      }),
    ).toMatchObject({
      text: 'Pedido enviado\n- Rastrear: https://loja.com/1\n- Ligar: +5511',
      special: { actions: [{ type: 'url' }, { type: 'call' }] },
    });
  });

  it('interactive: native flow buttons, select, Pix and a carousel; a menu with a picture', () => {
    const e = read({
      viewOnceMessage: {
        message: {
          interactiveMessage: {
            header: {
              title: 'Oferta',
              imageMessage: { directPath: '/x', mediaKey: Buffer.from('k'), mimetype: 'image/png' },
            },
            body: { text: 'Pague' },
            nativeFlowMessage: {
              buttons: [
                button('cta_copy', { display_text: 'Copiar cupom', copy_code: 'NATAL' }),
                button('single_select', {
                  title: 'Abrir',
                  sections: [{ rows: [{ title: 'Um' }] }, 'lixo'],
                }),
                button('payment_info', {
                  payment_settings: [
                    { type: 'pix_static_code', pix_static_code: { key: 'a@b.com' } },
                  ],
                }),
                { name: 'cta_url', buttonParamsJson: '{broken' },
              ],
            },
          },
        },
      },
    });
    expect(e).toMatchObject({
      kind: 'image',
      media: { directPath: '/x' },
      special: {
        menuLabel: 'Abrir',
        actions: [
          { type: 'copy', text: 'Copiar cupom', value: 'NATAL' },
          { type: 'copy', text: 'Chave Pix', value: 'a@b.com' },
        ],
        sections: [{ rows: [{ title: 'Um' }] }],
      },
    });
    expect(e?.text).toBeUndefined();
    expect(e?.caption).toContain('- Copiar cupom: NATAL');
    expect(
      read({
        interactiveMessage: {
          body: { text: 'Veja' },
          carouselMessage: {
            cards: [
              {
                body: { text: 'Tênis' },
                nativeFlowMessage: { buttons: [button('quick_reply', { display_text: 'Quero' })] },
              },
            ],
          },
        },
      }),
    ).toMatchObject({
      text: 'Veja\nTênis\n- Quero',
      special: { cards: [{ body: 'Tênis', actions: [{ type: 'reply', text: 'Quero' }] }] },
    });
  });

  it('reads the code of a "copy code" address, and leaves other addresses alone', () => {
    expect(codeOfUrl('https://www.whatsapp.com/otp/code/?otp_type=COPY_CODE&code=otp123456')).toBe(
      '123456',
    );
    expect(codeOfUrl('https://evil.com/otp/code/?code=otp1')).toBeNull();
    expect(codeOfUrl('nope')).toBeNull();
  });
});

describe('answers to a menu (criterion 4)', () => {
  it('stores the chosen title alone', () => {
    expect(
      read({ buttonsResponseMessage: { selectedDisplayText: 'Vendas', selectedButtonId: '1' } }),
    ).toMatchObject({ kind: 'text', text: 'Vendas' });
    expect(read({ templateButtonReplyMessage: { selectedDisplayText: 'Sim' } })).toMatchObject({
      text: 'Sim',
    });
    expect(
      read({
        listResponseMessage: {
          title: 'Suporte',
          description: 'Técnico',
          contextInfo: { stanzaId: 'Q2' },
        },
      }),
    ).toMatchObject({
      text: 'Suporte',
      quotedId: 'Q2',
      special: { type: 'choice', description: 'Técnico' },
    });
    expect(read({ interactiveResponseMessage: { body: { text: 'Quero' } } })).toMatchObject({
      kind: 'text',
      text: 'Quero',
    });
  });
});

describe('phone only (criterion 5)', () => {
  const stub = proto.WebMessageInfo.StubType.CIPHERTEXT;
  it('a masked template, a placeholder and a restricted stub keep no content', () => {
    const masked = read({
      templateMessage: {
        hydratedFourRowTemplate: { maskLinkedDevices: true, hydratedContentText: 'Código 123' },
      },
    });
    expect(masked).toMatchObject({ kind: 'other', special: { type: 'phone_only' } });
    expect(JSON.stringify(masked)).not.toContain('123"');
    expect(read({ placeholderMessage: { type: 0 } })?.special).toEqual({ type: 'phone_only' });
    expect(
      read(null, { messageStubType: stub, messageStubParameters: ['Message absent', 'hosted'] }),
    ).toMatchObject({ kind: 'other', special: { type: 'phone_only' } });
  });
  it('any other stub waits for its real message', () => {
    expect(read(null, { messageStubType: stub, messageStubParameters: ['No session'] })).toBeNull();
  });
});

describe('places, contacts, polls, events (criteria 6, 7)', () => {
  it('keeps the name and address of a place', () => {
    expect(
      read({
        locationMessage: {
          degreesLatitude: 1,
          degreesLongitude: 2,
          name: 'Loja',
          address: 'Rua A',
        },
      }),
    ).toMatchObject({ kind: 'location', text: 'Loja\nRua A', location: { latitude: 1 } });
  });

  it('reads names and phones of contact cards', () => {
    const vcard =
      'BEGIN:VCARD\r\nFN:Ana\r\nitem1.TEL;type=CELL;waid=5511999998888:+55 11 99999-8888\r\nTEL:\r\nEND:VCARD';
    expect(phonesOfVcard(vcard)).toEqual(['+55 11 99999-8888']);
    expect(phonesOfVcard('TEL;waid=5511999998888:')).toEqual(['+5511999998888']);
    expect(
      read({ contactsArrayMessage: { contacts: [{ displayName: 'Ana', vcard }, {}] } }),
    ).toMatchObject({
      kind: 'contact',
      text: 'Ana: +55 11 99999-8888\nContato',
      special: { type: 'contacts', contacts: [{ name: 'Ana' }, { phones: [] }] },
    });
  });

  it('polls of every version, also the wrapped one', () => {
    const poll = { name: 'Dia?', options: [{ optionName: 'Seg' }, { optionName: 'Ter' }] };
    const special = { type: 'poll', question: 'Dia?', options: ['Seg', 'Ter'] };
    expect(read({ pollCreationMessageV3: { ...poll, selectableOptionsCount: 1 } })).toMatchObject({
      kind: 'text',
      text: 'Enquete: Dia?\n- Seg\n- Ter',
      special: { ...special, multiple: false },
    });
    expect(
      read({ pollCreationMessageV4: { message: { pollCreationMessage: poll } } }),
    ).toMatchObject({ special: { ...special, multiple: true } });
  });

  it('events, products, orders and group invites', () => {
    expect(
      read({
        eventMessage: { name: 'Reunião', startTime: 1_800_000_000, location: { name: 'Sala' } },
      }),
    ).toMatchObject({
      kind: 'text',
      text: expect.stringMatching(/^Evento: Reunião\n.*\nLocal: Sala$/),
      special: { type: 'event', startsAt: '2027-01-15T08:00:00.000Z', place: 'Sala' },
    });
    expect(
      read({
        productMessage: {
          product: { title: 'Tênis', priceAmount1000: 199_900, currencyCode: 'BRL' },
        },
      })?.text,
    ).toMatch(/^Produto: Tênis\nPreço: R\$\s199,90$/);
    expect(read({ orderMessage: { orderTitle: 'Ana', itemCount: 2 } })?.text).toBe(
      'Pedido: Ana\nItens: 2',
    );
    expect(
      read({ groupInviteMessage: { groupName: 'Time', inviteCode: 'AbCdEf123456' } })?.text,
    ).toBe('Convite para o grupo Time\nhttps://chat.whatsapp.com/AbCdEf123456');
  });
});

describe('containers and noise (criterion 8)', () => {
  it('a video note is a video, an animated sticker a sticker', () => {
    expect(read({ ptvMessage: { seconds: 3, directPath: '/v' } })).toMatchObject({
      kind: 'video',
      media: { seconds: 3 },
    });
    expect(
      read({ lottieStickerMessage: { message: { stickerMessage: { directPath: '/s' } } } }),
    ).toMatchObject({ kind: 'sticker', media: { directPath: '/s' } });
  });
  it('an album header and a pin are no messages', () => {
    expect(read({ albumMessage: { expectedImageCount: 3 } })).toBeNull();
    expect(read({ pinInChatMessage: {} })).toBeNull();
  });
});

describe('hostile content (criterion 9)', () => {
  it('cuts, cleans and always leaves room for the options', () => {
    const e = read({
      buttonsMessage: {
        contentText: `${'a'.repeat(4094)}😀 fim\u0000`,
        buttons: [{ buttonText: { displayText: 'Falar com a loja\u0000\ud83d' } }],
      },
    });
    const all = JSON.stringify(e);
    expect(all).not.toContain('\\u0000');
    expect(all).not.toMatch(/\\ud83d(?!\\ud)/i);
    expect(e?.text?.length).toBeLessThanOrEqual(SPECIAL_TEXT_MAX);
    expect(e?.text).toMatch(/\n- Falar com a loja/);
  });
  it('no NUL survives anywhere in the event, nor in an edit', () => {
    const bad = 'a\u0000b\ud83d';
    const e = read(
      {
        documentMessage: {
          fileName: bad,
          caption: bad,
          directPath: '/d',
          contextInfo: { stanzaId: bad },
        },
      },
      { pushName: bad },
    );
    expect(e).toMatchObject({ pushName: 'ab\ufffd', caption: 'ab\ufffd', quotedId: 'ab\ufffd' });
    expect(e?.media?.fileName).toBe('ab\ufffd');
    const update = { message: { editedMessage: { message: { conversation: bad } } } };
    expect(toUpdates(ctx, { key: { id: 'M1', remoteJid: jid }, update })).toMatchObject([
      { text: 'ab\ufffd' },
    ]);
  });
  it('shortens the body, not the options, and skips a button with nothing in it', () => {
    const cards = Array.from({ length: 10 }, (_, i) => ({
      body: { text: 'c'.repeat(130) },
      nativeFlowMessage: { buttons: [button('quick_reply', { display_text: `Quero ${i}` })] },
    }));
    const body = { text: 'b'.repeat(3000) };
    const e = read({ interactiveMessage: { body, carouselMessage: { cards } } });
    expect(e?.text).toMatch(/\n- Quero 9$/);
    expect(e?.text?.length).toBeLessThanOrEqual(SPECIAL_TEXT_MAX);
    const buttons = [{ name: 'cta_url', buttonParamsJson: '{broken' }];
    expect(
      read({ interactiveMessage: { body: { text: 'oi' }, nativeFlowMessage: { buttons } } }),
    ).toMatchObject({ text: 'oi', special: { type: 'menu', body: 'oi' } });
  });
  it('keeps a poll option exactly as written: votes name it by its hash', () => {
    const options = [{ optionName: ' Seg ' }, { optionName: 'Ter' }, { optionName: ' ' }];
    expect(read({ pollCreationMessage: { name: 'Dia?', options } })?.special).toMatchObject({
      options: [' Seg ', 'Ter'],
    });
  });
  it('impossible coordinates and an empty container are still stored', () => {
    expect(
      read({ locationMessage: { degreesLatitude: Number.NaN, degreesLongitude: 1, name: 'Loja' } }),
    ).toMatchObject({ kind: 'text', text: 'Loja' });
    expect(read({ botInvokeMessage: { message: {} } })).toMatchObject({ kind: 'other' });
  });
  it('drops a structure that is too big and keeps the text', () => {
    const rows = Array.from({ length: 100 }, () => ({
      title: 'é'.repeat(300),
      description: 'é'.repeat(300),
    }));
    const e = read({ listMessage: { title: 'Lista', sections: [{ rows }] } });
    expect(e?.special).toBeUndefined();
    expect(e?.text).toMatch(/^Lista\n/);
  });
  it('stores what it cannot read as unsupported', () => {
    expect(read({ requestPhoneNumberMessage: {} })).toMatchObject({ kind: 'other' });
    expect(read({ buttonsMessage: { buttons: 5 as never, contentText: 'x' } })).toMatchObject({
      kind: 'other',
    });
  });
});

describe('edits (criterion 11)', () => {
  const edit = (message: proto.IMessage) =>
    toUpdates(ctx, {
      key: { id: 'M1', remoteJid: jid },
      update: { message: { editedMessage: { message } } },
    });
  it('carries the new structure, and is ignored when nobody can read it', () => {
    expect(edit({ eventMessage: { name: 'Novo' } })).toMatchObject([
      { change: 'edited', text: 'Evento: Novo', special: { type: 'event', name: 'Novo' } },
    ]);
    expect(edit({ imageMessage: { caption: 'nova' } })).toMatchObject([{ text: 'nova' }]);
    expect(edit({ requestPhoneNumberMessage: {} })).toEqual([]);
  });
});

describe('votes (criterion 15)', () => {
  const secret = randomBytes(32);
  const iv = randomBytes(12);
  const me = '5511777776666@s.whatsapp.net';
  const hash = createHash('sha256').update('Seg').digest();
  const vote = (key: object, voter = jid): WAMessage =>
    msg(
      {
        pollUpdateMessage: {
          pollCreationMessageKey: { id: 'POLL', remoteJid: jid, fromMe: true },
          senderTimestampMs: 1_700_000_000_000,
          vote: {
            encIv: iv,
            encPayload: messageSecretCrypto.encryptAddon(
              proto.Message.PollVoteMessage.encode({ selectedOptions: [hash] }).finish(),
              secret,
              iv,
              'POLL',
              { originalSender: me, addonSender: voter },
              'Poll Vote',
            ),
          },
        },
      },
      { key: { id: 'V1', remoteJid: jid, fromMe: false, ...key } },
    );
  const deps = (stored: Uint8Array | null) =>
    ({
      me: { id: me },
      getParent: async () => undefined,
      getStoredParent: async () => (stored ? { messageSecret: stored } : undefined),
    }) as never;

  it('opens a real encrypted vote, and answers null without the secret of the poll', async () => {
    expect(await readPollVote(vote({}), deps(secret))).toEqual({
      pollId: 'POLL',
      pollFromMe: true,
      hashes: [hash.toString('hex')],
      atMs: 1_700_000_000_000,
    });
    expect(await readPollVote(vote({}), deps(null))).toBeNull();
  });

  it('names one voter per person', () => {
    const v = { pollId: 'POLL', pollFromMe: true, hashes: [], atMs: now.getTime() + 60_000 };
    const voteOf = (key: object) => toPollVote(ctx, vote(key), v, now)?.vote;
    expect(voteOf({})).toEqual({ voter: 'contact', hashes: [], at: now.toISOString() });
    expect(voteOf({ remoteJid: '99@lid' })?.voter).toBe('contact');
    expect(voteOf({ fromMe: true })?.voter).toBe('me');
    expect(
      voteOf({
        remoteJid: '120363000000000000@g.us',
        participant: '77:2@lid',
        participantAlt: '5511@s.whatsapp.net',
      }),
    ).toMatchObject({ voter: '77@lid', voterAlt: '5511@s.whatsapp.net' });
    expect(voteOf({ remoteJid: 'status@broadcast' })).toBeUndefined();
  });
});

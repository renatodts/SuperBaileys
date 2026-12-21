import { proto, type WAMessage } from 'baileys';
import { describe, expect, it } from 'vitest';
import { toInbound, toReaction, toUpdates } from '../src/normalize.js';

const ctx = {
  numberId: '0b9e9a2e-9f43-4b7e-8d64-2f8b1f0c9a11',
  agencyId: '1b9e9a2e-9f43-4b7e-8d64-2f8b1f0c9a11',
  companyId: '2b9e9a2e-9f43-4b7e-8d64-2f8b1f0c9a11',
};
const now = new Date('2026-12-20T12:00:00Z');
const jid = '5511888887777@s.whatsapp.net';
const msg = (message: proto.IMessage, extra: Partial<WAMessage> = {}): WAMessage =>
  ({
    key: { id: 'M1', remoteJid: jid, fromMe: false },
    message,
    messageTimestamp: 1_800_000_000,
    ...extra,
  }) as WAMessage;

describe('toInbound (criterion 22)', () => {
  it('drops the carrier of an edit (03-inbox criterion 41)', () => {
    const edit = proto.Message.ProtocolMessage.Type.MESSAGE_EDIT;
    expect(
      toInbound(
        ctx,
        msg({
          editedMessage: {
            message: { protocolMessage: { type: edit, editedMessage: { conversation: 'novo' } } },
          },
        }),
        'notify',
        now,
      ),
    ).toBeNull();
    expect(
      toInbound(
        ctx,
        msg({ protocolMessage: { type: edit, editedMessage: { conversation: 'novo' } } }),
        'notify',
        now,
      ),
    ).toBeNull();
    expect(
      toInbound(ctx, msg({ secretEncryptedMessage: { secretEncType: 2 } } as never), 'notify', now),
    ).toBeNull();
  });

  it('text', () => {
    expect(toInbound(ctx, msg({ conversation: 'oi' }), 'notify', now)).toMatchObject({
      type: 'wa.message.inbound',
      ...ctx,
      waMessageId: 'M1',
      chatJid: jid,
      fromMe: false,
      timestamp: 1_800_000_000,
      kind: 'text',
      text: 'oi',
      offline: false,
    });
  });

  it('extended text with a quote', () => {
    const e = toInbound(
      ctx,
      msg({ extendedTextMessage: { text: 'resp', contextInfo: { stanzaId: 'Q1' } } }),
      'notify',
      now,
    );
    expect(e).toMatchObject({ kind: 'text', text: 'resp', quotedId: 'Q1' });
  });

  it('forwarded: score, bare isForwarded, wrapped image, contact, and bad scores (14-forwarded 1-3)', () => {
    const fwd = (message: proto.IMessage) => toInbound(ctx, msg(message), 'notify', now);
    expect(
      fwd({ extendedTextMessage: { text: 'x', contextInfo: { isForwarded: true } } }),
    ).toMatchObject({ kind: 'text', forwardingScore: 1 });
    expect(
      fwd({
        ephemeralMessage: {
          message: {
            imageMessage: {
              mimetype: 'image/jpeg',
              contextInfo: { isForwarded: true, forwardingScore: 7 },
            },
          },
        },
      }),
    ).toMatchObject({ kind: 'image', forwardingScore: 7 });
    expect(
      fwd({
        contactMessage: { displayName: 'Ana', contextInfo: { forwardingScore: 2, stanzaId: 'Q9' } },
      }),
    ).toMatchObject({ kind: 'contact', forwardingScore: 2, quotedId: 'Q9' });
    expect(fwd({ conversation: 'oi' })).not.toHaveProperty('forwardingScore');
    expect(
      fwd({ extendedTextMessage: { text: 'x', contextInfo: { forwardingScore: -3 } } }),
    ).not.toHaveProperty('forwardingScore');
    expect(
      fwd({
        extendedTextMessage: {
          text: 'x',
          contextInfo: { forwardingScore: 1.5, isForwarded: true },
        },
      }),
    ).toMatchObject({ forwardingScore: 1 });
  });

  it('image with caption keeps what the inbox needs to download it', () => {
    const e = toInbound(
      ctx,
      msg({
        imageMessage: {
          caption: 'foto',
          mimetype: 'image/jpeg',
          fileLength: 1234,
          directPath: '/v/t62',
          mediaKey: Buffer.from('key'),
        },
      }),
      'notify',
      now,
    );
    expect(e).toMatchObject({
      kind: 'image',
      caption: 'foto',
      media: {
        mimetype: 'image/jpeg',
        fileLength: 1234,
        directPath: '/v/t62',
        mediaKey: Buffer.from('key').toString('base64'),
      },
    });
  });

  it('voice note, document, sticker, location, contact', () => {
    expect(
      toInbound(
        ctx,
        msg({ audioMessage: { ptt: true, seconds: 7, mimetype: 'audio/ogg' } }),
        'notify',
        now,
      ),
    ).toMatchObject({
      kind: 'audio',
      media: { ptt: true, seconds: 7 },
    });
    expect(
      toInbound(
        ctx,
        msg({ documentMessage: { fileName: 'nota.pdf', mimetype: 'application/pdf' } }),
        'notify',
        now,
      ),
    ).toMatchObject({
      kind: 'document',
      media: { fileName: 'nota.pdf' },
    });
    expect(
      toInbound(ctx, msg({ stickerMessage: { mimetype: 'image/webp' } }), 'notify', now)?.kind,
    ).toBe('sticker');
    expect(
      toInbound(
        ctx,
        msg({ locationMessage: { degreesLatitude: -23.5, degreesLongitude: -46.6 } }),
        'notify',
        now,
      ),
    ).toMatchObject({
      kind: 'location',
      location: { latitude: -23.5, longitude: -46.6 },
    });
    expect(
      toInbound(ctx, msg({ contactMessage: { displayName: 'Bia' } }), 'notify', now),
    ).toMatchObject({ kind: 'contact', text: 'Bia' });
  });

  it('a message sent from the phone and one from the offline batch', () => {
    const fromPhone = toInbound(
      ctx,
      msg({ conversation: 'eu' }, { key: { id: 'M2', remoteJid: jid, fromMe: true } }),
      'notify',
      now,
    );
    expect(fromPhone).toMatchObject({ fromMe: true, offline: false });
    expect(toInbound(ctx, msg({ conversation: 'antes' }), 'append', now)?.offline).toBe(true);
  });

  it('LID chats are one-to-one; their phone form travels as chatJidAlt', () => {
    const e = toInbound(
      ctx,
      msg(
        { conversation: 'x' },
        { key: { id: 'M3', remoteJid: '123456@lid', remoteJidAlt: jid } as never },
      ),
      'notify',
      now,
    );
    expect(e).toMatchObject({ chatJid: '123456@lid', chatJidAlt: jid });
  });

  it.each([
    [
      'a group',
      { key: { id: 'G', remoteJid: '120363000000000000@g.us' }, message: { conversation: 'x' } },
    ],
    [
      'a status broadcast',
      { key: { id: 'S', remoteJid: 'status@broadcast' }, message: { conversation: 'x' } },
    ],
    [
      'a newsletter',
      { key: { id: 'N', remoteJid: '1203630000@newsletter' }, message: { conversation: 'x' } },
    ],
    [
      'a protocol message',
      { key: { id: 'P', remoteJid: jid }, message: { protocolMessage: { type: 0 } } },
    ],
    [
      'a reaction',
      { key: { id: 'R', remoteJid: jid }, message: { reactionMessage: { text: '👍' } } },
    ],
    ['no content', { key: { id: 'E', remoteJid: jid }, message: null }],
  ])('publishes nothing for %s', (_n, m) => {
    expect(toInbound(ctx, m as WAMessage, 'notify', now)).toBeNull();
  });
});

describe('toUpdates and toReaction (criterion 23)', () => {
  const key = { id: 'OUT1', remoteJid: jid, fromMe: true };
  it('delivery, read and played', () => {
    expect(
      toUpdates(ctx, { key, update: { status: proto.WebMessageInfo.Status.DELIVERY_ACK } }, now),
    ).toMatchObject([{ change: 'delivered', waMessageId: 'OUT1' }]);
    expect(
      toUpdates(ctx, { key, update: { status: proto.WebMessageInfo.Status.READ } }, now),
    ).toMatchObject([{ change: 'read' }]);
    expect(
      toUpdates(ctx, { key, update: { status: proto.WebMessageInfo.Status.PLAYED } }, now),
    ).toMatchObject([{ change: 'played' }]);
    expect(
      toUpdates(ctx, { key, update: { status: proto.WebMessageInfo.Status.SERVER_ACK } }, now),
    ).toEqual([]);
  });

  it('edit with the new text and revoke', () => {
    expect(
      toUpdates(
        ctx,
        {
          key: { ...key, fromMe: false },
          update: { message: { editedMessage: { message: { conversation: 'novo' } } } },
        },
        now,
      ),
    ).toMatchObject([{ change: 'edited', text: 'novo', fromMe: false }]);
    expect(
      toUpdates(
        ctx,
        { key, update: { message: null, messageStubType: proto.WebMessageInfo.StubType.REVOKE } },
        now,
      ),
    ).toMatchObject([{ change: 'deleted' }]);
  });

  it('reaction added and removed; groups too (24-wa-groups)', () => {
    expect(
      toReaction(ctx, { key, reaction: { text: '❤️', key: { remoteJid: jid } } }, now),
    ).toMatchObject({ change: 'reaction', emoji: '❤️' });
    expect(toReaction(ctx, { key, reaction: { text: '' } }, now)).toMatchObject({
      change: 'reaction',
      emoji: '',
    });
    expect(
      toReaction(ctx, { key: { id: 'X', remoteJid: '1203@g.us' }, reaction: { text: '❤️' } }, now),
    ).toMatchObject({ change: 'reaction' });
    expect(
      toUpdates(ctx, { key: { id: 'X', remoteJid: '1203@g.us' }, update: { status: 4 } }, now),
    ).toMatchObject([{ change: 'read' }]);
  });
});

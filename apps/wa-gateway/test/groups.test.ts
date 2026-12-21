import { type GroupMetadata, proto, type WAMessage } from 'baileys';
import { describe, expect, it } from 'vitest';
import {
  allOf,
  GROUP_FETCH_INTERVAL_MS,
  GroupCache,
  participantOf,
  participantsEventOf,
  patchOf,
  snapshotOf,
} from '../src/groups.js';
import { toInbound, toReaction, toUpdates } from '../src/normalize.js';

// 23-wa-groups criteria 1-3, 10-12, 16, 31-33: what the gateway makes of group traffic.

const ctx = {
  numberId: '0b9e9a2e-9f43-4b7e-8d64-2f8b1f0c9a11',
  agencyId: '1b9e9a2e-9f43-4b7e-8d64-2f8b1f0c9a11',
  companyId: '2b9e9a2e-9f43-4b7e-8d64-2f8b1f0c9a11',
};
const now = new Date('2026-12-21T12:00:00Z');
const GROUP = '120363000000000001@g.us';
const ANA = '111111111111111@lid';
const ANA_PN = '5511888887777@s.whatsapp.net';
const BIA = '222222222222222@lid';
const SELF = { jid: '5511999998888:7@s.whatsapp.net', lid: '999999999999999:7@lid' };
const SELF_LID = '999999999999999@lid';

const groupMsg = (message: proto.IMessage, key: Record<string, unknown> = {}): WAMessage =>
  ({
    key: { id: 'G1', remoteJid: GROUP, fromMe: false, participant: ANA, ...key },
    message,
    pushName: 'Ana',
    messageTimestamp: 1_800_000_000,
  }) as WAMessage;

const meta = (extra: Partial<GroupMetadata> = {}): GroupMetadata =>
  ({
    id: GROUP,
    subject: 'Clientes VIP',
    desc: 'Promoções',
    owner: undefined,
    announce: false,
    restrict: true,
    size: 3,
    participants: [
      { id: ANA, phoneNumber: ANA_PN, admin: 'superadmin' },
      { id: BIA, admin: null },
      { id: '999999999999999:7@lid', admin: 'admin' },
    ],
    ...extra,
  }) as GroupMetadata;

describe('toInbound for groups (criteria 1-3, 16)', () => {
  it('a group message carries its author, with the other id form and push name', () => {
    const e = toInbound(
      ctx,
      groupMsg({ conversation: 'oi grupo' }, { participantAlt: ANA_PN }),
      'notify',
      now,
      SELF,
    );
    expect(e).toMatchObject({
      chatJid: GROUP,
      kind: 'text',
      text: 'oi grupo',
      sender: { jid: ANA, altJid: ANA_PN, pushName: 'Ana' },
    });
    expect(e?.mentions).toBeUndefined();
    expect(e?.mentionsMe).toBeUndefined();
  });

  it('drops a group message with no author unless it is ours (criterion 2)', () => {
    expect(
      toInbound(ctx, groupMsg({ conversation: 'x' }, { participant: undefined }), 'notify', now),
    ).toBeNull();
    const mine = toInbound(
      ctx,
      groupMsg({ conversation: 'do celular' }, { participant: undefined, fromMe: true }),
      'notify',
      now,
      SELF,
    );
    expect(mine).toMatchObject({ fromMe: true, chatJid: GROUP });
  });

  it('reads mentions, a mention of the business, everyone and a reply to the business (criterion 16)', () => {
    const e = toInbound(
      ctx,
      groupMsg({
        extendedTextMessage: {
          text: '@Loja @Bia @todos olha',
          contextInfo: {
            mentionedJid: [SELF.lid, `${BIA}`, BIA],
            nonJidMentions: 1,
            stanzaId: 'OUT1',
            participant: SELF.jid,
          },
        },
      }),
      'notify',
      now,
      SELF,
    );
    expect(e).toMatchObject({
      mentions: [SELF_LID, BIA],
      mentionsMe: true,
      mentionAll: true,
      quotedId: 'OUT1',
      quotedParticipant: '5511999998888@s.whatsapp.net',
      repliesToMe: true,
    });
  });

  it('a reply to someone else names its author and does not call the business', () => {
    const e = toInbound(
      ctx,
      groupMsg({
        extendedTextMessage: { text: 'sim', contextInfo: { stanzaId: 'X', participant: BIA } },
      }),
      'notify',
      now,
      SELF,
    );
    expect(e).toMatchObject({ quotedParticipant: BIA });
    expect(e?.repliesToMe).toBeUndefined();
    expect(e?.mentionsMe).toBeUndefined();
  });

  it('a one-to-one message never carries group fields', () => {
    const e = toInbound(
      ctx,
      {
        key: { id: 'D', remoteJid: ANA_PN, fromMe: false },
        message: {
          extendedTextMessage: {
            text: 'x',
            contextInfo: { mentionedJid: [BIA], nonJidMentions: 1 },
          },
        },
      } as WAMessage,
      'notify',
      now,
      SELF,
    );
    expect(e?.sender).toBeUndefined();
    expect(e?.mentions).toBeUndefined();
    expect(e?.mentionAll).toBeUndefined();
  });

  it('updates and reactions in groups name who reacted', () => {
    expect(
      toUpdates(
        ctx,
        {
          key: { id: 'OUT1', remoteJid: GROUP, fromMe: true },
          update: { status: proto.WebMessageInfo.Status.READ },
        },
        now,
      ),
    ).toMatchObject([{ change: 'read', waMessageId: 'OUT1' }]);
    expect(
      toReaction(
        ctx,
        {
          key: { id: 'OUT1', remoteJid: GROUP, fromMe: true },
          reaction: { text: '❤️', key: { remoteJid: GROUP, participant: BIA } },
        },
        now,
      ),
    ).toMatchObject({ change: 'reaction', emoji: '❤️' });
  });
});

describe('group events (criteria 10-12, 31-33)', () => {
  it('participantOf keeps the address id, the other form and the role', () => {
    expect(participantOf({ id: ANA, phoneNumber: ANA_PN, admin: 'superadmin' })).toEqual({
      jid: ANA,
      altJid: ANA_PN,
      admin: 'superadmin',
    });
    expect(participantOf({ id: ANA_PN, lid: ANA, admin: 'admin' })).toEqual({
      jid: ANA_PN,
      altJid: ANA,
      admin: 'admin',
    });
    expect(participantOf({ id: `${BIA.replace('@', ':3@')}`, admin: null })).toEqual({
      jid: BIA,
      admin: 'member',
    });
  });

  it('snapshotOf: the whole group and whether the business is an admin', () => {
    const e = snapshotOf(ctx, meta(), SELF, now);
    expect(e).toMatchObject({
      type: 'wa.group.update',
      kind: 'snapshot',
      groupJid: GROUP,
      subject: 'Clientes VIP',
      description: 'Promoções',
      announce: false,
      restrict: true,
      size: 3,
      selfAdmin: true,
    });
    expect(e.participants).toHaveLength(3);
    const notIn = snapshotOf(ctx, meta({ participants: [{ id: BIA, admin: null }] }), SELF, now);
    expect(notIn.selfAdmin).toBeUndefined();
    expect(snapshotOf(ctx, meta({ subject: 'x'.repeat(300) }), SELF).subject).toHaveLength(200);
  });

  it('patchOf keeps only fields we store, and nothing when none changed', () => {
    expect(patchOf(ctx, { id: GROUP, subject: 'Novo', announce: true }, now)).toMatchObject({
      kind: 'patch',
      subject: 'Novo',
      announce: true,
    });
    expect(patchOf(ctx, { id: GROUP, owner: 'x' } as never, now)).toBeNull();
    expect(patchOf(ctx, { subject: 'sem id' }, now)).toBeNull();
  });

  it('participantsEventOf says when the change was the business itself (criterion 31)', () => {
    expect(
      participantsEventOf(ctx, { id: GROUP, participants: [{ id: BIA }], action: 'add' }, SELF),
    ).toMatchObject({ kind: 'participants', action: 'add', participants: [{ jid: BIA }] });
    expect(
      participantsEventOf(
        ctx,
        { id: GROUP, participants: [{ id: SELF.lid }], action: 'remove' },
        SELF,
      ),
    ).toMatchObject({ self: 'removed' });
    expect(
      participantsEventOf(
        ctx,
        { id: GROUP, participants: [{ id: SELF.jid }], action: 'promote' },
        SELF,
      ),
    ).toMatchObject({ self: 'promoted' });
    expect(
      participantsEventOf(ctx, { id: GROUP, participants: [{ id: BIA }], action: 'modify' }, SELF),
    ).toBeNull();
  });

  it('allOf lists every group the number is in (criterion 32)', () => {
    expect(allOf(ctx, [GROUP], now)).toMatchObject({ kind: 'all', groupJids: [GROUP] });
  });

  it('GroupCache: fetch at most once an hour, patches and participant changes', () => {
    const c = new GroupCache();
    expect(c.mayFetch(GROUP, 0)).toBe(true);
    expect(c.mayFetch(GROUP, GROUP_FETCH_INTERVAL_MS - 1)).toBe(false);
    expect(c.mayFetch(GROUP, GROUP_FETCH_INTERVAL_MS)).toBe(true);
    c.set(meta());
    c.patch({ id: GROUP, subject: 'Novo' });
    expect(c.get(GROUP)?.subject).toBe('Novo');
    expect(c.get(GROUP)?.participants).toHaveLength(3);
    c.participants({ id: GROUP, participants: [{ id: BIA }], action: 'remove' });
    expect(c.participantIds(GROUP)).toEqual([ANA, SELF_LID]);
    c.participants({ id: GROUP, participants: [{ id: BIA }], action: 'promote' });
    c.participants({ id: GROUP, participants: [{ id: BIA }], action: 'add' });
    expect(c.get(GROUP)?.size).toBe(3);
    c.participants({ id: GROUP, participants: [{ id: ANA }], action: 'demote' });
    expect(c.get(GROUP)?.participants.find((p) => p.id === ANA)?.admin).toBeNull();
    c.delete(GROUP);
    expect(c.has(GROUP)).toBe(false);
    expect(c.participantIds(GROUP)).toEqual([]);
  });
});

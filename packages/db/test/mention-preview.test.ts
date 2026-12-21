import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadAccess, roleIn } from '../src/auth.js';
import { createDb, type DbHandle } from '../src/client.js';
import { applyGroupUpdate, mentionedInText, mentionsAsNames } from '../src/groups.js';
import {
  type Actor,
  applyMessageUpdate,
  type InboundMessage,
  ingestInbound,
  listMessages,
  postMessage,
} from '../src/inbox.js';
import {
  agencies,
  companies,
  companyMembers,
  contacts,
  conversations,
  messages,
  users,
  waNumbers,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 43-mention-preview: the chat list preview names a mention as the conversation does.

const RENATO_LID = '10000000000001@lid';
const RENATO_PN = '551190000001@s.whatsapp.net';
const ANA_LID = '111111111111111@lid';
const BIA_PN = '5511977776666@s.whatsapp.net';

describe('mentionsAsNames (criteria 2, 3)', () => {
  const names: Record<string, string> = {
    [RENATO_LID]: '+55 11 9000-0001',
    [ANA_LID]: 'Ana Souza',
    [BIA_PN]: 'Bia',
  };
  const nameOf = (jid: string) => names[jid] ?? 'Participante';

  // The same cases as `mentionSegments` in apps/web/test/groups.test.ts: one token rule for both.
  it.each([
    ['oi @111 e @222', ['111@lid'], 'oi @Participante e @222'],
    ['sem nada', [], 'sem nada'],
    ['@10000000000001 blz?', [RENATO_LID], '@+55 11 9000-0001 blz?'],
    ['@111111111111111 e @5511977776666', [ANA_LID, BIA_PN], '@Ana Souza e @Bia'],
    ['ligue 10000000000001', [RENATO_LID], 'ligue 10000000000001'],
    ['@1000000000000199 não', [RENATO_LID], '@1000000000000199 não'],
    ['a@10000000000001', [RENATO_LID], 'a@+55 11 9000-0001'],
    ['@todos reunião', [ANA_LID, BIA_PN], '@todos reunião'],
  ])('%s', (text, mentions, expected) => {
    expect(mentionsAsNames(text, mentions, nameOf)).toBe(expected);
  });

  it('resolves only the people the text names', () => {
    expect(mentionedInText('@todos reunião', [ANA_LID, BIA_PN])).toEqual([]);
    expect(mentionedInText('oi @111111111111111', [ANA_LID, BIA_PN])).toEqual([ANA_LID]);
  });
});

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { agency: '', x: '', nx: '', ana: '' };
const G = '120363000000000043@g.us';
let seq = 0;

function groupMsg(over: Partial<InboundMessage> = {}): InboundMessage {
  seq += 1;
  return {
    agencyId: id.agency,
    companyId: id.x,
    numberId: id.nx,
    waMessageId: `M${seq}-${randomUUID().slice(0, 8)}`,
    chatJid: G,
    fromMe: false,
    timestamp: 1_800_000_000 + seq,
    kind: 'text',
    text: `oi ${seq}`,
    sender: { jid: ANA_LID, pushName: 'Ana do grupo' },
    ...over,
  };
}

const sys = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);
const previewOf = async (cid: string) => {
  const [c] = await sys((tx) => tx.select().from(conversations).where(eq(conversations.id, cid)));
  return c?.lastMessagePreview;
};

async function asAna<T>(fn: Parameters<typeof withTenant<T>>[2]): Promise<T> {
  const access = await loadAccess(app.db, id.ana, null);
  if (!access.ctx) throw new Error('no access');
  return withTenant(app.db, access.ctx, fn);
}
async function actor(): Promise<Actor> {
  const access = await loadAccess(app.db, id.ana, null);
  return { id: id.ana, name: 'Ana', roleIn: (c) => roleIn(access, c) };
}

let cid = '';

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await sys(async (tx) => {
    const [a] = await tx.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    if (!a) throw new Error('seed');
    const [x] = await tx.insert(companies).values({ agencyId: a.id, name: 'X' }).returning();
    if (!x) throw new Error('seed');
    const [ana] = await tx
      .insert(users)
      .values({ name: 'Ana', email: 'ana@x.com', passwordHash: 'x' })
      .returning();
    if (!ana) throw new Error('seed');
    await tx
      .insert(companyMembers)
      .values({ agencyId: a.id, companyId: x.id, userId: ana.id, role: 'agent' });
    const [nx] = await tx
      .insert(waNumbers)
      .values({ agencyId: a.id, companyId: x.id, label: 'X1' })
      .returning();
    if (!nx) throw new Error('seed');
    // Bia is a CRM contact of the group's company.
    await tx
      .insert(contacts)
      .values({ agencyId: a.id, companyId: x.id, name: 'Bia do CRM', jid: BIA_PN });
    Object.assign(id, { agency: a.id, x: x.id, nx: nx.id, ana: ana.id });
  });
  const r = await ingestInbound(app.db, groupMsg());
  cid = r?.conversationId ?? '';
  await applyGroupUpdate(app.db, {
    agencyId: id.agency,
    companyId: id.x,
    numberId: id.nx,
    at: new Date().toISOString(),
    kind: 'snapshot',
    groupJid: G,
    subject: 'Equipe',
    participants: [{ jid: ANA_LID }, { jid: RENATO_LID, altJid: RENATO_PN }, { jid: BIA_PN }],
  });
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

describe('the chat list preview (criteria 1, 2, 4, 6)', () => {
  it('shows a LID mention as the formatted phone, after the sender name (Renato report)', async () => {
    await ingestInbound(app.db, groupMsg({ text: '@10000000000001 blz?', mentions: [RENATO_LID] }));
    expect(await previewOf(cid)).toBe('Ana do grupo: @+55 11 9000-0001 blz?');
    // the conversation keeps the raw text and its chip resolves to the same name (criterion 4)
    const page = await asAna((tx) => listMessages(tx, cid));
    const last = page.items.at(-1);
    expect(last?.text).toBe('@10000000000001 blz?');
    expect(last?.mentions).toEqual([
      { jid: RENATO_LID, user: '10000000000001', name: '+55 11 9000-0001' },
    ]);
  });

  it('names a CRM contact, and a mention in a caption', async () => {
    await ingestInbound(
      app.db,
      groupMsg({
        kind: 'image',
        caption: 'olha @5511977776666',
        mentions: [BIA_PN],
        media: { mimetype: 'image/jpeg' },
      }),
    );
    expect(await previewOf(cid)).toBe('Ana do grupo: [Imagem] olha @Bia do CRM');
  });

  it('keeps "@todos" and cuts the line after the names are in', async () => {
    await ingestInbound(
      app.db,
      groupMsg({ text: '@todos reunião', mentions: [ANA_LID, RENATO_LID], mentionAll: true }),
    );
    expect(await previewOf(cid)).toBe('Ana do grupo: @todos reunião');
    await ingestInbound(
      app.db,
      groupMsg({ text: `${'x'.repeat(90)} @10000000000001 fim`, mentions: [RENATO_LID] }),
    );
    const p = await previewOf(cid);
    expect(p?.length).toBe(120);
    expect(p).toMatch(/x @\+55 11 9000-0/);
  });

  it('a reply sent from the panel names its mentions', async () => {
    await asAna(async (tx) =>
      postMessage(tx, cid, await actor(), {
        text: '@10000000000001 confere?',
        clientMessageId: randomUUID(),
        mentions: [RENATO_LID],
      }),
    );
    expect(await previewOf(cid)).toBe('@+55 11 9000-0001 confere?');
  });

  it('an edited group message keeps the sender and names its mentions', async () => {
    const m = groupMsg({ text: '@10000000000001 oi', mentions: [RENATO_LID] });
    await ingestInbound(app.db, m);
    await applyMessageUpdate(app.db, {
      agencyId: id.agency,
      companyId: id.x,
      numberId: id.nx,
      waMessageId: m.waMessageId,
      change: 'edited',
      text: '@10000000000001 oi, corrigido',
    });
    expect(await previewOf(cid)).toBe('Ana do grupo: @+55 11 9000-0001 oi, corrigido');
    const [row] = await sys((tx) =>
      tx.select().from(messages).where(eq(messages.waMessageId, m.waMessageId)),
    );
    expect(row?.text).toBe('@10000000000001 oi, corrigido');
  });

  it('leaves group lines without mentions and one-to-one chats as before (criterion 5)', async () => {
    await ingestInbound(app.db, groupMsg({ text: 'ligue 10000000000001' }));
    expect(await previewOf(cid)).toBe('Ana do grupo: ligue 10000000000001');
    const one = groupMsg({ chatJid: BIA_PN, sender: undefined, text: '@10000000000001 oi' });
    const r = await ingestInbound(app.db, one);
    const oneCid = r?.conversationId ?? '';
    expect(await previewOf(oneCid)).toBe('@10000000000001 oi');
    await applyMessageUpdate(app.db, {
      agencyId: id.agency,
      companyId: id.x,
      numberId: id.nx,
      waMessageId: one.waMessageId,
      change: 'edited',
      text: 'editado',
    });
    expect(await previewOf(oneCid)).toBe('editado');
  });
});

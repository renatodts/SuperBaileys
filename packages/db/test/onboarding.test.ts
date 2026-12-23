// 95-ux-review criteria 13, 14 (AD-117): what is left to set up, from the data.

import { randomBytes, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, type DbHandle } from '../src/client.js';
import { type Actor, resolveConversation, takeConversation } from '../src/inbox.js';
import { firstSteps } from '../src/onboarding.js';
import {
  agencies,
  agencyMembers,
  botAgents,
  companies,
  companyMembers,
  contacts,
  conversations,
  invitations,
  quickReplies,
  users,
  waNumbers,
} from '../src/schema.js';
import { withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const none = { number: false, team: false, quickReply: false, flow: false, conversation: false };
const ids = { agency: '', x: '', y: '', dora: '', mario: '' };

const person = async (name: string) => {
  const [u] = await owner.db
    .insert(users)
    .values({ name, email: `${name}@x.com`, passwordHash: 'x' })
    .returning();
  return u?.id as string;
};
const admin = () =>
  withTenant(app.db, { agencyId: ids.agency, companyIds: [ids.x] }, (tx) =>
    firstSteps(tx, { id: ids.dora, isMaster: false }, [ids.x]),
  );
const master = () =>
  withTenant(app.db, { agencyId: ids.agency, companyIds: '*' }, (tx) =>
    firstSteps(tx, { id: ids.mario, isMaster: true }, [ids.y]),
  );
const invite = (v: { companyId: string | null; role: string; acceptedUserId?: string }) =>
  owner.db
    .insert(invitations)
    .values({
      ...v,
      agencyId: ids.agency,
      email: 'x@x.com',
      tokenHash: randomBytes(32),
      expiresAt: new Date(Date.now() + 86_400_000),
    })
    .returning();

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 2 });
  const [a] = await owner.db.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
  ids.agency = a?.id as string;
  const made = await owner.db
    .insert(companies)
    .values(['X', 'Y'].map((name) => ({ agencyId: ids.agency, name })))
    .returning();
  ids.x = made[0]?.id as string;
  ids.y = made[1]?.id as string;
  ids.dora = await person('dora');
  ids.mario = await person('mario');
  await owner.db
    .insert(companyMembers)
    .values({ agencyId: ids.agency, companyId: ids.x, userId: ids.dora, role: 'admin' });
  await owner.db.insert(agencyMembers).values({ agencyId: ids.agency, userId: ids.mario });
});
afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

it('starts with nothing done, and what another company has does not count', async () => {
  await owner.db
    .insert(quickReplies)
    .values({ agencyId: ids.agency, companyId: ids.y, shortcut: 'oi', text: 'Oi' });
  expect(await admin()).toEqual(none);
});

it('counts a number once it connected, a quick reply and a flow', async () => {
  const own = { agencyId: ids.agency, companyId: ids.x };
  const [n] = await owner.db
    .insert(waNumbers)
    .values({ ...own, label: 'Loja' })
    .returning();
  expect((await admin()).number).toBe(false);
  await owner.db
    .update(waNumbers)
    .set({ phone: '5548999001122' })
    .where(eq(waNumbers.id, n?.id as string));
  await owner.db.insert(quickReplies).values({ ...own, shortcut: 'oi', text: 'Oi' });
  await owner.db.insert(botAgents).values({ ...own, name: 'Oi', flow: {} });
  expect(await admin()).toEqual({ ...none, number: true, quickReply: true, flow: true });
});

it('counts a team only with somebody else', async () => {
  // the invitation this admin came by
  await invite({ companyId: ids.x, role: 'admin', acceptedUserId: ids.dora });
  expect((await admin()).team).toBe(false);
  const [sent] = await invite({ companyId: ids.x, role: 'agent' });
  expect((await admin()).team).toBe(true);
  await owner.db
    .update(invitations)
    .set({ revokedAt: new Date() })
    .where(eq(invitations.id, sent?.id as string));
  expect((await admin()).team).toBe(false);
  // a master also counts another master, invited or already in
  expect((await master()).team).toBe(false);
  await invite({ companyId: null, role: 'master' });
  expect((await master()).team).toBe(true);
  expect((await admin()).team).toBe(false);
});

it('keeps a conversation as taken after it is resolved', async () => {
  const own = { agencyId: ids.agency, companyId: ids.x };
  const [n] = await owner.db.select().from(waNumbers);
  const [k] = await owner.db
    .insert(contacts)
    .values({ ...own, name: 'Cliente', phone: '5548999003344' })
    .returning();
  const id = randomUUID();
  await owner.db
    .insert(conversations)
    .values({ ...own, id, waNumberId: n?.id as string, contactId: k?.id });
  expect((await admin()).conversation).toBe(false);
  const dora: Actor = { id: ids.dora, name: 'Dora', roleIn: () => 'admin' };
  const act = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
    withTenant(app.db, { agencyId: ids.agency, companyIds: [ids.x] }, fn);
  await act((tx) => takeConversation(tx, id, dora));
  await act((tx) => resolveConversation(tx, id, dora));
  expect((await admin()).conversation).toBe(true);
});

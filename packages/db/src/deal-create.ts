import { DEAL_TITLE_MAX } from '@superbaileys/bot-engine';
import { and, eq, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { Tx } from './client.js';
import { assertMember, lockDealFields, toDef } from './contacts.js';
import { getCurrency } from './currency.js';
import {
  changesOf,
  companyStoreToRead,
  type DealItemsInput,
  HISTORY_ITEMS,
  holdSnapshot,
  priceNew,
  type StoreSnapshot,
} from './deal-items.js';
import {
  checkTerms,
  type DealTerms,
  NO_TERMS,
  saleValue,
  sumOfItems,
  termChanges,
  termsPower,
} from './deal-terms.js';
import {
  checkConversation,
  checkDay,
  checkOwner,
  checkValue,
  dealFieldRows,
  firstStage,
  holdStage,
  newDealStage,
  readFields,
  severalFunnels,
  topPosition,
} from './deals.js';
import { type Actor, InboxError } from './inbox.js';
import { cleanText, type DealChanged } from './pipelines.js';
import {
  contacts,
  conversations,
  type dealItems,
  deals,
  dealItems as items,
  stores,
} from './schema.js';
import type { StoreToRead } from './stores.js';
import type { AuthCipher } from './wa-crypto.js';

// A deal with everything it has, at once: by a person's form (84-new-deal-form, AD-104), or born won when
// somebody sold it elsewhere (79-store-sales criterion 3).

export type SoldItem = Omit<
  typeof dealItems.$inferInsert,
  'id' | 'agencyId' | 'companyId' | 'dealId' | 'pricedAt'
> & {
  /** Absent: the prices are of now. */
  pricedAt?: Date | undefined;
};

/** `T-shirt (M) + 2`. */
export function titleOfItems(sold: readonly { name: string; variant?: string | null }[]): string {
  const [first] = sold;
  const label = first?.variant ? `${first.name} (${first.variant})` : (first?.name ?? '');
  const more = sold.length > 1 ? ` + ${sold.length - 1}` : '';
  return `${label.slice(0, DEAL_TITLE_MAX - more.length).trim()}${more}`;
}

type DealValues = Omit<
  typeof deals.$inferInsert,
  'id' | 'position' | 'closedAt' | 'createdBy' | 'pipelineId' | 'stageId'
>;

/**
 * Writes a deal on top of its stage, whose lock the caller holds, with its products and its line of
 * history. Null when the form that asks for it already made one (criterion 6).
 */
async function insertDeal(
  tx: Tx,
  by: { id: string | null; name: string },
  stage: { id: string; name: string; pipelineId: string },
  values: DealValues,
  sold: SoldItem[],
  detail: Record<string, unknown> = {},
): Promise<(DealChanged & { dealId: string }) | null> {
  const { agencyId, companyId, contactId, title } = values;
  const won = values.status === 'won';
  const [d] = await tx
    .insert(deals)
    .values({
      ...values,
      pipelineId: stage.pipelineId,
      stageId: stage.id,
      createdBy: by.id,
      // the clock of `stores.sending_since`
      ...(won ? { closedAt: sql`clock_timestamp()` } : {}),
      position: await topPosition(tx, stage.id),
    })
    .onConflictDoNothing({ target: [deals.companyId, deals.requestId] })
    .returning({ id: deals.id });
  if (!d) return null;
  if (sold.length > 0) {
    await tx.insert(items).values(
      sold.map((i) => ({
        ...i,
        agencyId,
        companyId,
        dealId: d.id,
        pricedAt: i.pricedAt ?? sql`clock_timestamp()`,
      })),
    );
  }
  await audit(tx, by, {
    agencyId,
    companyId,
    targetType: 'deal',
    targetId: d.id,
    action: 'deal.create',
    detail: {
      title,
      stage: stage.name,
      valueCents: values.valueCents ?? null,
      ...(won ? { won: true } : {}),
      ...detail,
      contactId,
    },
  });
  return { agencyId, companyId, dealId: d.id, contactId };
}

/** Before the stage's lock, as everybody who makes a deal (57-flow-deal-step criterion 10a). */
const holdContact = (tx: Tx, id: string) =>
  tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, id)).for('key share');

/**
 * A sale made elsewhere: won, in the first stage of the default funnel, with nobody as its owner. The
 * caller decided the prices and that the discount is allowed.
 */
export async function createWonDeal(
  tx: Tx,
  by: { id: string | null; name: string },
  o: {
    agencyId: string;
    companyId: string;
    contactId: string;
    title: string;
    items: SoldItem[];
    terms: DealTerms;
  },
): Promise<DealChanged & { dealId: string }> {
  const { agencyId, companyId, contactId, title, terms } = o;
  await holdContact(tx, contactId);
  const stage = await firstStage(tx, companyId);
  await holdStage(tx, stage.id);
  const sum = sumOfItems(o.items as { priceCents: number; quantity: number }[]);
  const made = await insertDeal(
    tx,
    by,
    stage,
    {
      agencyId,
      companyId,
      contactId,
      title,
      valueCents: saleValue(sum, terms),
      ...terms,
      ownerUserId: null,
      status: 'won',
    },
    o.items,
  );
  if (!made) throw new Error('deal insert returned nothing');
  return made;
}

// ------------------------------------------------------------------ a person's form

/** What the form of a new deal needs to know, without reading the store (criterion 1). */
export async function dealForm(tx: Tx, actor: Actor, companyId: string) {
  assertMember(actor, companyId);
  const [store] = await tx
    .select({ name: stores.storeName, sending: stores.sending })
    .from(stores)
    .where(and(eq(stores.companyId, companyId), eq(stores.active, true)));
  const fields = (await dealFieldRows(tx, companyId)).map((f) => toDef(f));
  return {
    store: store ? { name: store.name } : null,
    sending: store?.sending ?? false,
    can: await termsPower(tx, actor, companyId),
    fields: fields.filter((f) => f.showOnCreate),
  };
}

export interface NewDeal {
  contactId: string;
  title: string;
  conversationId?: string | null;
  valueCents?: number | null;
  /** Absent: the caller; null: no owner. */
  ownerUserId?: string | null;
  stageId?: string;
  /** Absent: the stage's funnel, or the default one. */
  pipelineId?: string;
  expectedCloseOn?: string | null;
  /** One for each form opened: the same twice is one deal (84-new-deal-form criterion 6). */
  requestId?: string;
  /** Values by field key. */
  fields?: Record<string, unknown>;
  /** Products of the store; their sum, with the terms, is the value. */
  items?: DealItemsInput['items'];
  terms?: DealTerms;
  /** Born won: "Close sale". */
  won?: boolean;
}

async function contactOf(tx: Tx, actor: Actor, id: string) {
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, id));
  if (!c) throw new InboxError(404, 'not_found');
  assertMember(actor, c.companyId);
  return c;
}

/** Refuses a form that already made its deal, and says which. */
async function assertNew(tx: Tx, companyId: string, requestId: string | undefined): Promise<void> {
  if (!requestId) return;
  const [d] = await tx
    .select({ id: deals.id })
    .from(deals)
    .where(and(eq(deals.companyId, companyId), eq(deals.requestId, requestId)));
  if (d) throw new InboxError(409, 'deal_exists', { id: d.id });
}

const hasItems = (input: NewDeal) => (input.items?.length ?? 0) > 0;

/** What to read before `createDeal`: the store, or null when there are no products. */
export async function prepareDeal(
  tx: Tx,
  actor: Actor,
  cipher: AuthCipher,
  input: NewDeal,
): Promise<StoreToRead | null> {
  const { companyId } = await contactOf(tx, actor, input.contactId);
  await assertNew(tx, companyId, input.requestId);
  return hasItems(input) ? companyStoreToRead(tx, actor, cipher, companyId) : null;
}

/** The products, the terms and what the deal is worth with them (criteria 3-5). */
async function soldBy(
  tx: Tx,
  actor: Actor,
  companyId: string,
  input: NewDeal,
  snap: StoreSnapshot | null,
) {
  const terms = input.terms ?? NO_TERMS;
  if (!hasItems(input)) {
    if (input.terms) throw new InboxError(409, 'no_products');
    return { sold: [], terms, valueCents: checkValue(input.valueCents ?? null) };
  }
  if ((input.valueCents ?? null) !== null) throw new InboxError(409, 'value_from_products');
  if (!snap) throw new InboxError(409, 'store_off');
  await holdSnapshot(tx, companyId, snap);
  const sold = priceNew(input.items ?? [], snap);
  const power = await termsPower(tx, actor, companyId);
  // the store's limit as it is now, not as the last read left it
  const discountPercent = Math.min(power.discountPercent, snap.limits.maxDiscountPercent);
  const valueCents = checkTerms(sumOfItems(sold), terms, NO_TERMS, { ...power, discountPercent });
  return { sold, terms, valueCents };
}

/**
 * `POST /deals` (09-sales criteria 7-12, 25, 26; 84-new-deal-form): a person's deal, whole or not at all, by
 * default open and in the first stage. `snap` is the read `prepareDeal` asked for. Locks: field
 * values, conversation, store, contact, stage.
 */
export async function createDeal(
  tx: Tx,
  actor: Actor,
  input: NewDeal,
  snap: StoreSnapshot | null = null,
): Promise<DealChanged & { dealId: string }> {
  const c = await contactOf(tx, actor, input.contactId);
  const { agencyId, companyId } = c;
  await assertNew(tx, companyId, input.requestId);
  if (input.fields) await lockDealFields(tx, companyId, 'save');
  // the insert's references take these locks anyway: taken before the stage's, in the order the
  // bot takes them, so the two never deadlock (57-flow-deal-step criterion 10a)
  if (input.conversationId) {
    await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, input.conversationId))
      .for('key share');
  }
  const { sold, terms, valueCents } = await soldBy(tx, actor, companyId, input, snap);
  await holdContact(tx, c.id);
  const title = cleanText(input.title, DEAL_TITLE_MAX);
  const expectedCloseOn = checkDay(input.expectedCloseOn ?? null);
  const filled = input.fields
    ? readFields(await dealFieldRows(tx, companyId), input.fields, await getCurrency(tx)).filter(
        (f) => f.after !== null,
      )
    : [];
  const stage = await newDealStage(tx, companyId, input);
  if (input.conversationId) await checkConversation(tx, c.id, input.conversationId);
  const ownerUserId = input.ownerUserId === undefined ? actor.id : input.ownerUserId;
  if (ownerUserId) await checkOwner(tx, companyId, ownerUserId);
  await holdStage(tx, stage.id);
  const products = changesOf([], sold);
  const changes = termChanges(NO_TERMS, terms);
  const made = await insertDeal(
    tx,
    actor,
    stage,
    {
      agencyId,
      companyId,
      contactId: c.id,
      conversationId: input.conversationId ?? null,
      title,
      valueCents,
      ...terms,
      ownerUserId,
      expectedCloseOn,
      customFields: Object.fromEntries(filled.map((f) => [f.def.key, f.after])),
      requestId: input.requestId ?? null,
      status: input.won ? 'won' : 'open',
    },
    sold,
    {
      ...((await severalFunnels(tx, companyId)) ? { pipeline: stage.pipelineName } : {}),
      ...(products.length > 0 ? { products: products.slice(0, HISTORY_ITEMS) } : {}),
      ...(products.length > HISTORY_ITEMS ? { more: products.length - HISTORY_ITEMS } : {}),
      ...(Object.keys(changes).length > 0 ? { terms: changes } : {}),
      ...(filled.length > 0 ? { fields: filled.map((f) => f.def.label) } : {}),
    },
  );
  if (made) return made;
  // the same form a moment before
  await assertNew(tx, companyId, input.requestId);
  throw new Error('deal insert returned nothing');
}

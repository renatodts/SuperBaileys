import { DEAL_TITLE_MAX } from '@superbaileys/bot-engine';
import { eq, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { Tx } from './client.js';
import { type DealTerms, saleValue, sumOfItems } from './deal-terms.js';
import { firstStage, topPosition } from './deals.js';
import { InboxError } from './inbox.js';
import { type DealChanged, lockStage } from './pipelines.js';
import { contacts, type dealItems, deals, dealItems as items } from './schema.js';

// A deal that is born won, with its products and terms at once (79-store-sales criterion 3): somebody sold it
// elsewhere. The caller decided the prices and that the discount is allowed.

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

/** In the first stage of the default funnel, with nobody as its owner. */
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
  // before the stage's lock, as everybody who makes a deal
  await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(eq(contacts.id, contactId))
    .for('key share');
  const stage = await firstStage(tx, companyId);
  if (!(await lockStage(tx, stage.id))) throw new InboxError(409, 'stage_gone');
  const valueCents = saleValue(
    sumOfItems(o.items as { priceCents: number; quantity: number }[]),
    terms,
  );
  const [d] = await tx
    .insert(deals)
    .values({
      agencyId,
      companyId,
      contactId,
      pipelineId: stage.pipelineId,
      stageId: stage.id,
      title,
      valueCents,
      ...terms,
      ownerUserId: null,
      createdBy: by.id,
      status: 'won',
      // the clock of `stores.sending_since`
      closedAt: sql`clock_timestamp()`,
      position: await topPosition(tx, stage.id),
    })
    .returning({ id: deals.id });
  if (!d) throw new Error('deal insert returned nothing');
  await tx.insert(items).values(
    o.items.map((i) => ({
      ...i,
      agencyId,
      companyId,
      dealId: d.id,
      pricedAt: i.pricedAt ?? sql`clock_timestamp()`,
    })),
  );
  await audit(tx, by, {
    agencyId,
    companyId,
    targetType: 'deal',
    targetId: d.id,
    action: 'deal.create',
    detail: { title, stage: stage.name, valueCents, won: true },
  });
  return { agencyId, companyId, dealId: d.id, contactId };
}

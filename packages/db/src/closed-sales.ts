import { eq, inArray, sql } from 'drizzle-orm';
import type { Tx } from './client.js';
import { assertMember } from './contacts.js';
import { type Actor, InboxError } from './inbox.js';
import { contacts, storeOrders } from './schema.js';
import { goingOn, type OrderView, ofSale, orderViews, saleRank } from './store-orders.js';

// What a contact bought (88-chat-sales-panel, AD-108): the deals that ended and the orders of the store
// in one list. An order stands on its own unless it is the one that speaks for a closed deal of the list.

export const SALES_PAGE = 20;

export type ClosedSale =
  | {
      kind: 'deal';
      id: string;
      title: string;
      valueCents: number | null;
      status: 'won' | 'lost';
      at: string;
      /** The deal's page says that it needs attention. */
      trouble: boolean;
      /** Where its sale is in the store, once the store answered for it as it stands. */
      saleState: string | null;
      /** The order that speaks for it (71-store-orders criterion 21). */
      order: OrderView | null;
    }
  | { kind: 'order'; id: string; at: string; order: OrderView };

export interface ClosedSales {
  /** Open deals and orders on their way, each once. */
  goingOn: number;
  items: ClosedSale[];
  total: number;
  page: number;
  pageSize: number;
}

interface Row extends Record<string, unknown> {
  kind: 'deal' | 'order';
  id: string;
  at: string | Date;
  order_id: string | null;
  title: string | null;
  value_cents: string | number | null;
  status: 'won' | 'lost' | null;
  trouble: boolean;
  sale_state: string | null;
}

/** Same rules as the status of `dealSale`, over `deals d`: null when there is no sale to speak of. */
const SALE = sql`
  select
    case
      when x.settled and r.code is not null then d.status = 'won'
      when x.settled or (r.quiet_version = r.version and x.code is null) then r.problem is not null
      when not (s.active and s.sending) then d.status = 'won'
      else r.next_at is null
    end as trouble,
    case when r.won and r.code is null and (x.settled or r.quiet_version = r.version)
      then r.state end as sale_state
  from deal_sales r
  join stores s on s.id = r.store_id and r.started_at >= s.site_since
  cross join lateral (select r.settled_version >= r.version as settled,
    coalesce(r.code, case when r.settled_version < r.version and s.hold_until > now()
      then s.hold_code end) as code) x
  where r.deal_id = d.id and (r.won or r.tried_at is not null)`;

/** `GET /contacts/:id/sales`. */
export async function contactSales(
  tx: Tx,
  actor: Actor,
  contactId: string,
  pageNumber = 1,
): Promise<ClosedSales> {
  const page = Math.max(1, Math.floor(pageNumber));
  const [c] = await tx
    .select({ companyId: contacts.companyId })
    .from(contacts)
    .where(eq(contacts.id, contactId));
  if (!c) throw new InboxError(404, 'not_found');
  assertMember(actor, c.companyId);
  const mine = sql`mine as (
    select d.*, (select o.id from store_orders o where ${ofSale(sql`d.id`, sql`d.company_id`)}
      order by ${saleRank} limit 1) as order_id
    from deals d where d.contact_id = ${contactId}::uuid)`;
  const ordersOf = sql`from store_orders where company_id = ${c.companyId}::uuid
    and contact_id = ${contactId}::uuid`;
  const spokenFor = (which: 'open' | 'closed') =>
    sql`exists (select 1 from mine d where d.order_id = store_orders.id
      and (d.status = 'open') = ${which === 'open'})`;
  const [n] = await tx.execute<{ total: number; going_on: number }>(sql`with ${mine} select
    ((select count(*) from mine where status <> 'open')
      + (select count(*) ${ordersOf} and not ${spokenFor('closed')}))::int as total,
    ((select count(*) from mine where status = 'open')
      + (select count(*) ${ordersOf} and ${goingOn} and not ${spokenFor('open')}))::int as going_on`);
  const rows = await tx.execute<Row>(sql`with ${mine},
    page as (
      select 'deal' as kind, id, coalesce(closed_at, updated_at) as at, order_id
        from mine where status <> 'open'
      union all
      select 'order', id, ordered_at, id ${ordersOf} and not ${spokenFor('closed')}
      order by at desc, id desc
      limit ${SALES_PAGE} offset ${(page - 1) * SALES_PAGE})
    select page.*, d.title, d.value_cents, d.status, coalesce(sale.trouble, false) as trouble,
      sale.sale_state
    from page left join deals d on page.kind = 'deal' and d.id = page.id
    left join lateral (${SALE}) sale on true
    order by page.at desc, page.id desc`);
  const ids = [...rows].flatMap((r) => r.order_id ?? []);
  const orders = ids.length ? await orderViews(tx, inArray(storeOrders.id, ids)) : [];
  const orderOf = new Map(orders.map((o) => [o.id, o]));
  const items = [...rows].flatMap((r): ClosedSale[] => {
    const at = new Date(r.at).toISOString();
    const order = orderOf.get(r.order_id ?? '') ?? null;
    if (r.kind === 'order') return order ? [{ kind: 'order', id: r.id, at, order }] : [];
    return [
      {
        kind: 'deal',
        id: r.id,
        title: r.title ?? '',
        valueCents: r.value_cents === null ? null : Number(r.value_cents),
        status: r.status === 'lost' ? 'lost' : 'won',
        at,
        trouble: r.trouble,
        saleState: r.sale_state,
        order,
      },
    ];
  });
  return { goingOn: n?.going_on ?? 0, items, total: n?.total ?? 0, page, pageSize: SALES_PAGE };
}

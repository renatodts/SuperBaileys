import { eq, inArray, type SQL, sql } from 'drizzle-orm';
import type { Tx } from './client.js';
import { assertMember, fold, foldSql } from './contacts.js';
import { getCurrency } from './currency.js';
import { type Actor, InboxError } from './inbox.js';
import { contacts, storeOrders, workspaces } from './schema.js';
import {
  goingOn,
  type OrderView,
  ofSale,
  orderViews,
  saleRank,
  saleReturned,
  workspaceStore,
} from './store-orders.js';
import { escapeLike } from './text.js';

// What a contact bought (88-chat-sales-panel, AD-108) and what a workspace sold (92-sales-tabs, AD-112): the
// deals that ended and the orders of the store in one list. An order stands on its own unless it is the
// one that speaks for a closed deal of the list.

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
      when x.settled or (r.quiet_version = r.version and x.code is null) then x.problem is not null
      when not (s.active and s.sending) then d.status = 'won'
      else r.next_at is null
    end as trouble,
    case when r.won and r.code is null and (x.settled or r.quiet_version = r.version)
      then r.state end as sale_state,
    r.won as in_store
  from deal_sales r
  join stores s on s.id = r.store_id and r.started_at >= s.site_since
  cross join lateral (select r.settled_version >= r.version as settled,
    coalesce(r.code, case when r.settled_version < r.version and s.hold_until > now()
      then s.hold_code end) as code,
    -- as dealSale tells it: with its order given back, a sale that does not match it is no trouble
    case when r.problem = 'changed_after_order' and ${saleReturned(sql`d.id`, sql`d.workspace_id`)}
      then null else r.problem end as problem) x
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
    .select({ workspaceId: contacts.workspaceId })
    .from(contacts)
    .where(eq(contacts.id, contactId));
  if (!c) throw new InboxError(404, 'not_found');
  assertMember(actor, c.workspaceId);
  const mine = sql`mine as (
    select d.*, (select o.id from store_orders o where ${ofSale(sql`d.id`, sql`d.workspace_id`)}
      order by ${saleRank} limit 1) as order_id
    from deals d where d.contact_id = ${contactId}::uuid)`;
  const ordersOf = sql`from store_orders where workspace_id = ${c.workspaceId}::uuid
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

// ------------------------------------------------------------------ of a workspace (92-sales-tabs)

export const SALE_STATES = [
  'attention',
  'paid',
  'link',
  'waiting',
  'returned',
  'canceled',
  'sending',
  'done',
  'other',
] as const;
export type SaleState = (typeof SALE_STATES)[number];
/** `none`: orders somebody can give a contact, whatever their state; not the ones whose buyer was erased. */
export type SaleFilter = SaleState | 'none';

export interface WorkspaceSale {
  kind: 'deal' | 'order';
  id: string;
  at: string;
  state: SaleState;
  /** The deal, or the one whose sale brought the order; null for a purchase on the site. */
  deal: { id: string; title: string; status: 'open' | 'won' | 'lost' } | null;
  /** The value of a deal, the total of an order that stands alone. */
  valueCents: number | null;
  contact: { id: string; name: string | null; phone: string | null } | null;
  owner: string | null;
  /** It began in a conversation. */
  inConversation: boolean;
  /** Who asked for it in the store's panel, whoever changed it later. */
  askedBy: string | null;
  /** The order carries no sale of ours. */
  site: boolean;
  trouble: boolean;
  order: OrderView | null;
}

export interface SalesMonth {
  team: number;
  site: number;
  /** Paid in a currency that is not the platform's: never added to the others. */
  others?: { currency: string; cents: number }[];
}

export interface WorkspaceSales {
  items: WorkspaceSale[];
  total: number;
  page: number;
  pageSize: number;
  /** These three with page 1 only. */
  counts?: Record<SaleFilter | 'all', number>;
  /** What came in this month where the workspace is; the filters do not change it. */
  month?: SalesMonth;
  /** The workspace has a store; one that is removed takes its orders with it. */
  store?: boolean;
}

export interface WorkspaceSaleFilters {
  state?: SaleFilter;
  ownerId?: string;
  contact?: string;
  q?: string;
}

/** The customer can finish the purchase with the link right now: `usable` of deal-sales.ts, over `deals d`. */
const LINK_OPEN = sql`exists (select 1 from deal_sales r
  join stores s on s.id = r.store_id and r.started_at >= s.site_since
  where r.deal_id = d.id and d.status = 'won' and r.won and not r.pending and r.problem is null
    and r.state = 'waiting' and r.link is not null
    and (r.settled_version >= r.version and r.code is null
      or r.settled_version < r.version and r.quiet_version = r.version))`;

/** The link as it is now left for the customer: `sent` of deal-sales.ts and not `old`, over `deals d`. */
const LINK_SENT = sql`(
  exists (select 1 from audit_log a
    left join messages m on m.id = (a.detail ->> 'messageId')::uuid
    where a.target_id = d.id and a.action = 'deal.link_send' and a.target_type = 'deal'
      and m.status is distinct from 'failed' and a.created_at >= n.news)
  or exists (select 1 from store_messages t join messages m on m.id = t.chat_message_id
    where t.workspace_id = d.workspace_id and t.sale_id = d.id::text and t.purpose = 'sale_link'
      and t.status = 'sent' and m.created_at >= n.news))`;

const paidOrder = (o: SQL) => sql`${o}.status = 'paid'`;
const orderNeedsLook = (o: SQL) => sql`(${paidOrder(o)} and (${o}.withdrawal_asked_at is not null
  or ${o}.data ->> 'stage' = 'undelivered'))`;

/** The state of an order alone, and of a deal once its sale has nothing more to say. */
const orderEnd = (o: SQL) => sql`
  when ${o}.status = 'canceled' and ${o}.was_paid then 'returned'
  when ${o}.status in ('expired', 'canceled') then 'canceled'`;

/**
 * Every row of the list of a workspace, with the one state that the row, the filters and the counts use
 * (criteria 2 and 3).
 */
const workspaceRows = (workspaceId: string) => sql`
  closed as materialized (
    select d.id, d.title, d.status, d.value_cents, d.contact_id, d.owner_user_id, d.conversation_id,
      d.closed_at, coalesce(d.closed_at, d.updated_at) as at, o.id as order_id, o.contact_id as order_contact,
      coalesce(sale.trouble, false) as trouble, sale.sale_state,
      coalesce(sale.in_store, false) as in_store,
      case
        when coalesce(sale.trouble, false) or ${orderNeedsLook(sql`o`)} then 'attention'
        when ${paidOrder(sql`o`)} or (o.id is null and sale.sale_state = 'ordered') then 'paid'
        when link.open and not link.sent then 'link'
        when o.status = 'awaiting_payment' or sale.sale_state in ('waiting', 'paying') then 'waiting'
        ${orderEnd(sql`o`)}
        when o.id is null and sale.sale_state = 'canceled' then 'canceled'
        when o.id is null and sale.in_store and sale.sale_state is null then 'sending'
        when o.id is null and sale.in_store is not true then 'done'
        else 'other' end as state
    from deals d
    left join lateral (${SALE}) sale on true
    left join lateral (select o.* from store_orders o
      where ${ofSale(sql`d.id`, sql`d.workspace_id`)} order by ${saleRank} limit 1) o on true
    cross join lateral (select coalesce(greatest(d.closed_at,
      (select r.renewed_at from deal_sales r where r.deal_id = d.id)), '-infinity') as news) n
    left join lateral (select true as open, ${LINK_SENT} as sent where ${LINK_OPEN}) link on true
    where d.workspace_id = ${workspaceId}::uuid
      and (d.status = 'won' or d.status = 'lost' and coalesce(sale.trouble, false))),
  listed as materialized (
    select 'deal' as kind, id, at, state, id as deal_id, title, status, value_cents, contact_id,
      order_contact, owner_user_id, conversation_id, order_id, false as site, trouble
    from closed
    union all
    select 'order', o.id, o.ordered_at,
      case when ${orderNeedsLook(sql`o`)} then 'attention'
        when ${paidOrder(sql`o`)} then 'paid'
        when o.status = 'awaiting_payment' then 'waiting'
        ${orderEnd(sql`o`)}
        else 'other' end,
      d.id, d.title, d.status, (o.data ->> 'totalCents')::bigint, o.contact_id,
      null, d.owner_user_id, d.conversation_id, o.id, o.sale_id is null, false
    from store_orders o
    left join deals d on d.id::text = o.sale_id and d.workspace_id = o.workspace_id
    where o.workspace_id = ${workspaceId}::uuid
      and not exists (select 1 from closed where closed.order_id = o.id))`;

/** Everything but the state, over `listed l`, its order `o` and its contact `c`. */
function saleFilters(f: WorkspaceSaleFilters): SQL {
  const conds = [sql`true`];
  if (f.ownerId) conds.push(sql`l.owner_user_id = ${f.ownerId}::uuid`);
  if (f.contact) {
    conds.push(sql`(l.contact_id = ${f.contact}::uuid or l.order_contact = ${f.contact}::uuid)`);
  }
  const q = (f.q ?? '').trim();
  if (q) {
    const like = `%${escapeLike(fold(q))}%`;
    const buyer = sql`o.data -> 'customer'`;
    const found = [
      sql`${foldSql(sql`l.title`)} like ${like}`,
      sql`${foldSql(sql`c.name`)} like ${like}`,
      sql`${foldSql(sql`${buyer} ->> 'name'`)} like ${like}`,
    ];
    const digits = q.replace(/\D/g, '');
    if (digits.length >= 3) {
      const some = `%${digits}%`;
      found.push(
        sql`c.phone like ${some}`,
        sql`regexp_replace(${buyer} ->> 'whatsapp', '[^0-9]', '', 'g') like ${some}`,
      );
    }
    if (/^#?\d+$/.test(q)) found.push(sql`o.number::text = ${digits}`);
    conds.push(sql`(${sql.join(found, sql` or `)})`);
  }
  return sql.join(conds, sql` and `);
}

const stateSql = (state: SaleFilter) =>
  state === 'none'
    ? sql`(l.kind = 'order' and l.contact_id is null and o.contact_via is distinct from 'erased')`
    : sql`l.state = ${state}`;

interface WorkspaceRow extends Record<string, unknown> {
  kind: 'deal' | 'order';
  id: string;
  at: string | Date;
  state: SaleState;
  deal_id: string | null;
  title: string | null;
  status: 'open' | 'won' | 'lost' | null;
  value_cents: string | number | null;
  contact_id: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  owner_name: string | null;
  conversation_id: string | null;
  asked_by: string | null;
  order_id: string | null;
  site: boolean;
  trouble: boolean;
  total: number;
}

/** `GET /sales`: what a workspace sold, with what each sale still needs. */
export async function workspaceSales(
  tx: Tx,
  actor: Actor,
  workspaceId: string,
  filters: WorkspaceSaleFilters = {},
  pageNumber = 1,
): Promise<WorkspaceSales> {
  assertMember(actor, workspaceId);
  const page = Math.max(1, Math.floor(pageNumber));
  const from = sql`listed l
    left join contacts c on c.id = l.contact_id
    left join store_orders o on o.id = l.order_id`;
  const others = saleFilters(filters);
  const rows = await tx.execute<WorkspaceRow>(sql`with ${workspaceRows(workspaceId)},
    page as (
      select l.*, c.name as contact_name, c.phone as contact_phone, (count(*) over ())::int as total
      from ${from}
      where ${others} and ${filters.state ? stateSql(filters.state) : sql`true`}
      order by l.at desc, l.id desc
      limit ${SALES_PAGE} offset ${(page - 1) * SALES_PAGE})
    select page.*, u.name as owner_name,
      (select r.requested_by from store_requests r where r.deal_id = page.deal_id and r.kind = 'create'
        order by r.created_at limit 1) as asked_by
    from page left join users u on u.id = page.owner_user_id
    order by page.at desc, page.id desc`);
  const countSales = async () => {
    const [n] = await tx.execute<Record<SaleFilter | 'all', number>>(sql`
      with ${workspaceRows(workspaceId)}
      select count(*)::int as "all", ${sql.join(
        [...SALE_STATES, 'none' as const].map(
          (s) => sql`(count(*) filter (where ${stateSql(s)}))::int as ${sql.identifier(s)}`,
        ),
        sql`, `,
      )} from ${from} where ${others}`);
    return n as Record<SaleFilter | 'all', number>;
  };
  const ids = [...rows].flatMap((r) => r.order_id ?? []);
  const orders = ids.length ? await orderViews(tx, inArray(storeOrders.id, ids)) : [];
  const orderOf = new Map(orders.map((o) => [o.id, o]));
  const first =
    page === 1
      ? {
          counts: await countSales(),
          month: await monthOf(tx, workspaceId),
          store: (await workspaceStore(tx, workspaceId)) !== null,
        }
      : {};
  return {
    items: [...rows].map((r) => ({
      kind: r.kind,
      id: r.id,
      at: new Date(r.at).toISOString(),
      state: r.state,
      deal: r.deal_id ? { id: r.deal_id, title: r.title ?? '', status: r.status ?? 'won' } : null,
      valueCents: r.value_cents === null ? null : Number(r.value_cents),
      contact: r.contact_id
        ? { id: r.contact_id, name: r.contact_name, phone: r.contact_phone }
        : null,
      owner: r.owner_name,
      inConversation: r.conversation_id !== null,
      askedBy: r.asked_by,
      site: r.site,
      trouble: r.trouble,
      order: orderOf.get(r.order_id ?? '') ?? null,
    })),
    // a page past the end has no row to say it
    total: rows[0]?.total ?? (page - 1) * SALES_PAGE,
    page,
    pageSize: SALES_PAGE,
    ...first,
  };
}

/**
 * What is paid now, by the day it was paid (criterion 5). A sale without an order here counts by the day it
 * closed, unless another order of it is paid: that one already counts. An order in another currency than the
 * platform's is never added to them: `others` has a sum for each (129-store-currency criterion 7).
 */
async function monthOf(tx: Tx, workspaceId: string): Promise<SalesMonth> {
  const [co] = await tx
    .select({ timezone: workspaces.timezone })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  const zone = co?.timezone ?? 'UTC';
  const inMonth = (at: SQL) =>
    sql`${at} >= (date_trunc('month', now() at time zone ${zone}::text) at time zone ${zone}::text)
      and ${at} < ((date_trunc('month', now() at time zone ${zone}::text) + interval '1 month') at time zone ${zone}::text)`;
  const currency = await getCurrency(tx);
  const sums = await tx.execute<{
    currency: string;
    team: string | number;
    site: string | number;
  }>(sql`
    with ${workspaceRows(workspaceId)},
    paid as (
      select coalesce(o.data ->> 'currency', 'BRL') as currency, o.sale_id is null as site, greatest(0, coalesce((o.data ->> 'totalCents')::bigint, 0)
        - coalesce((o.data -> 'refund' ->> 'cents')::bigint, 0)) as cents
      from store_orders o where o.workspace_id = ${workspaceId}::uuid and o.status = 'paid'
        and ${inMonth(sql`coalesce((o.data ->> 'paidAt')::timestamptz, o.ordered_at)`)}
      union all
      select ${currency}::text, false, coalesce(value_cents, 0) from closed
      where status = 'won' and order_id is null and (sale_state = 'ordered' or not in_store)
        -- sent to the store of before, at another address or in another currency, and never paid there
        and not exists (select 1 from deal_sales r join stores s on s.id = r.store_id
          where r.deal_id = closed.id and r.won and r.started_at < s.site_since
            and r.state is distinct from 'ordered')
        and ${inMonth(sql`closed_at`)}
        and not exists (select 1 from store_orders p where p.workspace_id = ${workspaceId}::uuid
          and p.sale_id = closed.id::text and p.status = 'paid'))
    select currency, coalesce(sum(cents) filter (where not site), 0) as team,
      coalesce(sum(cents) filter (where site), 0) as site from paid group by currency order by currency`);
  const now = sums.find((s) => s.currency === currency);
  const others = [...sums]
    .filter((s) => s.currency !== currency)
    .map((s) => ({ currency: s.currency, cents: Number(s.team) + Number(s.site) }))
    .filter((s) => s.cents > 0);
  return {
    team: Number(now?.team ?? 0),
    site: Number(now?.site ?? 0),
    ...(others.length ? { others } : {}),
  };
}

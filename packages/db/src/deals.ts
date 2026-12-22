import { DEAL_TITLE_MAX, DEAL_VALUE_MAX } from '@superbaileys/bot-engine';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { Tx } from './client.js';
import {
  assertCanManage,
  assertMember,
  canManageCrm,
  cut,
  fold,
  foldSql,
  lockDealFields,
  toDef,
} from './contacts.js';
import { dealProducts, hasDealItems } from './deal-items.js';
import { termChanges, termsOf, termsOnStatus } from './deal-terms.js';
import { parseFieldValue, sameValue } from './field-values.js';
import { type Actor, InboxError, listCompanyAssignees } from './inbox.js';
import {
  cleanText,
  companyFunnels,
  type DealChanged,
  ensurePipeline,
  lockStage,
  stagesOf,
} from './pipelines.js';
import {
  auditLog,
  companies,
  contacts,
  conversations,
  type customFields,
  dealFields,
  deals,
  pipelines,
  stages,
  users,
} from './schema.js';

import { companyStore, type DealPayment, paymentSql } from './store-orders.js';

// Sales funnel (09-sales, AD-029): every rule that decides what a user sees or may change lives
// here, so the db and api tests reach it. Routes call these inside `withTenant` (RLS, AD-003).
// Nothing here touches a queue or a conversation (criterion 35).

export const LOST_REASON_MAX = 200;
export const DEAL_PAGE = 50;

export type DealStatus = 'open' | 'won' | 'lost';

export interface DealItem {
  id: string;
  title: string;
  valueCents: number | null;
  status: DealStatus;
  stage: { id: string; name: string };
  /** The funnel its stage is in (63-sales-pipelines criterion 7). */
  pipeline: { id: string; name: string; isDefault: boolean };
  /** `YYYY-MM-DD`, a day of the company. */
  expectedCloseOn: string | null;
  /** Open, and that day has passed where the company is (criterion 9). */
  late: boolean;
  contact: { id: string; name: string | null; phone: string | null };
  owner: { id: string; name: string } | null;
  conversationId: string | null;
  updatedAt: string;
  closedAt: string | null;
}

export interface DealFilters {
  status?: DealStatus;
  /** Only deals owned by this user (criterion 22a, "Meus negócios"). */
  ownerId?: string;
  q?: string;
  /** Only deals of this contact (10-chat-voice-deals criterion 13a): by id, never by text. */
  contact?: string;
  /** Won deals of the store not paid yet, or paid and canceled later (71-store-orders 23-25). */
  payment?: DealPayment;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

// ------------------------------------------------------------------ validation

/** Integer cents 0..99 999 999 999, or null (criterion 8). */
export function checkValue(v: number | null): number | null {
  if (v === null) return null;
  if (!Number.isSafeInteger(v) || v < 0 || v > DEAL_VALUE_MAX) {
    throw new InboxError(400, 'invalid_request');
  }
  return v;
}

/** A real day as `YYYY-MM-DD`, or null (63-sales-pipelines criterion 9). */
export function checkDay(v: string | null): string | null {
  if (v === null) return null;
  const parsed = parseFieldValue({ type: 'date', options: [] }, v);
  if (!parsed.ok || typeof parsed.value !== 'string') throw new InboxError(400, 'invalid_request');
  return parsed.value;
}

/** Whether an open deal's day has passed in the company's time zone (criterion 9). */
export function isLate(
  d: { status: DealStatus; expectedCloseOn: string | null },
  timeZone: string,
  now = new Date(),
): boolean {
  if (d.status !== 'open' || !d.expectedCloseOn) return false;
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  return d.expectedCloseOn < today;
}

/** The only status changes the state diagram allows (PO condition 1, criterion 21b). */
export function canTransition(from: DealStatus, to: DealStatus): boolean {
  return (from === 'open' && to !== 'open') || (from !== 'open' && to === 'open');
}

function filterSql(f: DealFilters) {
  const conds = [];
  if (f.status) conds.push(sql`d.status = ${f.status}`);
  if (f.ownerId) conds.push(sql`d.owner_user_id = ${f.ownerId}::uuid`);
  if (f.contact) conds.push(sql`d.contact_id = ${f.contact}::uuid`);
  if (f.payment) conds.push(paymentSql(f.payment));
  const q = (f.q ?? '').trim();
  if (q) {
    const like = `%${escapeLike(fold(q))}%`;
    const text = sql`(${foldSql(sql`d.title`)} like ${like} or ${foldSql(sql`c.name`)} like ${like})`;
    const digits = q.replace(/\D/g, '');
    conds.push(digits.length >= 3 ? sql`(${text} or c.phone like ${`%${digits}%`})` : text);
  }
  return conds.length ? sql.join(conds, sql` and `) : sql`true`;
}

interface DealRow extends Record<string, unknown> {
  id: string;
  title: string;
  value_cents: string | number | null;
  status: DealStatus;
  stage_id: string;
  stage_name: string;
  pipeline_id: string;
  pipeline_name: string;
  pipeline_default: boolean;
  expected_close_on: string | null;
  timezone: string;
  contact_id: string;
  contact_name: string | null;
  contact_phone: string | null;
  owner_id: string | null;
  owner_name: string | null;
  conversation_id: string | null;
  updated_at: string | Date;
  closed_at: string | Date | null;
}

const iso = (v: string | Date) => (v instanceof Date ? v : new Date(v)).toISOString();

function toItem(r: DealRow): DealItem {
  return {
    id: r.id,
    title: r.title,
    valueCents: r.value_cents === null ? null : Number(r.value_cents),
    status: r.status,
    stage: { id: r.stage_id, name: r.stage_name },
    pipeline: { id: r.pipeline_id, name: r.pipeline_name, isDefault: r.pipeline_default },
    expectedCloseOn: r.expected_close_on,
    late: isLate({ status: r.status, expectedCloseOn: r.expected_close_on }, r.timezone),
    contact: { id: r.contact_id, name: r.contact_name, phone: r.contact_phone },
    owner: r.owner_id ? { id: r.owner_id, name: r.owner_name ?? '' } : null,
    conversationId: r.conversation_id,
    updatedAt: iso(r.updated_at),
    closedAt: r.closed_at ? iso(r.closed_at) : null,
  };
}

const DEAL_COLUMNS = sql`d.id, d.title, d.value_cents, d.status, d.stage_id, s.name as stage_name,
  d.contact_id, c.name as contact_name, c.phone as contact_phone, d.owner_user_id as owner_id,
  u.name as owner_name, d.conversation_id, d.updated_at, d.closed_at, d.pipeline_id,
  p.name as pipeline_name, p.is_default as pipeline_default,
  d.expected_close_on::text as expected_close_on, co.timezone`;
const DEAL_FROM = sql`deals d join stages s on s.id = d.stage_id join contacts c on c.id = d.contact_id
  join pipelines p on p.id = d.pipeline_id join companies co on co.id = d.company_id
  left join users u on u.id = d.owner_user_id`;

export interface BoardStage {
  id: string;
  name: string;
  position: number;
  count: number;
  valueCents: number;
  items: DealItem[];
  hasMore: boolean;
}

/**
 * The board (criteria 2-4, 21a, 22a): stages in order, each with the count and value total of
 * its deals under the filters (no value counts 0) and its first 50, newest change first.
 * The status filter defaults to `open`.
 */
export async function getBoard(
  tx: Tx,
  actor: Actor,
  companyId: string,
  filters: DealFilters,
  /** Absent: the company's default funnel. */
  pipelineId?: string,
): Promise<{
  company: { id: string; name: string };
  pipeline: { id: string; name: string };
  /** Every funnel, with how many deals match the filters (63-sales-pipelines criterion 5). */
  pipelines: { id: string; name: string; isDefault: boolean; count: number }[];
  stages: BoardStage[];
  canManage: boolean;
  /** The company has a store: its orders and their filters show (71-store-orders criterion 26). */
  store: boolean;
}> {
  assertMember(actor, companyId);
  const [co] = await tx
    .select({ id: companies.id, name: companies.name })
    .from(companies)
    .where(eq(companies.id, companyId));
  if (!co) throw new InboxError(404, 'not_found');
  const funnels = await companyFunnels(tx, companyId);
  const p = funnels.find((x) => (pipelineId ? x.id === pipelineId : x.isDefault));
  if (!p) throw new InboxError(404, 'pipeline_not_found');
  const list = await stagesOf(tx, p.id);
  const f = { ...filters, status: filters.status ?? 'open' };
  const where = filterSql(f);
  const counts = await tx.execute<{ pipeline_id: string; n: number }>(sql`
    select d.pipeline_id, count(*)::int as n
    from deals d join contacts c on c.id = d.contact_id
    where d.company_id = ${companyId}::uuid and ${where}
    group by d.pipeline_id
  `);
  const totals = await tx.execute<{ stage_id: string; n: number; total: string | number }>(sql`
    select d.stage_id, count(*)::int as n, coalesce(sum(d.value_cents), 0)::bigint as total
    from deals d join contacts c on c.id = d.contact_id
    where d.pipeline_id = ${p.id}::uuid and ${where}
    group by d.stage_id
  `);
  const rows = await tx.execute<DealRow>(sql`
    select * from (
      select ${DEAL_COLUMNS},
        d.position as sort_position,
        row_number() over (partition by d.stage_id order by d.position, d.id) as rn
      from ${DEAL_FROM}
      where d.pipeline_id = ${p.id}::uuid and ${where}
    ) x where x.rn <= ${DEAL_PAGE}
    order by x.sort_position, x.id
  `);
  const byStage = new Map<string, DealItem[]>();
  for (const r of rows) {
    const items = byStage.get(r.stage_id) ?? [];
    items.push(toItem(r));
    byStage.set(r.stage_id, items);
  }
  return {
    company: co,
    pipeline: { id: p.id, name: p.name },
    pipelines: funnels.map((x) => ({
      id: x.id,
      name: x.name,
      isDefault: x.isDefault,
      count: [...counts].find((n) => n.pipeline_id === x.id)?.n ?? 0,
    })),
    stages: list.map((s) => {
      const t = [...totals].find((x) => x.stage_id === s.id);
      const count = t?.n ?? 0;
      return {
        id: s.id,
        name: s.name,
        position: s.position,
        count,
        valueCents: Number(t?.total ?? 0),
        items: byStage.get(s.id) ?? [],
        hasMore: count > DEAL_PAGE,
      };
    }),
    canManage: canManageCrm(actor, companyId),
    store: (await companyStore(tx, companyId)) !== null,
  };
}

/**
 * One page of deals (criteria 4, 23, 24): of a stage (manual order, 48-screen-layout, status `open` by
 * default) or of a contact (every status unless asked; open first, then newest change).
 */
export async function listDeals(
  tx: Tx,
  actor: Actor,
  input: DealFilters & { stageId?: string; contactId?: string; page?: number },
): Promise<{
  items: DealItem[];
  total: number;
  /** Open deals over every page, same scope and filters as `total` (32-chat-deals-ids 1). */
  openTotal: number;
  page: number;
  pageSize: number;
}> {
  const page = Math.max(1, Math.floor(input.page ?? 1));
  let scope: ReturnType<typeof sql>;
  let order: ReturnType<typeof sql>;
  let f: DealFilters = input;
  if (input.stageId) {
    const [s] = await tx.select().from(stages).where(eq(stages.id, input.stageId));
    if (!s) throw new InboxError(404, 'not_found');
    assertMember(actor, s.companyId);
    scope = sql`d.stage_id = ${s.id}::uuid`;
    // 48-screen-layout criterion 24: the manual order of the stage
    order = sql`d.position, d.id`;
    f = { ...input, status: input.status ?? 'open' };
  } else if (input.contactId) {
    const [c] = await tx.select().from(contacts).where(eq(contacts.id, input.contactId));
    if (!c) throw new InboxError(404, 'not_found');
    assertMember(actor, c.companyId);
    scope = sql`d.contact_id = ${c.id}::uuid`;
    order = sql`(d.status <> 'open'), d.updated_at desc, d.id desc`;
  } else {
    throw new InboxError(400, 'invalid_request');
  }
  const where = filterSql(f);
  const [count] = await tx.execute<{ n: number; open: number }>(sql`
    select count(*)::int as n, (count(*) filter (where d.status = 'open'))::int as open
    from ${DEAL_FROM} where ${scope} and ${where}
  `);
  const rows = await tx.execute<DealRow>(sql`
    select ${DEAL_COLUMNS} from ${DEAL_FROM}
    where ${scope} and ${where}
    order by ${order}
    limit ${DEAL_PAGE} offset ${(page - 1) * DEAL_PAGE}
  `);
  return {
    items: [...rows].map(toItem),
    total: count?.n ?? 0,
    openTotal: count?.open ?? 0,
    page,
    pageSize: DEAL_PAGE,
  };
}

// ------------------------------------------------------------------ order (48-screen-layout)

/** Under this gap between two neighbours the stage is renumbered first (door 1, AD-064). */
export const POSITION_EPSILON = 1e-9;

/**
 * The position between two neighbours in a stage (`null` = no neighbour on that side), or null
 * when the gap is too small to split and the stage must be renumbered first.
 */
export function positionBetween(before: number | null, next: number | null): number | null {
  if (before === null) return next === null ? 0 : next - 1;
  if (next === null) return before + 1;
  if (next - before < POSITION_EPSILON) return null;
  return (before + next) / 2;
}

/** The top of a stage (criterion 25): its lowest position minus one, 0 when it is empty. */
export async function topPosition(tx: Tx, stageId: string, exceptId?: string): Promise<number> {
  const [r] = await tx.execute<{ p: number | string | null }>(sql`
    select min(position) as p from deals
    where stage_id = ${stageId}::uuid
      ${exceptId ? sql`and id <> ${exceptId}::uuid` : sql``}
  `);
  return r?.p === null || r?.p === undefined ? 0 : Number(r.p) - 1;
}

/**
 * Where `dealId` lands right after `after` in `stageId` (`null` = first), in the stage's order
 * over every status, so each status filter keeps its order (criteria 26-28, 30, 31). `after`
 * must be another deal of that stage, else 409 `order_changed` (a deal of another company is
 * invisible through RLS, so it answers the same). The caller holds the stage's lock.
 */
async function positionAfter(
  tx: Tx,
  stageId: string,
  dealId: string,
  after: string | null,
): Promise<number> {
  if (after === null) return topPosition(tx, stageId, dealId);
  for (let round = 0; round < 2; round++) {
    const [a] = await tx.execute<{ position: number | string }>(sql`
      select position from deals
      where id = ${after}::uuid and stage_id = ${stageId}::uuid and id <> ${dealId}::uuid
    `);
    if (!a) throw new InboxError(409, 'order_changed');
    const at = Number(a.position);
    const [n] = await tx.execute<{ position: number | string }>(sql`
      select position from deals
      where stage_id = ${stageId}::uuid and id <> ${dealId}::uuid
        and (position, id) > (${at}::double precision, ${after}::uuid)
      order by position, id limit 1
    `);
    const p = positionBetween(at, n ? Number(n.position) : null);
    if (p !== null) return p;
    // criterion 28: renumber the stage in its current order, then place again
    await tx.execute(sql`
      update deals d set position = o.rn from (
        select id, (row_number() over (order by position, id) - 1)::double precision as rn
        from deals where stage_id = ${stageId}::uuid and id <> ${dealId}::uuid
      ) o where o.id = d.id
    `);
  }
  throw new Error('deal position not found after renumbering');
}

// ------------------------------------------------------------------ deals

async function lockDeal(tx: Tx, id: string) {
  const [d] = await tx.select().from(deals).where(eq(deals.id, id)).for('update');
  if (!d) throw new InboxError(404, 'not_found');
  return d;
}

async function checkOwner(tx: Tx, companyId: string, ownerId: string): Promise<string> {
  const ok = (await listCompanyAssignees(tx, companyId)).some((u) => u.id === ownerId);
  if (!ok) throw new InboxError(422, 'invalid_owner');
  return ownerId;
}

async function checkConversation(tx: Tx, contactId: string, conversationId: string) {
  const [c] = await tx
    .select({ contactId: conversations.contactId })
    .from(conversations)
    .where(eq(conversations.id, conversationId));
  if (!c || c.contactId !== contactId) throw new InboxError(422, 'invalid_conversation');
}

/** A stage of any funnel of the company, with its funnel (63-sales-pipelines criterion 6). */
async function stageIn(tx: Tx, companyId: string, stageId: string) {
  const [s] = await tx
    .select({
      id: stages.id,
      name: stages.name,
      pipelineId: stages.pipelineId,
      pipelineName: pipelines.name,
    })
    .from(stages)
    .innerJoin(pipelines, eq(pipelines.id, stages.pipelineId))
    .where(and(eq(stages.id, stageId), eq(stages.companyId, companyId)));
  if (!s) throw new InboxError(422, 'invalid_stage');
  return s;
}

/** Holds a stage that was there when it was read: gone meanwhile answers 409 (criterion 10). */
async function holdStage(tx: Tx, stageId: string) {
  if (!(await lockStage(tx, stageId))) throw new InboxError(409, 'stage_gone');
}

const severalFunnels = async (tx: Tx, companyId: string) =>
  (
    await tx
      .select({ id: pipelines.id })
      .from(pipelines)
      .where(eq(pipelines.companyId, companyId))
      .limit(2)
  ).length > 1;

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
}

/** Where a person's new deal starts: the stage named, else the funnel's first one. */
async function newDealStage(tx: Tx, companyId: string, input: NewDeal) {
  await ensurePipeline(tx, companyId);
  const [p] = await tx
    .select()
    .from(pipelines)
    .where(
      and(
        eq(pipelines.companyId, companyId),
        input.pipelineId ? eq(pipelines.id, input.pipelineId) : eq(pipelines.isDefault, true),
      ),
    );
  if (!p) throw new InboxError(422, 'invalid_pipeline');
  if (input.stageId) {
    const stage = await stageIn(tx, companyId, input.stageId);
    if (input.pipelineId && stage.pipelineId !== p.id) {
      throw new InboxError(422, 'invalid_pipeline');
    }
    return stage;
  }
  const [first] = await stagesOf(tx, p.id);
  if (!first) throw new InboxError(422, 'invalid_stage');
  return { id: first.id, name: first.name, pipelineId: p.id, pipelineName: p.name };
}

/** Where a deal that nobody placed begins: the first stage of the default funnel. */
export const firstStage = (tx: Tx, companyId: string) =>
  newDealStage(tx, companyId, { contactId: '', title: '' });

/** `POST /deals` (criteria 7-12, 25, 26): an open deal, by default in the first stage. */
export async function createDeal(tx: Tx, actor: Actor, input: NewDeal): Promise<DealChanged> {
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, input.contactId));
  if (!c) throw new InboxError(404, 'not_found');
  assertMember(actor, c.companyId);
  // the insert's references take these locks anyway: taken before the stage's, in the order the
  // bot takes them, so the two never deadlock (57-flow-deal-step criterion 10a)
  if (input.conversationId) {
    await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, input.conversationId))
      .for('key share');
  }
  await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, c.id)).for('key share');
  const title = cleanText(input.title, DEAL_TITLE_MAX);
  const valueCents = checkValue(input.valueCents ?? null);
  const expectedCloseOn = checkDay(input.expectedCloseOn ?? null);
  const stage = await newDealStage(tx, c.companyId, input);
  if (input.conversationId) await checkConversation(tx, c.id, input.conversationId);
  const ownerId = input.ownerUserId === undefined ? actor.id : input.ownerUserId;
  if (ownerId) await checkOwner(tx, c.companyId, ownerId);
  await holdStage(tx, stage.id);
  const [d] = await tx
    .insert(deals)
    .values({
      agencyId: c.agencyId,
      companyId: c.companyId,
      pipelineId: stage.pipelineId,
      stageId: stage.id,
      contactId: c.id,
      conversationId: input.conversationId ?? null,
      title,
      valueCents,
      ownerUserId: ownerId,
      createdBy: actor.id,
      expectedCloseOn,
      position: await topPosition(tx, stage.id),
    })
    .returning({ id: deals.id });
  if (!d) throw new Error('deal insert returned nothing');
  await audit(tx, actor, {
    agencyId: c.agencyId,
    companyId: c.companyId,
    action: 'deal.create',
    targetType: 'deal',
    targetId: d.id,
    detail: {
      title,
      stage: stage.name,
      valueCents,
      ...((await severalFunnels(tx, c.companyId)) ? { pipeline: stage.pipelineName } : {}),
    },
  });
  return { agencyId: c.agencyId, companyId: c.companyId, dealId: d.id, contactId: c.id };
}

const dealFieldRows = (tx: Tx, companyId: string) =>
  tx
    .select()
    .from(dealFields)
    .where(eq(dealFields.companyId, companyId))
    .orderBy(asc(dealFields.position), asc(dealFields.id)) as unknown as Promise<
    (typeof customFields.$inferSelect)[]
  >;

/** `GET /deals/:id` (criteria 14, 32). */
export async function getDeal(tx: Tx, actor: Actor, id: string) {
  const [row] = await tx.execute<
    DealRow & {
      created_at: string | Date;
      custom_fields: unknown;
      discount_cents: string | number;
      shipping_cents: string | number | null;
      received_cents: string | number | null;
    }
  >(sql`
    select ${DEAL_COLUMNS}, d.created_at, d.lost_reason, d.company_id, d.custom_fields,
      d.discount_cents, d.shipping_cents, d.received_cents,
      co.name as company_name
    from ${DEAL_FROM}
    where d.id = ${id}::uuid
  `);
  if (!row) throw new InboxError(404, 'not_found');
  const companyId = String(row.company_id);
  assertMember(actor, companyId);
  const assignees = await listCompanyAssignees(tx, companyId);
  const item = toItem(row);
  const funnels = await companyFunnels(tx, companyId);
  return {
    ...item,
    company: { id: companyId, name: String(row.company_name) },
    lostReason: (row.lost_reason as string | null) ?? null,
    createdAt: iso(row.created_at),
    owner: item.owner
      ? { ...item.owner, active: assignees.some((u) => u.id === item.owner?.id) }
      : null,
    stages: funnels.find((p) => p.id === row.pipeline_id)?.stages ?? [],
    pipelines: funnels,
    fields: row.custom_fields as Record<string, unknown>,
    // 69-store-products: from the database alone, the store is read apart (criterion 20)
    products: await dealProducts(tx, actor, {
      id,
      companyId,
      status: item.status,
      discountCents: Number(row.discount_cents),
      shippingCents: row.shipping_cents === null ? null : Number(row.shipping_cents),
      receivedCents: row.received_cents === null ? null : Number(row.received_cents),
    }),
    definitions: (await dealFieldRows(tx, companyId)).map((f) => toDef(f)),
    canManage: canManageCrm(actor, companyId),
    assignees,
    canDelete: canManageCrm(actor, companyId),
  };
}

/** A move in words; both funnels only when they differ (criterion 6). */
export const moveDetail = (
  from: { name: string; pipelineId: string; pipelineName: string },
  to: { name: string; pipelineId: string; pipelineName: string },
) => ({
  from: from.name,
  to: to.name,
  ...(from.pipelineId !== to.pipelineId
    ? { fromPipeline: from.pipelineName, toPipeline: to.pipelineName }
    : {}),
});

export interface DealPatch {
  title?: string;
  valueCents?: number | null;
  ownerUserId?: string | null;
  stageId?: string;
  status?: DealStatus;
  lostReason?: string | null;
  conversationId?: string | null;
  /** The deal it lands right after in its (new) stage, null = first (48-screen-layout 26-31). */
  after?: string | null;
  /** `YYYY-MM-DD`; null clears it (63-sales-pipelines criterion 9). */
  expectedCloseOn?: string | null;
  /** Values by field key; null clears one (criterion 13). */
  fields?: Record<string, unknown>;
}

/**
 * `PATCH /deals/:id` (criteria 9, 11, 13, 18-21c). Writes only what changed, one audit row per
 * kind of change; returns null when nothing changed (no row, no event).
 */
export async function updateDeal(
  tx: Tx,
  actor: Actor,
  id: string,
  patch: DealPatch,
): Promise<DealChanged | null> {
  if (patch.after === id) throw new InboxError(400, 'invalid_request');
  if (patch.fields) {
    // before any row, as the deletion of a field does (criterion 14)
    const [cur] = await tx.select({ co: deals.companyId }).from(deals).where(eq(deals.id, id));
    if (!cur) throw new InboxError(404, 'not_found');
    await lockDealFields(tx, cur.co, 'save');
  }
  // A move locks its target stage before the deal (lock order of AD-064).
  let locked: string | undefined;
  if (patch.stageId !== undefined || patch.after !== undefined) {
    const [cur] = await tx.select().from(deals).where(eq(deals.id, id));
    if (!cur) throw new InboxError(404, 'not_found');
    assertMember(actor, cur.companyId);
    locked = patch.stageId ?? cur.stageId;
    await stageIn(tx, cur.companyId, locked);
    await holdStage(tx, locked);
  }
  const d = await lockDeal(tx, id);
  assertMember(actor, d.companyId);
  // the deal changed stage between the read and its lock: its place is no longer known
  if (locked !== undefined && patch.stageId === undefined && d.stageId !== locked) {
    throw new InboxError(409, 'order_changed');
  }
  const set: Partial<typeof deals.$inferInsert> = {};
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  const rows: { action: string; detail: Record<string, unknown> }[] = [];

  if (patch.title !== undefined) {
    const title = cleanText(patch.title, DEAL_TITLE_MAX);
    if (title !== d.title) {
      set.title = title;
      changes.title = { from: d.title, to: title };
    }
  }
  if (patch.valueCents !== undefined) {
    // 69-store-products criterion 18: the value is the sum of the products
    if (await hasDealItems(tx, id)) throw new InboxError(409, 'value_from_products');
    const v = checkValue(patch.valueCents);
    if (v !== d.valueCents) {
      set.valueCents = v;
      changes.valueCents = { from: d.valueCents, to: v };
    }
  }
  if (patch.expectedCloseOn !== undefined) {
    const day = checkDay(patch.expectedCloseOn);
    if (day !== d.expectedCloseOn) {
      set.expectedCloseOn = day;
      changes.expectedCloseOn = { from: d.expectedCloseOn, to: day };
    }
  }
  if (patch.ownerUserId !== undefined && patch.ownerUserId !== d.ownerUserId) {
    // An unchanged owner is never re-validated (break H3).
    if (patch.ownerUserId) await checkOwner(tx, d.companyId, patch.ownerUserId);
    const names = await tx
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(
        sql`${users.id} in (${d.ownerUserId ?? null}::uuid, ${patch.ownerUserId ?? null}::uuid)`,
      );
    const nameOf = (uid: string | null) => names.find((u) => u.id === uid)?.name ?? null;
    set.ownerUserId = patch.ownerUserId;
    changes.owner = { from: nameOf(d.ownerUserId), to: nameOf(patch.ownerUserId) };
  }
  if (patch.conversationId !== undefined && patch.conversationId !== d.conversationId) {
    if (patch.conversationId) await checkConversation(tx, d.contactId, patch.conversationId);
    set.conversationId = patch.conversationId;
    changes.conversation = { from: d.conversationId, to: patch.conversationId };
  }
  if (Object.keys(changes).length) rows.push({ action: 'deal.update', detail: { changes } });
  if (patch.fields && Object.keys(patch.fields).length > 0) {
    // one line per field, by its label, apart from the built-in changes (criterion 13)
    const defs = await dealFieldRows(tx, d.companyId);
    const next = { ...(d.customFields as Record<string, unknown>) };
    for (const [key, raw] of Object.entries(patch.fields)) {
      const row = defs.find((f) => f.key === key);
      if (!row) throw new InboxError(422, 'invalid_field', { key });
      const def = toDef(row);
      const before = next[key] ?? null;
      const parsed = parseFieldValue(def, raw, before);
      if (!parsed.ok) throw new InboxError(422, 'invalid_field', { key, label: def.label });
      if (sameValue(before, parsed.value)) continue;
      if (parsed.value === null) delete next[key];
      else next[key] = parsed.value;
      set.customFields = next;
      rows.push({
        action: 'deal.update',
        detail: { field: def.label, type: def.type, from: cut(before), to: cut(parsed.value) },
      });
    }
  }

  const newStage = patch.stageId !== undefined && patch.stageId !== d.stageId;
  if (newStage) {
    const to = await stageIn(tx, d.companyId, patch.stageId as string);
    const from = await stageIn(tx, d.companyId, d.stageId);
    set.stageId = to.id;
    // the funnel always follows the stage (63-sales-pipelines criterion 6)
    set.pipelineId = to.pipelineId;
    rows.push({ action: 'deal.move', detail: moveDetail(from, to) });
  }
  // 48-screen-layout criteria 26-28: a place in the stage; a new stage alone puts it on top.
  // The stage's lock, taken above, serialises moves into it.
  if (newStage || patch.after !== undefined) {
    const target = set.stageId ?? d.stageId;
    set.position =
      patch.after !== undefined
        ? await positionAfter(tx, target, id, patch.after)
        : await topPosition(tx, target, id);
  }

  const status = patch.status ?? d.status;
  if (patch.status !== undefined) {
    if (!canTransition(d.status, patch.status)) throw new InboxError(422, 'invalid_transition');
  }
  // A lost reason only on a deal that ends lost (PO condition 2).
  let reason: string | null | undefined;
  if (patch.lostReason !== undefined) {
    if (status !== 'lost') throw new InboxError(400, 'invalid_request');
    reason = patch.lostReason === null ? null : cleanText(patch.lostReason, LOST_REASON_MAX);
  }
  if (patch.status !== undefined) {
    set.status = patch.status;
    set.closedAt = patch.status === 'open' ? null : new Date();
    set.lostReason = patch.status === 'lost' ? (reason ?? null) : null;
    rows.push({
      action: 'deal.status',
      detail: { from: d.status, to: patch.status, ...(reason ? { reason } : {}) },
    });
    // 70-store-sale-link: what winning or reopening does to a deal with products
    const after = await termsOnStatus(tx, d, patch.status);
    if (after) {
      Object.assign(set, after);
      const terms = termChanges(termsOf(d), termsOf({ ...d, ...after }));
      const valueCents = { from: d.valueCents, to: after.valueCents };
      if (Object.keys(terms).length) {
        rows.push({ action: 'deal.terms', detail: { changes: terms, valueCents } });
      } else if (valueCents.from !== valueCents.to) {
        rows.push({ action: 'deal.update', detail: { changes: { valueCents } } });
      }
    }
  } else if (reason !== undefined && reason !== d.lostReason) {
    set.lostReason = reason;
    rows.push({
      action: 'deal.update',
      detail: { changes: { lostReason: { from: d.lostReason, to: reason } } },
    });
  }

  if (rows.length === 0) {
    if (set.position === undefined || set.position === d.position) return null;
    // a move inside the stage: no audit row and the deal's last change stays (criteria 26, 29)
    await tx.update(deals).set({ position: set.position }).where(eq(deals.id, id));
    return { agencyId: d.agencyId, companyId: d.companyId, dealId: id, contactId: d.contactId };
  }
  await tx
    .update(deals)
    .set({ ...set, updatedAt: new Date() })
    .where(eq(deals.id, id));
  for (const r of rows) {
    await audit(tx, actor, {
      agencyId: d.agencyId,
      companyId: d.companyId,
      action: r.action,
      targetType: 'deal',
      targetId: id,
      detail: r.detail,
    });
  }
  return { agencyId: d.agencyId, companyId: d.companyId, dealId: id, contactId: d.contactId };
}

/** `DELETE /deals/:id` (criterion 31): admins and masters only. */
export async function deleteDeal(tx: Tx, actor: Actor, id: string): Promise<DealChanged> {
  const d = await lockDeal(tx, id);
  assertCanManage(actor, d.companyId);
  await tx.delete(deals).where(eq(deals.id, id));
  await audit(tx, actor, {
    agencyId: d.agencyId,
    companyId: d.companyId,
    action: 'deal.delete',
    targetType: 'deal',
    targetId: id,
    detail: { title: d.title },
  });
  return { agencyId: d.agencyId, companyId: d.companyId, dealId: id, contactId: d.contactId };
}

export interface DealActivity {
  id: string;
  action: string;
  actorName: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

/** The deal's history (criterion 22): its audit rows, newest first, 50 at a time. */
export async function dealActivity(
  tx: Tx,
  actor: Actor,
  id: string,
  before?: string,
): Promise<{ items: DealActivity[]; nextCursor: string | null }> {
  const [d] = await tx.select().from(deals).where(eq(deals.id, id));
  if (!d) throw new InboxError(404, 'not_found');
  assertMember(actor, d.companyId);
  const conds = [eq(auditLog.targetType, 'deal'), eq(auditLog.targetId, id)];
  if (before) {
    conds.push(
      sql`(${auditLog.createdAt}, ${auditLog.id}) < (select a2.created_at, a2.id from audit_log a2 where a2.id = ${before}::uuid)`,
    );
  }
  const rows = await tx
    .select()
    .from(auditLog)
    .where(and(...conds))
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(DEAL_PAGE + 1);
  const page = rows.slice(0, DEAL_PAGE);
  const last = page[page.length - 1];
  return {
    items: page.map((a) => ({
      id: a.id,
      action: a.action,
      actorName: a.actorName,
      detail: a.detail as Record<string, unknown>,
      createdAt: a.createdAt.toISOString(),
    })),
    nextCursor: rows.length > DEAL_PAGE && last ? last.id : null,
  };
}

/** `GET /companies/:id/assignees`: who a deal of the company may be owned by. */
export async function companyAssignees(tx: Tx, actor: Actor, companyId: string) {
  assertMember(actor, companyId);
  return listCompanyAssignees(tx, companyId);
}

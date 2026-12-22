import { type FieldDef, type FieldType, fieldValueLabel } from './crm';
import { numberText, storedDayText } from './dates';
import type { Translate } from './i18n';
import { decimalMark, plainNumber } from './i18n/numbers';
import { joinNames } from './join-names';
import { yesNoText } from './server-text';
import type { DealProducts } from './store';

// Sales funnel (09-sales) browser-side types and presentation helpers. Rules stay in the api.

export type DealStatus = 'open' | 'won' | 'lost';

export interface DealItem {
  id: string;
  title: string;
  valueCents: number | null;
  status: DealStatus;
  stage: { id: string; name: string };
  pipeline: { id: string; name: string; isDefault: boolean };
  /** `YYYY-MM-DD`, a day of the company; `late` is the api's (63-sales-pipelines criterion 9). */
  expectedCloseOn: string | null;
  late: boolean;
  contact: { id: string; name: string | null; phone: string | null };
  owner: { id: string; name: string } | null;
  conversationId: string | null;
  updatedAt: string;
  closedAt: string | null;
}

/** A funnel with its stages, in order (`GET /companies/:id/pipelines`). */
export interface Funnel {
  id: string;
  name: string;
  isDefault: boolean;
  stages: { id: string; name: string }[];
}

/** One of the board's funnels, with how many deals match its filters. */
export interface FunnelCount {
  id: string;
  name: string;
  isDefault: boolean;
  count: number;
}

export interface BoardStage {
  id: string;
  name: string;
  position: number;
  count: number;
  valueCents: number;
  items: DealItem[];
  hasMore: boolean;
}

export interface Board {
  company: { id: string; name: string };
  pipeline: { id: string; name: string };
  pipelines: FunnelCount[];
  stages: BoardStage[];
  canManage: boolean;
  /** The company has a store (71-store-orders criteria 20, 26). */
  store: boolean;
}

/** Won deals by how their order went in the store (71-store-orders criteria 23-25). */
export type DealPayment = 'unpaid' | 'canceled';

export const paymentFilters = (tr: Translate): { id: DealPayment; label: string }[] => [
  { id: 'unpaid', label: tr('orders.notPaidYet') },
  { id: 'canceled', label: tr('orders.paidAndCanceled') },
];

export interface DealPage {
  items: DealItem[];
  total: number;
  /** Open deals over every page; the chat's "Negócios" number (32-chat-deals-ids 1). */
  openTotal: number;
  page: number;
  pageSize: number;
}

export interface DealDetail extends Omit<DealItem, 'owner'> {
  company: { id: string; name: string };
  owner: { id: string; name: string; active: boolean } | null;
  lostReason: string | null;
  createdAt: string;
  pipelines: Funnel[];
  fields: Record<string, unknown>;
  /** The store's products on it (69-store-products). */
  products: DealProducts;
  definitions: FieldDef[];
  canManage: boolean;
  assignees: { id: string; name: string }[];
  canDelete: boolean;
}

export interface DealActivity {
  id: string;
  action: string;
  actorName: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

export const statusFilters = (tr: Translate): { id: DealStatus; label: string }[] => [
  { id: 'open', label: tr('sales.open') },
  { id: 'won', label: tr('sales.won') },
  { id: 'lost', label: tr('sales.lost') },
];

/** Filters that differ from the board's default (open deals of everyone), for "Filtros · n" (48-screen-layout 20). */
export function salesFilterCount(f: {
  status: DealStatus;
  mine: boolean;
  payment?: DealPayment | null;
}): number {
  return (f.status !== 'open' ? 1 : 0) + (f.mine ? 1 : 0) + (f.payment ? 1 : 0);
}

export const salesFiltersLabel = (tr: Translate, n: number) =>
  n > 0 ? tr('sales.filtersN', { n }) : tr('sales.filters');

export const dealStatusLabels = (tr: Translate): Record<DealStatus, string> => ({
  open: tr('sales.open2'),
  won: tr('sales.won2'),
  lost: tr('sales.lost2'),
});

export const VALUE_MAX_CENTS = 99_999_999_999;

/** "R$ 1.234,56" (criterion 3); no value shows a dash. */
export function moneyLabel(tr: Translate, cents: number | null): string {
  if (cents === null) return '—';
  return numberText(tr, cents / 100, { style: 'currency', currency: 'BRL' });
}

/** The value as typed in the form: "1234,56", or '' for none. */
export function moneyInput(tr: Translate, cents: number | null): string {
  if (cents === null) return '';
  const reais = Math.floor(cents / 100);
  const rest = cents % 100;
  return rest === 0
    ? String(reais)
    : `${reais}${decimalMark(tr.locale)}${String(rest).padStart(2, '0')}`;
}

/**
 * Parses a BRL amount typed by a person into cents (criterion 8): "1.234,56", "1234,56", "1234"
 * and "R$ 1.234,56" are 123456; '' is null (no value); anything else (three decimals, a
 * negative, letters, over R$ 999.999.999,99) is an error.
 */
export function parseMoney(
  tr: Translate,
  raw: string,
): { ok: true; cents: number | null } | { ok: false } {
  const s = raw.replace(/^\s*R\$\s*/i, '').trim();
  if (s === '') return { ok: true, cents: null };
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(plainNumber(s, tr.locale) ?? '');
  if (!m) return { ok: false };
  const reais = Number(m[1]);
  const frac = (m[2] ?? '').padEnd(2, '0');
  const cents = reais * 100 + Number(frac || '0');
  if (!Number.isSafeInteger(cents) || cents > VALUE_MAX_CENTS) return { ok: false };
  return { ok: true, cents };
}

/** "28/02/2027" of a stored day. */
export const dayLabel = (tr: Translate, day: string): string => storedDayText(tr, day);

/** The expected close date in words, also when it has passed (63-sales-pipelines criterion 9). */
export const closeDateLabel = (
  tr: Translate,
  d: { expectedCloseOn: string | null; late: boolean },
): string =>
  d.expectedCloseOn
    ? `${d.late ? tr('sales.lateExpectedOn') : tr('sales.expectedOn')} ${dayLabel(tr, d.expectedCloseOn)}`
    : '';

/** "Pós-venda · Novo", or the stage alone in a company with one funnel (criterion 7). */
export const stageLabel = (d: Pick<DealItem, 'stage' | 'pipeline'>, several: boolean): string =>
  several ? `${d.pipeline.name} · ${d.stage.name}` : d.stage.name;

/** Names of every funnel's stages by id, with the funnel's in a company with several (criterion 16). */
export const stageNames = (funnels: Funnel[]): Record<string, string> =>
  Object.fromEntries(
    funnels.flatMap((pipeline) =>
      pipeline.stages.map((stage) => [
        stage.id,
        stageLabel({ stage, pipeline }, funnels.length > 1),
      ]),
    ),
  );

/** The funnel and stage a new deal keeps when the funnels are read again (criteria 8, 10). */
export function keepPlace(
  funnels: Funnel[],
  want: { pipelineId?: string | null | undefined; stageId?: string | undefined },
): { pipelineId: string; stageId: string } {
  const p =
    funnels.find((x) => x.id === want.pipelineId) ?? funnels.find((x) => x.isDefault) ?? funnels[0];
  const s = p?.stages.find((x) => x.id === want.stageId) ?? p?.stages[0];
  return { pipelineId: p?.id ?? '', stageId: s?.id ?? '' };
}

const statusWord = (tr: Translate, s: unknown) =>
  s === 'won'
    ? tr('sales.won3')
    : s === 'lost'
      ? tr('sales.lost3')
      : s === 'open'
        ? tr('sales.open3')
        : String(s);

const fieldLabels = (tr: Translate): Record<string, string> => ({
  title: tr('sales.title'),
  valueCents: tr('sales.value'),
  owner: tr('sales.owner'),
  conversation: tr('sales.conversation'),
  lostReason: tr('sales.reasonForLoss'),
  expectedCloseOn: tr('sales.expectedCloseDate'),
});

function changeValue(tr: Translate, field: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return tr('common.empty');
  if (field === 'valueCents') return moneyLabel(tr, Number(v));
  if (field === 'conversation') return tr('sales.conversation');
  if (field === 'expectedCloseOn') return dayLabel(tr, String(v));
  return String(v);
}

/** The value of one of the company's own deal fields, as text, whatever its options are now. */
function fieldText(tr: Translate, type: FieldType, v: unknown): string {
  if (type === 'boolean' && v) return yesNoText(tr, String(v));
  if (typeof v === 'string' && type !== 'date') return v || tr('common.empty');
  return fieldValueLabel(tr, { type, options: [] } as unknown as FieldDef, v) || tr('common.empty');
}

type Line = { quantity: number; priceCents: number } | null;

/** "Discount from R$ 0,00 to R$ 10,00" for each term that changed (70-store-sale-link 7). */
function termParts(tr: Translate, changes: unknown): string[] {
  const names: Record<string, string> = {
    discountCents: tr('sale.discount'),
    shippingCents: tr('sale.shipping'),
    receivedCents: tr('sale.received'),
  };
  type Change = { from: number | null; to: number | null };
  return Object.entries((changes ?? {}) as Record<string, Change>).map(([key, { from, to }]) =>
    tr('sale.termChange', {
      field: names[key] ?? key,
      from: moneyLabel(tr, from),
      to: moneyLabel(tr, to),
    }),
  );
}

function valueChange(tr: Translate, detail: Record<string, unknown>) {
  const value = (detail.valueCents ?? {}) as { from?: number | null; to?: number | null };
  return { from: moneyLabel(tr, value.from ?? null), to: moneyLabel(tr, value.to ?? null) };
}

/** The products and terms that a line of the deal's history says changed (criterion 19). */
function itemParts(tr: Translate, detail: Record<string, unknown>): string[] {
  const list = (Array.isArray(detail.products) ? detail.products : []) as {
    name: string;
    from: Line;
    to: Line;
  }[];
  const parts = list.flatMap(({ name, from, to }) => {
    if (!to) return [tr('store.itemRemoved', { name })];
    if (!from) {
      const price = moneyLabel(tr, to.priceCents);
      return [tr('store.itemAdded', { name, n: to.quantity, price })];
    }
    return [
      ...(from.quantity !== to.quantity
        ? [tr('store.itemQuantity', { name, from: from.quantity, to: to.quantity })]
        : []),
      ...(from.priceCents !== to.priceCents
        ? [
            tr('store.itemPrice', {
              name,
              from: moneyLabel(tr, from.priceCents),
              to: moneyLabel(tr, to.priceCents),
            }),
          ]
        : []),
    ];
  });
  if (detail.more) parts.push(tr('store.andMore', { n: Number(detail.more) }));
  parts.push(...termParts(tr, detail.terms));
  return parts;
}

export const dealItemsText = (tr: Translate, who: string, detail: Record<string, unknown>) =>
  tr('store.changedProducts', {
    who,
    parts: itemParts(tr, detail).join('; '),
    ...valueChange(tr, detail),
  });

/** What a deal was created with, besides its place (84-new-deal-form criterion 7). */
function createdWith(tr: Translate, detail: Record<string, unknown>): string {
  const fields = Array.isArray(detail.fields) ? detail.fields.map(String) : [];
  const parts = [
    ...itemParts(tr, detail),
    ...(fields.length > 0 ? [tr('newDeal.filled', { fields: joinNames(tr, fields) })] : []),
  ];
  return parts.length > 0 ? `: ${parts.join('; ')}` : '';
}

/** One history line in Portuguese (criterion 22). */
export function dealActivityText(tr: Translate, a: DealActivity): string {
  const d = a.detail;
  switch (a.action) {
    case 'deal.create':
      return `${tr(d.won ? 'storeSales.createdWon' : 'sales.actornameCreatedTheDealInStage', {
        actorName: a.actorName,
        stage: String(d.stage ?? ''),
        pipeline: d.pipeline ? tr('sales.pipelinePipeline', { pipeline: String(d.pipeline) }) : '',
      })}${createdWith(tr, d)}`;
    case 'deal.move':
      return d.toPipeline
        ? tr('sales.actornameMovedItFromFromPipeline', {
            actorName: a.actorName,
            from: String(d.from ?? ''),
            fromPipeline: String(d.fromPipeline ?? ''),
            to: String(d.to ?? ''),
            toPipeline: String(d.toPipeline),
          })
        : tr('sales.actornameMovedItFromFromTo', {
            actorName: a.actorName,
            from: String(d.from ?? ''),
            to: String(d.to ?? ''),
          });
    case 'deal.status': {
      if (d.to === 'open') return tr('sales.actornameReopenedTheDeal', { actorName: a.actorName });
      const reason = d.reason ? `: ${String(d.reason)}` : '';
      return tr('sales.actornameMarkedItAsStatuswordReason', {
        actorName: a.actorName,
        statusWord: statusWord(tr, d.to),
        reason,
      });
    }
    case 'deal.update': {
      // a field of the company, by its label and in quotes: never read as a built-in one (63, 13)
      if (typeof d.field === 'string') {
        const show = (v: unknown) => fieldText(tr, d.type as FieldType, v);
        return tr('sales.actornameChangedTheFieldFieldFrom', {
          actorName: a.actorName,
          field: d.field,
          show: show(d.from),
          show2: show(d.to),
        });
      }
      const changes = (d.changes ?? {}) as Record<string, { from: unknown; to: unknown }>;
      const parts = Object.entries(changes).map(([k, c]) =>
        tr('sales.fieldlabelFromChangevalueToChangevalue2', {
          fieldlabel: fieldLabels(tr)[k] ?? k,
          changeValue: changeValue(tr, k, c.from),
          changeValue2: changeValue(tr, k, c.to),
        }),
      );
      return tr('sales.actornameChangedParts', { actorName: a.actorName, parts: parts.join('; ') });
    }
    case 'deal.items':
      return dealItemsText(tr, a.actorName, d);
    case 'deal.terms':
      return tr('sale.changedTerms', {
        who: a.actorName,
        parts: termParts(tr, d.changes).join('; '),
        ...valueChange(tr, d),
      });
    case 'deal.store_loss':
      return tr('storeSales.gaveUp', { actorName: a.actorName });
    case 'deal.link_renew':
      return tr('sale.renewedLink', { who: a.actorName });
    case 'deal.link_send':
      return tr('sale.sentLink', { who: a.actorName });
    case 'deal.delete':
      return tr('sales.actornameDeletedTheDeal', { actorName: a.actorName });
    default:
      return `${a.actorName}: ${a.action}`;
  }
}

/** "2 negócios abertos, 1 ganho e 3 perdidos", without the zeros. */
export function dealCountsText(
  tr: Translate,
  n: { open?: unknown; won?: unknown; lost?: unknown },
): string {
  const open = Number(n.open ?? 0);
  const won = Number(n.won ?? 0);
  const lost = Number(n.lost ?? 0);
  // the first part names what is counted: "2 open deals, 1 won and 3 lost"
  const wonText =
    open > 0
      ? `${won} ${won === 1 ? tr('sales.won3') : 'ganhos'}`
      : `${won} ${won === 1 ? tr('sales.wonDeal') : tr('sales.wonDeals')}`;
  const lostText =
    open > 0 || won > 0
      ? `${lost} ${lost === 1 ? tr('sales.lost3') : 'perdidos'}`
      : `${lost} ${lost === 1 ? tr('sales.lostDeal') : tr('sales.lostDeals')}`;
  return joinNames(tr, [
    ...(open > 0 ? [`${open} ${open === 1 ? tr('sales.openDeal') : tr('sales.openDeals')}`] : []),
    ...(won > 0 ? [wonText] : []),
    ...(lost > 0 ? [lostText] : []),
  ]);
}

/** What the question before a funnel's deletion says (63-sales-pipelines criterion 4a). */
export function deleteFunnelText(tr: Translate, name: string, flows: string[]): string {
  const used =
    flows.length > 0 ? tr('sales.botsThatCreateDealsInIt', { flows: flows.join(', ') }) : '';
  return tr('sales.deleteThePipelineNameAndIts', { name, used });
}

/** The api's error codes as the funnel screens show them. */
export function salesErrorText(
  tr: Translate,
  code: string | undefined,
  body?: Record<string, unknown>,
): string {
  switch (code) {
    case 'invalid_owner':
      return tr('sales.chooseAnOwnerWhoServesThis');
    case 'invalid_conversation':
      return tr('sales.theConversationIsntFromThisContact');
    case 'invalid_stage':
    case 'stage_gone':
      return tr('sales.thisStageNoLongerExistsChoose');
    case 'invalid_pipeline':
    case 'pipeline_not_found':
      return tr('sales.thisPipelineNoLongerExistsChoose');
    case 'pipeline_exists':
      return tr('sales.aPipelineWithThisNameAlready');
    case 'default_pipeline':
      return tr('sales.theDefaultPipelineCantBeDeleted');
    case 'pipeline_not_empty':
      return tr('sales.thisPipelineHasDealcountsMoveOr', {
        dealCounts: dealCountsText(tr, body ?? {}),
      });
    case 'invalid_field':
      return tr('sales.invalidValueInBody', {
        body: String(body?.label ?? body?.key ?? tr('sales.aField')),
      });
    case 'field_exists':
      return tr('sales.aFieldWithThisKeyAlready');
    case 'value_from_products':
      return tr('sales.theValueIsTheSumOf');
    case 'products_of_other_store':
      return tr('sale.productsOfOtherStore', { name: String(body?.name ?? '') });
    case 'invalid_transition':
      return tr('sales.reopenTheDealBeforeChangingIts');
    case 'stage_exists':
      return tr('sales.aStageWithThisNameAlready');
    case 'stage_not_empty': {
      const n = Number(body?.count ?? 0);
      return n === 1 ? tr('sales.moveTheDealOutOfThis') : tr('sales.moveTheNDealsOfThis', { n });
    }
    case 'last_stage':
      return tr('sales.thePipelineNeedsAtLeastOne');
    // 41-base-components criterion 4 (AD-057)
    case 'order_changed':
      return tr('sales.theListChangedWhileYouWere');
    case 'limit_reached':
      if (body?.limit === 'pipelines') return tr('sales.theCompanyAlreadyHasTheMaximum');
      if (body?.limit === 'fields') return tr('sales.limitOf50FieldsPerCompany');
      return tr('sales.thePipelineAlreadyHasTheMaximum');
    case 'forbidden':
      return tr('sales.onlyAdminsCanDoThis');
    case 'not_found':
      return tr('sales.notFoundItMayHaveBeen');
    case 'invalid_request':
      return tr('sales.checkTheDataAndTryAgain');
    default:
      return tr('common.somethingWentWrongTryAgain');
  }
}

/** Who takes care of the deal; a former member is marked (09-sales criterion 32). */
export const ownerLabel = (tr: Translate, owner: DealDetail['owner']): string =>
  !owner
    ? tr('sales.noOwner')
    : owner.active
      ? owner.name
      : tr('sales.ownerNoAccess', { owner: owner.name });

export interface DealFormValues {
  title: string;
  valueCents: number | null;
  ownerId: string | null;
  expectedCloseOn: string | null;
}

/** What a deal form changed, so a save sends only those fields (criterion 18). */
export function dealChanges(
  before: DealFormValues,
  after: DealFormValues,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (after.title.trim() !== before.title) out.title = after.title;
  if (after.valueCents !== before.valueCents) out.valueCents = after.valueCents;
  if (after.ownerId !== before.ownerId) out.ownerUserId = after.ownerId;
  if (after.expectedCloseOn !== before.expectedCloseOn) out.expectedCloseOn = after.expectedCloseOn;
  return out;
}

/** A card drop the api refused (48-screen-layout criterion 34). */
export const cardMoveError = (tr: Translate) => tr('sales.theDealCouldntBeMoved');
export const cardOrderChanged = (tr: Translate) => tr('sales.theOrderChangedTryAgain');

/**
 * The board with a card placed at `index` of a stage (48-screen-layout criteria 34, 35): the
 * index counts the stage's other cards. Counts and totals follow a change of stage.
 */
export function placeCard(board: Board, dealId: string, toStageId: string, index: number): Board {
  const from = board.stages.find((s) => s.items.some((i) => i.id === dealId));
  const card = from?.items.find((i) => i.id === dealId);
  const to = board.stages.find((s) => s.id === toStageId);
  if (!from || !card || !to) return board;
  const same = from.id === to.id;
  const value = card.valueCents ?? 0;
  const moved = same ? card : { ...card, stage: { id: to.id, name: to.name } };
  return {
    ...board,
    stages: board.stages.map((s) => {
      if (s.id !== from.id && s.id !== to.id) return s;
      let items = s.items.filter((i) => i.id !== dealId);
      if (s.id === to.id) {
        const at = Math.max(0, Math.min(index, items.length));
        items = [...items.slice(0, at), moved, ...items.slice(at)];
      }
      if (same) return { ...s, items };
      const sign = s.id === to.id ? 1 : -1;
      return { ...s, items, count: s.count + sign, valueCents: s.valueCents + sign * value };
    }),
  };
}

/** Where a card is on the board: its stage, index, and the card before it (the api's `after`). */
export function cardSpot(
  board: Board,
  dealId: string,
): { stageId: string; col: number; index: number; after: string | null } | null {
  for (const [col, s] of board.stages.entries()) {
    const index = s.items.findIndex((i) => i.id === dealId);
    if (index >= 0) return { stageId: s.id, col, index, after: s.items[index - 1]?.id ?? null };
  }
  return null;
}

/** The live region while a card is picked with the keys (criterion 35), without gendered words. */
export function cardMoveText(
  tr: Translate,
  title: string,
  stage: string,
  index: number,
  count: number,
): string {
  return tr('sales.movingTitleStageStagePositionIndex', { title, stage, index: index + 1, count });
}

/**
 * A contact's deal list from pages 1..n fetched together (32-chat-deals-ids criteria 2, 3): each
 * deal once, the copy from the later page winning, at that later place, so a deal that moved
 * between pages while they were fetched is neither lost nor listed twice. The counts are the last
 * page's. The caller replaces its list with this, so a deleted deal is gone.
 */
export function mergeDealPages(pages: Pick<DealPage, 'items' | 'total' | 'openTotal'>[]): {
  items: DealItem[];
  total: number;
  openTotal: number;
} {
  const byId = new Map<string, DealItem>();
  for (const p of pages) {
    for (const d of p.items) {
      byId.delete(d.id);
      byId.set(d.id, d);
    }
  }
  const last = pages[pages.length - 1];
  return { items: [...byId.values()], total: last?.total ?? 0, openTotal: last?.openTotal ?? 0 };
}

/** Whether "Carregar mais" shows under a contact's deals (32-chat-deals-ids criterion 2). */
export function hasMoreDeals(list: { items: unknown[]; total: number }): boolean {
  return list.items.length < list.total;
}

/**
 * "Ver todos no funil": Vendas on the conversation's company, filtered by the contact's id (13), in
 * the funnel of the contact's first listed deal (63-sales-pipelines criterion 5a).
 */
export function funnelHref(companyId: string, contactId: string, pipelineId?: string): string {
  return `/sales?${new URLSearchParams({
    companyId,
    contact: contactId,
    ...(pipelineId ? { pipeline: pipelineId } : {}),
  })}`;
}

/** The browser storage key of a person's funnel in a company (criterion 5). */
export const pipelineKey = (userId: string, companyId: string) =>
  `sb:pipeline:${userId}:${companyId}`;

/** The Vendas page's starting company: the address's, when it is one of the user's (13). */
export function initialCompany(companies: { id: string }[], wanted: string | undefined): string {
  return companies.find((c) => c.id === wanted)?.id ?? companies[0]?.id ?? '';
}

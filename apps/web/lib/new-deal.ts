import { type FieldDef, personLabel } from './crm';
import { fieldsToSend } from './field-input';
import type { Translate } from './i18n';
import { amountMistake, parseMoney } from './money';
import { discountLimit, readTerms, saleTotal, type TypedTerms } from './sale';
import type { Funnel } from './sales';
import {
  type DealTerms,
  itemsTotal,
  type PickRow,
  pickBody,
  rowPrice,
  type StoreCatalog,
  unitsOf,
} from './store';

// The one form of a new deal (84-new-deal-form): what it shows, what it sends and what its buttons say.
// The api decides what a save may do.

/** `GET /workspaces/:id/deal-form`. */
export interface DealForm {
  store: { name: string | null } | null;
  /** The store takes won deals, and gives back the purchase link. */
  sending: boolean;
  can: { discountPercent: number; receive: boolean };
  fields: FieldDef[];
}

export interface PickedContact {
  id: string;
  name: string | null;
  customerName?: string | null | undefined;
  phone: string | null;
}

/**
 * The title a new deal starts with: the AI reads titles, so never the name saved on the business's
 * phone (68-contact-names criterion 9).
 */
export const firstTitle = (tr: Translate, c: PickedContact | null): string =>
  c === null
    ? ''
    : personLabel(tr, c.customerName === undefined ? c : { name: c.customerName, phone: c.phone });

export const NO_TYPED_TERMS: TypedTerms = { discount: '', shipping: '', received: null };

/** What the person filled in, whatever the form shows of it now. */
export interface Filled {
  picked: Record<string, number>;
  terms: TypedTerms;
  value: string;
}

/** What the deal is worth as filled in, and the part of the body that says it (criteria 8, 9). */
export type Sold =
  | { ok: true; cents: number | null; products: boolean; body: Record<string, unknown> }
  | { ok: false; products: boolean; error: string };

/** The units picked of what the store sells; none while it is not read. */
export const pickedRows = (rows: PickRow[], picked: Record<string, number>) =>
  rows.flatMap((row) => {
    const quantity = unitsOf(row, picked);
    return quantity > 0 ? [{ row, quantity, priceCents: rowPrice(row, quantity) }] : [];
  });

export function readSold(tr: Translate, rows: PickRow[], f: Filled): Sold {
  const picks = pickedRows(rows, f.picked);
  if (picks.length === 0) {
    const value = parseMoney(tr, f.value);
    if (!value.ok) {
      return { ok: false, products: false, error: amountMistake(tr, f.value) };
    }
    const { cents } = value;
    return { ok: true, cents, products: false, body: { valueCents: cents } };
  }
  const sum = itemsTotal(picks);
  const read = readTerms(tr, f.terms, sum);
  if (!read.ok) return { ok: false, products: true, error: read.error };
  const { items } = pickBody([], rows, f.picked);
  const plain: DealTerms = { discountCents: 0, shippingCents: null, receivedCents: null };
  const same = JSON.stringify(read.terms) === JSON.stringify(plain);
  return {
    ok: true,
    cents: saleTotal(sum, read.terms),
    products: true,
    body: { items, ...(same ? {} : { terms: read.terms }) },
  };
}

/**
 * Something was picked and the store is being read again: a save now would leave the products out
 * without a word, so it waits (criterion 8).
 */
export const picksWait = (
  picked: Record<string, number>,
  catalog: StoreCatalog | null,
  reading: boolean,
): boolean => reading && !catalog && anyPicked(picked);

export const anyPicked = (picked: Record<string, number>) =>
  Object.values(picked).some((n) => n > 0);

/** The most this person may take off: their limit, or the store's when it is lower (criterion 5). */
export function discountOf(can: DealForm['can'], catalog: StoreCatalog | null, sum: number) {
  const percent = Math.min(can.discountPercent, catalog?.limits.maxDiscountPercent ?? 100);
  return { percent, max: discountLimit(sum, percent) };
}

/** "Funnel · Stage · Ana · no expected date": what the folded part says (criterion 10). */
export function placeLine(
  tr: Translate,
  funnels: Funnel[],
  place: { pipelineId: string; stageId: string },
  owner: string | null,
  closeOn: string | null,
): string {
  const p = funnels.find((x) => x.id === place.pipelineId);
  const stage = p?.stages.find((s) => s.id === place.stageId)?.name;
  return [p?.name, stage, owner, closeOn ?? tr('newDeal.noDate')].filter(Boolean).join(' · ');
}

const PLACE_ERRORS = [
  'invalid_stage',
  'stage_gone',
  'invalid_pipeline',
  'pipeline_not_found',
  'invalid_owner',
];
/** The refusal is about something in the folded part, which then opens. */
export const isPlaceError = (code: string | undefined): boolean =>
  PLACE_ERRORS.includes(code ?? '');

/** The workspace's fields that were filled in, or which one is not valid. */
export const newFields = (tr: Translate, defs: FieldDef[], draft: Record<string, string>) =>
  fieldsToSend(tr, defs, {}, draft);

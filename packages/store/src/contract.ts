import { z } from 'zod';

// The store contract (docs/store-contract.md, AD-088): what a store answers. Neutral on purpose, no
// store's name or rule belongs here. Fields a store adds are dropped; a missing or wrong one makes
// the whole answer invalid. A change is agreed with every store before it is written.

export const STORE_CONTRACT = '1';
/** Largest amount of a deal, in cents (`DEAL_VALUE_MAX`). */
const CENTS_MAX = 99_999_999_999;

/** A database text cannot hold a NUL. */
const noNul = (s: string) => !s.includes('\u0000');

/** One line of text that a database can hold, cut to `max`. */
const line = (s: string, max: number) =>
  s
    .slice(0, max)
    .replace(/[\p{Cc}\p{Cs}]+/gu, ' ')
    .trim();
/** Never cut: a part of an address opens something else. */
const softUrl = z.string().max(2000).nullable().catch(null);

/** Read before the rest: a store of another version may write the rest in another way. */
export const storeVersionSchema = z.object({ contract: z.string().max(20) });

export const storeInfoSchema = z.object({
  contract: z.string().max(20),
  name: z.string().trim().min(1).max(120).refine(noNul),
  /** True in a store where nothing is charged nor sent. */
  test: z.boolean(),
  /** What every amount is in; it has to be the platform's (AD-149). */
  currency: z.string().max(10),
  limits: z.object({
    maxItems: z.number().int().min(1).max(1000),
    maxQuantity: z.number().int().min(1).max(1_000_000),
    maxDiscountPercent: z.number().min(0).max(100),
    linkDays: z.number().int().min(1).max(3650),
  }),
});
export type StoreInfo = z.infer<typeof storeInfoSchema>;
export type StoreLimits = StoreInfo['limits'];

export const storeProductSchema = z.object({
  variantId: z.string().min(1).max(200).refine(noNul),
  name: z.string().trim().min(1).max(300).refine(noNul),
  /** What tells this one from the others of the same name; may be empty. */
  variant: z.string().trim().max(300).refine(noNul),
  priceCents: z.number().int().min(0).max(CENTS_MAX),
  status: z.enum(['open', 'sold_out', 'off']),
  /** Units left; null when the store does not count this product. */
  available: z.number().int().min(0).nullable(),
  /** The three below may be missing: a store without them still sells (119-store-product-search). */
  description: z
    .string()
    .nullable()
    .catch(null)
    .transform((v) => (v && line(v, 1000)) || null),
  /** Of this variant, or of the product. */
  imageUrl: softUrl,
  /** The public page, open on this variant; used exactly as it comes. */
  productUrl: softUrl,
});
export type StoreProduct = z.infer<typeof storeProductSchema>;

export const storeProductsSchema = z.object({
  products: z
    .array(storeProductSchema)
    .refine((list) => new Set(list.map((p) => p.variantId)).size === list.length),
});

/** Most people of a team in one answer. */
const TEAM_MAX = 500;

export const teamPersonSchema = z.object({
  /** The same as `requestedById`; it stays when their name or e-mail changes. */
  id: z.string().min(1).max(100).refine(noNul),
  name: z
    .string()
    .transform((v) => line(v, 120))
    .refine((v) => v.length > 0),
  /** Finds who they are here; never a customer's. */
  email: z
    .string()
    .trim()
    .max(320)
    .refine(noNul)
    .nullish()
    .transform((v) => v || null),
  /** False: they left the store. */
  active: z.boolean(),
});
export type TeamPerson = z.infer<typeof teamPersonSchema>;

export const storeTeamSchema = z.object({
  people: z
    .array(teamPersonSchema)
    .max(TEAM_MAX)
    .refine((list) => new Set(list.map((p) => p.id)).size === list.length),
});

/** The states and problems the panel has words for; a store may answer others. */
export const SALE_STATES = ['waiting', 'paying', 'ordered', 'canceled'] as const;
export const SALE_PROBLEMS = [
  'sold_out',
  'not_for_sale',
  'link_expired',
  'changed_after_order',
  'refund_due',
] as const;

const word = z.string().min(1).max(60).refine(noNul);

/** A sale as the store has it now: in the answer of an event and in `GET /sales/{id}`. */
export const storeSaleSchema = z.object({
  id: z.string().max(200),
  version: z.number().int().min(1).max(2_000_000_000),
  state: word,
  /** The customer is paying: the store kept the new version and applies it if they do not. */
  pending: z.boolean(),
  /** Whoever has it opens the purchase: never in a log, an error or an event. */
  link: z.string().max(2000).refine(noNul).nullable(),
  order: z
    .union([z.number().int(), z.string().min(1).max(60).refine(noNul)])
    .nullable()
    .transform((v) => (v === null ? null : String(v))),
  received: z.boolean(),
  itemsCents: z.number().int().min(0).max(CENTS_MAX),
  discountCents: z.number().int().min(0).max(CENTS_MAX),
  problem: word.nullable(),
});
export type StoreSale = z.infer<typeof storeSaleSchema>;

export const saleEventAnswerSchema = z.object({
  /** False when the store already had this version or a newer one. */
  applied: z.boolean(),
  sale: storeSaleSchema.nullish().transform((v) => v ?? null),
});

/** What a store says of a message it can never accept; a missing field is no reason to repeat it. */
export const refusalSchema = z.object({ field: z.string().max(200).refine(noNul).optional() });

/** A sale as it is told to the store. */
export interface SaleWon {
  id: string;
  version: number;
  contact: { id: string } & ContactData;
  items: { variantId: string; quantity: number }[];
  discountCents: number;
  /** Left out when none was agreed: the customer chooses and pays it in the store. */
  shippingCents?: number;
  received: boolean;
  receivedCents?: number;
  /** The last request of the store applied to it; a sale that began here has none (79-store-sales). */
  requestId?: string;
  /** When somebody last asked for a new link: only a change of it renews one that expired. */
  renewedAt: string | null;
  /** When its link last left by WhatsApp from here; never a reason to renew (81-store-link-sent). */
  linkSentAt: string | null;
}

export type SaleEvent =
  | { type: 'sale.won'; data: SaleWon }
  | { type: 'sale.lost'; data: { id: string; version: number } };

/** What the store gets of a person, alone or inside a sale; each may be unknown. */
export interface ContactData {
  name: string | null;
  whatsapp: string | null;
  email: string | null;
  /** Opens the latest conversation here, after signing in; null while there is none. */
  conversationUrl: string | null;
}

/** Somebody who bought, as told to the store (72-store-contacts). */
export type ContactEvent =
  | { type: 'contact.changed'; data: { id: string; version: number } & ContactData }
  | { type: 'contact.deleted'; data: { id: string; version: number } };

export const contactEventAnswerSchema = z.object({ applied: z.boolean() });

/** One entry of what the store reads: a message in the form it is sent, with the time of the change. */
export type StoreChange = (SaleEvent | ContactEvent) & { timestamp: string };

// ------------------------------------------------------------------ orders (71-store-orders)

/** The words the panel has for an order; a store may send others. */
export const ORDER_STATUSES = ['awaiting_payment', 'paid', 'expired', 'canceled'] as const;
export const ORDER_STAGES = ['paid', 'preparing', 'sent', 'undelivered', 'delivered'] as const;

/**
 * A 400 is never repeated, so only what identifies an order may refuse it: any other odd field is empty
 * or cut (71-store-orders criterion 7).
 */
const soft = (max: number) =>
  z
    .union([z.string(), z.number()])
    .nullable()
    .catch(null)
    .transform((v) => (v === null ? null : line(`${v}`, max) || null));
const softCents = z.number().int().min(0).max(CENTS_MAX).nullable().catch(null);
/** A time that a database can hold too: years 1 to 9999. */
const time = z.iso.datetime({ offset: true }).refine((t) => {
  const year = new Date(t).getUTCFullYear();
  return year >= 1 && year <= 9999;
});
/** ASCII alone: a formatter throws on any other code. */
const softCurrency = z
  .string()
  .regex(/^[A-Z]{3}$/)
  .nullable()
  .catch(null);
const softTime = time.nullable().catch(null);
const softObject = <T extends z.ZodRawShape>(shape: T) => z.object(shape).nullable().catch(null);

export const storeOrderSchema = z.object({
  number: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  version: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  test: z.boolean(),
  status: z
    .string()
    .min(1)
    .max(60)
    .refine((s) => line(s, 60) === s),
  createdAt: time,
  saleId: soft(200),
  contactId: soft(200),
  /** Only while it is paid. */
  stage: soft(60),
  paidAt: softTime,
  customer: z
    .object({ name: soft(120), whatsapp: soft(40), email: soft(254) })
    .catch({ name: null, whatsapp: null, email: null }),
  items: z
    .array(
      z
        .object({
          name: soft(300),
          variant: soft(300),
          quantity: z.number().int().min(1).nullable().catch(null),
          priceCents: softCents,
        })
        .nullable()
        .catch(null),
    )
    .catch([])
    .transform((list) => list.filter((i) => i !== null).slice(0, 200)),
  /** What its amounts are in; null when the store does not say. */
  currency: softCurrency,
  itemsCents: softCents,
  discountCents: softCents,
  shippingCents: softCents,
  totalCents: softCents,
  payment: soft(60),
  delivery: soft(60),
  tracking: softObject({ carrier: soft(120), code: soft(120), url: softUrl }),
  /** Paid, and the customer or the store gave up: it is being canceled. */
  withdrawalAskedAt: softTime,
  /** May be a part of the total. */
  refund: softObject({ state: soft(60), cents: softCents }),
  panelUrl: softUrl,
});
export type StoreOrder = z.infer<typeof storeOrderSchema>;

export type OrderEvent =
  | { ok: true; order: StoreOrder }
  /** Not about an order: accepted, and nothing to do. */
  | { ok: true; order: null }
  | { ok: false; field: string };

/** `https`, or `http` of a simulated store: the panel opens it, and a customer may receive it. */
export function isLink(link: string, simHosts: readonly string[]): boolean {
  if (/[\s\p{C}]/u.test(link) || !URL.canParse(link)) return false;
  const url = new URL(link);
  if (url.username || url.password) return false;
  return url.protocol === 'https:' || (url.protocol === 'http:' && simHosts.includes(url.hostname));
}

const safeLink = (url: string | null, simHosts: readonly string[]) =>
  url && isLink(url, simHosts) ? url : null;

/** A product without the addresses that nobody should open. */
export const withSafeLinks = (p: StoreProduct, simHosts: readonly string[] = []): StoreProduct => ({
  ...p,
  imageUrl: safeLink(p.imageUrl, simHosts),
  productUrl: safeLink(p.productUrl, simHosts),
});

/** An order as the store gives it; an address that the panel must not open is dropped. */
function readOrder(
  data: unknown,
  simHosts: readonly string[],
): { ok: true; order: StoreOrder } | { ok: false; field: string } {
  const parsed = storeOrderSchema.safeParse(data);
  if (!parsed.success) {
    return { ok: false, field: ['data', ...(parsed.error.issues[0]?.path ?? [])].join('.') };
  }
  const { panelUrl, tracking, ...rest } = parsed.data;
  return {
    ok: true,
    order: {
      ...rest,
      panelUrl: safeLink(panelUrl, simHosts),
      tracking: tracking && { ...tracking, url: safeLink(tracking.url, simHosts) },
    },
  };
}

/** What a signed message of the store says; `field` names what makes it no order at all. */
export function readOrderEvent(message: unknown, simHosts: readonly string[] = []): OrderEvent {
  const envelope = z.object({ type: z.string(), data: z.unknown().optional() }).safeParse(message);
  if (!envelope.success) return { ok: false, field: 'type' };
  if (envelope.data.type !== 'order.changed') return { ok: true, order: null };
  return readOrder(envelope.data.data, simHosts);
}

/** The store says that its team changed (122-store-people criterion 16): what changed is read, never told. */
export const isTeamChanged = (message: unknown): boolean =>
  z.object({ type: z.literal('team.changed') }).safeParse(message).success;

/** `GET /orders`: each order is read apart, so one that is no order never hides the others. */
export const storeOrdersSchema = z.object({
  orders: z.array(z.unknown()),
  next: z.string().min(1).max(500).nullish(),
});

export type ListedOrder =
  | { ok: true; order: StoreOrder }
  /** `number` when it says which order it is. */
  | { ok: false; field: string; number: number | null };

export function readListedOrder(data: unknown, simHosts: readonly string[] = []): ListedOrder {
  const read = readOrder(data, simHosts);
  if (read.ok) return read;
  const number = storeOrderSchema.shape.number.safeParse((data as { number?: unknown })?.number);
  return { ...read, number: number.success ? number.data : null };
}

// ------------------------------------------------------------------ what the store asks (78-store-messages, 79-store-sales)

export const MESSAGE_PURPOSES = [
  'sale_link',
  'payment_reminder',
  'pickup',
  'tracking',
  'undelivered',
  'other',
] as const;
export const MESSAGE_ERRORS = [
  'expired',
  'whatsapp_disconnected',
  'send_error',
  'unknown',
  'other',
] as const;
export type MessageError = (typeof MESSAGE_ERRORS)[number];

/** Somebody clicked in the store's panel: whoever it was sees a wrong field, so nothing is cut or guessed. */
const words = (max: number) => z.string().max(max).refine(noNul);
const orNull = <T extends z.ZodTypeAny>(schema: T) => schema.nullish().transform((v) => v ?? null);

const requestSchema = z.object({
  /** The same click is the same id, however many times it is sent. */
  requestId: z.uuid().transform((s) => s.toLowerCase()),
  requestedBy: words(120)
    .transform((s) => line(s, 120))
    .refine((s) => s.length > 0),
  /** The store's own: who made a new sale is its owner here (AD-143). It gives no access. */
  requestedById: orNull(words(100)),
});

export const messageRequestSchema = requestSchema.extend({
  contact: z.object({
    id: orNull(words(200)),
    name: orNull(words(120)).transform((s) => (s && line(s, 120)) || null),
    whatsapp: orNull(words(40)),
  }),
  /** Goes exactly as it came. It may open a purchase: never in a log, an error or an event. */
  text: words(4096).refine((s) => s.trim().length > 0),
  purpose: z.enum(MESSAGE_PURPOSES),
  saleId: orNull(words(200)).transform((s) => s?.toLowerCase() ?? null),
  orderNumber: orNull(z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)),
});
export type MessageRequest = z.infer<typeof messageRequestSchema>;

const cents = z.number().int().min(0).max(CENTS_MAX);

export const saleRequestSchema = requestSchema
  .extend({
    /** Null: a new sale. */
    saleId: orNull(words(200)).transform((s) => s?.toLowerCase() ?? null),
    /** The newest version on the screen where somebody clicked. */
    saleVersion: orNull(z.number().int().min(1).max(2_000_000_000)),
    contact: z.object({
      id: orNull(words(200)),
      name: orNull(words(120)).transform((s) => (s && line(s, 120)) || null),
      whatsapp: orNull(words(40)).transform((s) => s?.trim() || null),
      email: orNull(words(254)).transform((s) => s?.trim() || null),
    }),
    items: z
      .array(
        z.object({
          variantId: words(200).min(1),
          quantity: z.number().int().min(1).max(1_000_000),
        }),
      )
      .min(1)
      .max(1000),
    discountCents: cents,
    shippingCents: orNull(cents),
    received: z.boolean(),
    receivedCents: orNull(cents),
  })
  .superRefine((d, ctx) => {
    const wrong = (...path: (string | number)[]) =>
      ctx.addIssue({ code: 'custom', path, message: 'invalid' });
    if (d.saleId !== null && d.saleVersion === null) wrong('saleVersion');
    if (d.received && d.receivedCents === null) wrong('receivedCents');
    const seen = new Set<string>();
    for (const [n, i] of d.items.entries()) {
      if (seen.has(i.variantId)) wrong('items', n, 'variantId');
      seen.add(i.variantId);
    }
  })
  .transform((d) => ({ ...d, receivedCents: d.received ? d.receivedCents : null }));
export type SaleRequest = z.infer<typeof saleRequestSchema>;

export const lossRequestSchema = requestSchema.extend({
  saleId: words(200)
    .min(1)
    .transform((s) => s.toLowerCase()),
});
export type LossRequest = z.infer<typeof lossRequestSchema>;

const REQUESTS = {
  'message.requested': messageRequestSchema,
  'sale.requested': saleRequestSchema,
  'sale.loss_requested': lossRequestSchema,
} as const;
type RequestType = keyof typeof REQUESTS;
type RequestOf<T extends RequestType> = {
  type: T;
  /** When somebody clicked: the same in every attempt. */
  askedAt: Date;
  data: z.infer<(typeof REQUESTS)[T]>;
};
export type StoreMessageRequest = RequestOf<'message.requested'>;
export type StoreSaleRequest = RequestOf<'sale.requested'>;
export type StoreLossRequest = RequestOf<'sale.loss_requested'>;
export type StoreRequest = StoreMessageRequest | StoreSaleRequest | StoreLossRequest;

export type RequestRead =
  | { ok: true; request: StoreRequest }
  /** Not a request: an order, or something this version does not know. */
  | { ok: true; request: null }
  | { ok: false; type: StoreRequest['type']; field: string };

/** What the store's panel asks in a signed message; `field` is the first place that is wrong. */
export function readRequest(message: unknown): RequestRead {
  const envelope = z
    .object({ type: z.string(), timestamp: z.unknown().optional(), data: z.unknown().optional() })
    .safeParse(message);
  if (!envelope.success || !Object.hasOwn(REQUESTS, envelope.data.type)) {
    return { ok: true, request: null };
  }
  const type = envelope.data.type as RequestType;
  const askedAt = time.safeParse(envelope.data.timestamp);
  if (!askedAt.success) return { ok: false, type, field: 'timestamp' };
  const data = REQUESTS[type].safeParse(envelope.data.data);
  if (!data.success) {
    return { ok: false, type, field: ['data', ...(data.error.issues[0]?.path ?? [])].join('.') };
  }
  const request = { type, askedAt: new Date(askedAt.data), data: data.data } as StoreRequest;
  return { ok: true, request };
}

/** What became of a message, for the store that asked for it. */
export interface MessageState {
  status: 'queued' | 'sent' | 'failed';
  error: MessageError | null;
}

/** Told when it changes after the answer: `sent` wins over `failed`, in whatever order they arrive. */
export interface MessageEvent {
  type: 'message.changed';
  data: { requestId: string; status: 'sent' | 'failed'; error?: MessageError };
}

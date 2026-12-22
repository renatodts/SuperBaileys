import { z } from 'zod';

// The store contract (docs/store-contract.md, AD-088): what a store answers. Neutral on purpose, no
// store's name or rule belongs here. Fields a store adds are dropped; a missing or wrong one makes
// the whole answer invalid. A change is agreed with every store before it is written.

export const STORE_CONTRACT = '1';
/** Prices and deal values are in reais (AD-029). */
export const STORE_CURRENCY = 'BRL';
/** Largest amount of a deal, in cents (`DEAL_VALUE_MAX`). */
const CENTS_MAX = 99_999_999_999;

/** A database text cannot hold a NUL. */
const noNul = (s: string) => !s.includes('\u0000');

/** Read before the rest: a store of another version may write the rest in another way. */
export const storeVersionSchema = z.object({ contract: z.string().max(20) });

export const storeInfoSchema = z.object({
  contract: z.string().max(20),
  name: z.string().trim().min(1).max(120).refine(noNul),
  /** True in a store where nothing is charged nor sent. */
  test: z.boolean(),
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
});
export type StoreProduct = z.infer<typeof storeProductSchema>;

export const storeProductsSchema = z.object({
  products: z
    .array(storeProductSchema)
    .refine((list) => new Set(list.map((p) => p.variantId)).size === list.length),
});

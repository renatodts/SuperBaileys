# The product's photo beside its name

**Review:** sent at 31041b3
**Fix pass:** done - no photo for a product of the store before its address moved; a picker's read reaches the rows on screen; a slow failure never replaces a newer copy; the square is decided when the first row is drawn; room under an order's lines (visual review: passed)
**Approved**: 2026-12-24 - Approved by proxy under Renato's standing authorization of 2026-12-20: "APPROVED WITH CHANGES" (the changes are in 1, 2, 3, 5, Out of scope and External behavior)
**Break the plan:** round 1 - critical: 0, high: 2 - a product without a photo was left out of the answer, so an order's line could get the photo of its namesake: every product now comes, `url` null included (3, 4); squares could vanish after being drawn: on deals and orders they stay (2, 5)

## Problem

The store gives a photo of each product (`imageUrl`, 119-store-product-search), and the panel shows only names. Who sells picks among products of similar names by reading each one, and an order or a deal
is recognized only by its text.

When this ships, every row that names a product of the online store starts with a small photo of it: where products are picked, on the deal, and on the store's orders.

## Must never

| Must never                                                    | Mechanism                                                                                                                                                            | Criterion |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A photo holds, breaks or slows a sale                         | photos of deals and orders come from a request of their own; its failure is an empty list, without an error on screen                                                | 4, 5      |
| Another product's photo beside a name                         | a deal's product is found by `variantId`; an order's line, which has no id, only by the same name and variant, and not when two differ, one without a photo included | 3         |
| The panel spends the reads that sales need                    | answers kept 10 minutes in Redis, filled by the reads the pickers already make; a count of its own                                                                   | 4         |
| A person sees the products of a workspace that is not theirs  | the same check as `/workspaces/:id/store-products`                                                                                                                   | 4         |
| The store learns which conversation or deal somebody looks at | `referrerPolicy="no-referrer"`; the photo's address is used as it comes, only `https` (`withSafeLinks`)                                                              | 1         |

## External behavior

| Behavior relied on                                      | Verified by    | Evidence                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `imageUrl` opens without signing in and does not expire | vendor support | the store's answer of 2026-12-24, passed on by Renato; if it does not open, the row shows the box icon (2). Not opened yet: the sandbox cannot reach the store without the person's permission. To be seen in dev after the merge; if it does not open, only the box shows |
| A replaced photo gets a new address                     | vendor support | the same answer: why no address is stored with a deal (4)                                                                                                                                                                                                                  |

## Shape

1. `apps/api/src/store-read.ts` (exists): `storePhotos`, the list kept in Redis; `storeCatalog` fills it
2. `apps/api/src/sales-routes.ts` (exists): `GET /workspaces/:id/product-photos`
3. `apps/web/lib/product-photos.ts` (new, pure): which photo a deal's product or an order's line has
4. `apps/web/app/sales/product-photo.tsx` (new): `ProductPhoto` (the square) and `useProductPhotos` (one request a workspace, shared by every row of the page, asked again after 5 minutes)
5. `pick-list.tsx`, `new-deal.tsx`, `[id]/products.tsx`, `orders.tsx`, `skeletons.tsx`, `sales.css` (exist): where it shows

Data: no migration; nothing stored but the Redis copy, which has only public data of products. States: none.

## Surface

| Route                                | Answer                                                                                                                                         |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /workspaces/:id/product-photos` | `{ photos: { variantId, name, variant, url }[] }`, every product, `url` null without a photo; 401, 404 as for `/workspaces/:id/store-products` |

## Landing

| One-way door | Literal shape                                                                                     | Alternative rejected                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 1. AD-141    | the photo is always the store's current one, opened from its address by the browser, never stored | a column on `deal_items`: old deals and orders would have none, and a replaced photo would be a dead address |
|              |                                                                                                   | our own small copies: storage, erasure and an image library for 60 to 266 KB files that load only when seen  |

## Criteria

### S1: where products are picked (P1)

1. Each row of the product picker (new deal on the board, in the chat and on a contact; "Products and amounts" of a deal) SHALL start with a 40 px square with the product's photo, cropped to fill. It loads only when the row comes into view, sends no referrer, and has an empty alternative text, since the name is beside it.
2. A product with no photo, or whose photo does not load, SHALL show a box icon in a square of the same size, so names stay aligned. WHILE no product of the store has a photo, the picker draws no square.

### S2: where a product is shown (P1)

3. The products of a deal (deal page, chat panel, closed sales) SHALL have the photo by `variantId` (none when it came from a store before the address moved), in 40 px; the lines of a store's order, wherever the order shows, in 24 px, by the same name and variant, ignoring case and outer spaces. Two products of the same name and variant with different photos, or one of them without → none for that line.
4. The photos of a workspace SHALL come from `GET /workspaces/:id/product-photos`, from a copy of 10 minutes at most in Redis, which each read of a picker renews. Without the copy the store is read, at most 6 times a minute. IF the store is off, does not answer or the count is over THEN it SHALL answer an empty list; a failure is kept for 1 minute.
5. The page SHALL not wait for the photos: names and amounts show at once, with the square already in its place, and nothing moves when the photo arrives. It is blank while waiting, and has the box icon when there is no photo or the request fails, without an error; a square once drawn is never removed. Rows drawn when the store is already known to have no photo at all have none.

## Out of scope

| Excluded                                                                    | Why                                                             |
| --------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Sentences: history, audit log, notices, messages, the line under the picker | names inside a sentence; a photo would break the line           |
| The board's cards and the list of closed sales                              | they show the deal's title or the order's number, not a product |
| Opening the photo larger                                                    | not asked                                                       |
| The bot sending the photo                                                   | another feature, already noted by 119                           |

## Side effects

| Item              | Applies? | Where                                                                          |
| ----------------- | -------- | ------------------------------------------------------------------------------ |
| Access            | yes      | 4: 401, 404 for another workspace                                              |
| Screen or control | yes      | 1 to 3, 5: both sizes, light and dark, visual review                           |
| Copy              | no       | no new text                                                                    |
| Logs              | no       | nothing logged                                                                 |
| Contact data      | no       | products only                                                                  |
| Migration         | no       | none                                                                           |
| Docs, decisions   | yes      | store contract, user guide, `apps/web/AGENTS.md`, `apps/api/AGENTS.md`, AD-141 |

**Side effects check:** access, screen, docs, decisions - on a phone the units left no room for the name beside the photo: they now go under it
**Docs check:** `docs/store-contract.md`, `docs/user-guide.md`, `docs/decisions.md`, `apps/web/AGENTS.md`, `apps/api/AGENTS.md` - all changed; README, `docs/patterns/web.md` and the UI guidelines still true

## Assumptions

| Assumption                                        | Chosen default  | Rationale                                       | Confirmed? |
| ------------------------------------------------- | --------------- | ----------------------------------------------- | ---------- |
| The browser opens the photo from the store itself | yes             | public photos; no copy to keep, resize or erase | proxy      |
| Orders and deals of before also get the photo     | yes             | Renato: "wherever its name is"                  | proxy      |
| A store without any photo shows no square         | yes, once known | a column of equal icons says nothing            | proxy      |

## Sources

- Renato, 2026-12-23 (translated): "put the product's photo as an icon in the product selectors, or where the product is shown, wherever its name is. It will look nice"

verified_sha: 31041b39c90bb79e3b5a7bf806ac63e230832a82
fix_pass_sha: b19118d102230488e3f413989f79db8ec660ca16

# Review: the product's photo beside its name

**Verdict: changes needed.** The request is met: the pickers, the products of a deal and the lines of orders start with the store's photo, and a sale never waits for it. One row of `## Must never` can be broken (finding 1): after a workspace moves to another store, an old deal may show the photo of a different product. Fix 1 before the merge. 2 is a visible gap in normal use; 3 and 4 are small.

Method: the diff read against the request, the criteria and `## Must never`. Throwaway probes in `/tmp`, outside the repository: the real api on a test database with the simulated store, and the real components (`ProductsCard`, `OrderCard`, `PickList`) with the panel's CSS in Chromium, with made-up api answers. In the repository, `store-api.test.ts` (15) and `product-photos.test.ts` (3) pass. Not run: the whole app, the e2e tests, dark mode, the real store.

## Findings

1. **A deal made with one store shows the photo of another store's product.** `apps/web/lib/product-photos.ts`, `photoOf`: `variantId` alone decides, but it is the store's own id (`packages/db/src/schema.ts`, `deal_items.variant_id`), any text by the contract. When the address moves to another store, `stores.site_since` marks what came before as "of another", and `termsOnStatus` refuses such products; the photo ignores that rule. It needs two stores that use the same id for different things, such as `1`, `2`, `3`; with random ids it does not happen.
   - Probe: a deal with `Camiseta básica (M)`; the store's address changed to a second simulated store, turned on, where the same `variantId` is `Garden hose (10 m)`; then `GET /deals/:id`, `GET /workspaces/:id/product-photos` and `photoOf` on the two answers.
   - Returned: `https://other.example.com/hose.jpg` for `Camiseta básica (M)`; expected none.

2. **A product just added to a deal can have a box instead of its photo, although the picker showed the photo.** `apps/web/app/sales/product-photo.tsx`, `useProductPhotos`: the page reads the photos once when it opens and never again while open, and a new card in the same tab reuses that answer for 5 minutes. The picker's read renews the copy in Redis, but not the one in the page. The same code keeps the boxes on an open page after one failed read. Criterion 3 asks for the photo by `variantId`.
   - Probe: `ProductsCard` open on a deal; a product with a photo added to the store's list and then to the deal; then the card closed and opened again.
   - Returned: `[photo, box]`, and `[box]` after reopening, with one request to `product-photos` in all; expected the new product's photo.

3. **A slow failed read erases the good copy a picker has just written.** `apps/api/src/store-read.ts`, `storePhotos`: the empty list of a failure is written over whatever is there. Criterion 4 says each read of a picker renews the copy. It lasts 1 minute on the server.
   - Probe: no copy; `product-photos` asked while the store does not answer; before its time ran out the store recovered and `store-products` was read (200).
   - Returned: a copy of 5 products kept for 600 s, then, when the first request ended, `[]` kept for 60 s, and `product-photos` answered 0 photos.

4. **Small: the first product put on an empty deal gets a box in a store known to have no photo.** `useProductPhotos` decides the square when the card mounts, and with no products it has no workspace to look up. Criterion 5: rows drawn when the store is already known to have no photo have no square.
   - Probe: a store without photos, already read in the tab. A deal opened with one product: no square. A deal opened empty, then given the same product: `[box]`.

## Checked and right

- Must never, "holds, breaks or slows": with the write of the copy failing, `store-products` still answers 200; with the photo request failing, the order shows its lines, a box and no error. The photo count used up does not touch the pickers' reads.
- Access: 404 for a member of another workspace; `[]` with the store off. The copy's key has the store's revision, so a changed address or key never gives the old photos.
- Copy: 600 s when read, 60 s after a failure, and the store read at most 6 times in a minute.
- No referrer reached the photo server. A photo that answers 404 becomes a box. No row moved when the photos arrived.
- A list of 90 products loaded 24 photos at 900 px and 19 at 360 px. At 360 px the units go under the name, with no sideways scroll.

## Notes

- By reading: an order's line from the store before a move is matched by name and variant against the store of now, so a namesake there gives its photo.
- `product-photos` answers 500, not an empty list, when Redis fails to read the copy (probed); the page shows boxes, so nobody sees it.
- `PickBones` draws squares, and the picker of a store without photos then draws none: the names shift once when it loads. Criterion 2 wants no squares there, so the skeleton is the only place to change.
- By reading: with the store unread, the products already on the deal have no square in the dialog, though the deal page behind it has their photos.
- `docs/store-contract.md` says the photos are read "at most every 10 minutes"; after a failure they are read again after 1 minute.
- `store-api.test.ts` deletes the per-minute count together with the copy (`store:photos:*`), and no test covers the limit of 6 or the two times the copy is kept.
- The plan still asks for one of the store's real photos to be opened in a browser before the merge; not done here.

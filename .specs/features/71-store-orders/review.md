verified_sha: bd99337d3f131e2e5b6065c829dd7c0e28de5562
fix_pass_sha: 3b1109403364714c50b6fb07b2884bbc908046dc

# Review: the store's orders arrive and show in the conversation

**Verdict: ready after a fix pass - no critical or high finding, two medium and five low.** The receiver holds:
signature over the exact bytes before anything is parsed, clock both ways, environment, tenant from the address,
versions under a lock, no log of a message. Contact matching, the person's choice, deletion and the lock order
hold too. The published contract adds nothing that the owner's texts contradict.

How it was checked: request, plan and contract read against the diff; the existing tests read, not run again. Probes,
all deleted: a throwaway db test (Postgres with RLS), a throwaway test of `readOrderEvent`, and a throwaway Playwright
spec at 1280x800 and 390x844 with the simulated store, run after the author's e2e had ended.

## Findings

1. **Medium - An order that arrives while the admin fills in the store page can erase what was typed.** (criterion 22)
   `apps/web/app/sales/store/store.tsx:73` now reads the page again on each `order` event and each reconnection, and
   `:107` removes the whole form when a read fails. Before this feature nothing read it in the background.
   Probe: a secret typed, an order sent, that one read aborted. The form left the screen (0 forms); after "Tentar de
   novo" the field was empty. Same at both sizes. A reconnection after an api restart takes the same path.
   Fix: once a store was read, a failed background read keeps the form (show the error above it, or nothing). `load`
   also has no ticket, so an older answer can replace a newer one: add one, as `useOrders` has.

2. **Medium - When the same store changes its domain, its orders split in two and the old half stays wrong for ever.**
   (criteria 15, 21, 25; door 5) `packages/db/src/store-orders.ts:87-97` looks for the order only under the new origin.
   Probe: order 7 of a won deal paid and order 8 waiting, address changed from `store.example` to `www.store.example`,
   then version 2 of each (7 canceled, 8 expired). The contact listed four orders, `7 paid`, `7 canceled`,
   `8 awaiting_payment`, `8 expired`, with 2 "in progress"; the deal still said paid; "Paid and canceled later" was
   empty. No later message can correct the old rows.
   Fix: when there is no row under the present origin, take the row of the same store and number whose `ordered_at` is
   the same moment, and move it to the new origin. Another store with the same number has another `createdAt`, so
   door 5 stays true. If this is left as it is, the store page and the user guide must say it.

3. **Low - After a merge the card says that this order created the contact, when it did not.** (criterion 18)
   `packages/db/src/contact-merge.ts:429` moves the orders and keeps `contact_via = 'created'`.
   Probe: a contact made by an order, joined into an older one that stays. The older contact's order has
   `via: created` ("O contato foi criado por este pedido") and its `source` is null, so its page does not say "Veio da
   loja": the two contradict each other.
   Fix: in the merge, turn `created` into `contact` (which says nothing on screen) for the moved orders when the contact that stays has no `source`.

4. **Low - "Without contact (n)" shows the number of another company.** (criterion 20)
   `apps/web/app/sales/orders/company-orders.tsx:30`: in the render after the company changes, `page` is still the old
   one, and its count is saved under the new id. Probe: count 1 in one company, change to the other with its read
   failing: "Sem contato (1)" stayed beside "Não foi possível carregar os pedidos." Normally it lasts until the read ends.
   Fix: keep with the page the company it was read for, and take the count only when they match.

5. **Low - Two odd values still break the promise that only what identifies an order may refuse it.** (criterion 7)
   `packages/store/src/contract.ts:134,147,181`. (a) A date that JavaScript reads and Postgres does not
   (`0000-01-01T00:00:00Z`, `9999-12-31T23:59:59-10:00`) passes: the insert failed with "date/time field value out of
   range", which is a 500 repeated for 3 days. Probed with `createdAt`; `withdrawalAskedAt` has the same form and column
   type. (b) An address over 2000 characters is cut, not dropped, so "Track" or "Open in the store" opens a wrong
   address (probe: a 2112-character `panelUrl` was kept, cut).
   Fix: accept years 1 to 9999 in UTC (400 for `createdAt`, null for the others); an address too long becomes null.

6. **Low - The reason for the wrong environment does not tell the admin what is wrong.** (criterion 6)
   `apps/web/lib/i18n/pt/orders.ts` and `en/orders.ts`, `refusedEnvironment`: "uma loja de teste não funciona aqui, ou só
   ela funciona" states both cases and picks none. The store page already has a clear sentence for the same thing
   (`i18n/*/store.ts`: "um painel de teste só conecta a uma loja de teste, e um painel real só a uma loja real").
   Fix: use those words.

7. **Low - When the first read of the orders fails, the conversation, the contact and the deal show nothing.**
   (criteria 15, 19, 21) `apps/web/app/inbox.tsx` (`hasOrders`), `contacts/[id]/contact.tsx:158` and `sales/[id]/sale.tsx:187`
   render only when `orders.page` exists, so `failed` is never seen there and a customer with orders looks like one
   without any until an event, a reconnection or a reload. Read in the code, not probed.
   Fix: with `failed` and no page, show the error line with "Try again" on the contact and on the deal, and try again
   once by itself in the conversation.

## Notes

- Whoever knows a store's address can use up its 300 messages a minute without a signature, because the count comes
  before the check, and can put a "wrong signature" refusal on the store page. The address has a random id and only
  admins see it; accepted by criteria 2 and 6.
- The phone of a buyer is read with its country code (criterion 10), but `docs/store-contract.md` never says that
  `customer.whatsapp` must carry it: `48999990000` is read as a Polish number and makes that contact. One line there
  would help the next store.
- No real store's name or rule is in the code of this diff. The company in the e2e seed was already called
  "Romantize" before it.
- The Traefik route of `Dockerfile` for `/api/hooks/` only hides a secret address from the access log; the address of the
  store carries none, so it needs no route of its own.
- Not checked: a real store, a real phone, the behavior under a long import other than by the existing api test.

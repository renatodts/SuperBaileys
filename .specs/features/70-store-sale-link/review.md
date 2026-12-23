verified_sha: 7e2e72da2f67be8212cb9e51ff450740895c4ad7
fix_pass_sha: 51e388c0146753fb0e2c8715d060f8ef39822d89

# Review: a won deal goes to the store and gives back its purchase link

**Verdict: not ready - one high and three medium findings to fix.** The core holds: the outbox trigger, versions
and message ids, leases, 400s that block nobody, tenant isolation, the switch that is off by default, and the
one-click send. What is wrong is what the screens say about money and waiting, and one gap in hiding the link.

How it was checked: request, plan, `## Answers` and the four contract files read against the diff. Existing suites
run: db (deal-sales, stores) 59, worker 13, api 18, store 32, web 42, all passing. Browser: `store.spec.ts` passes on
the phone and fails on desktop (see Notes). Probes: a throwaway Playwright spec at 1280x800 and 390x844 (real api,
web, `store-send`, simulated store) and a throwaway db test, both deleted. They used throwaway databases, and some
states were set by SQL there (named below).

## Findings

1. **High - The received amount offered, and the "exact amount" shown, are wrong once the store charges another
   price; the store then refuses the sale.** (criterion 6; reply Q2 "with the expected amount")
   `terms.tsx`, `products.tsx` and `setDealTerms` add up the prices saved on the deal, not the store's sum that the
   deal's value follows (`itemsCents` of the sale).
   Probe: mug at 42.50 on the deal, 45.00 in the store, won. Deal value 4500. Turning on "Money already received"
   filled in `42,50`. Typing the right 45 warned "The store only accepts the exact amount: R$ 42.50. The difference is R$ 2.50."
   Saving the offered 42.50 returned `refused`, `data.receivedCents`, and the link was gone. The refusal does not say
   the right amount, and "Update prices" is not offered on a won deal. Same at both sizes.
   Second effect (db probe): with a store sum of 3000, saving `receivedCents: 3000` puts the deal's value back to 2000
   until the store accepts; after a refusal it stays 2000.

2. **Medium - Saving again after "someone changed these amounts" silently removes the received mark a colleague just
   made.** (criterion 7: a save compares the terms the person saw)
   On `terms_changed` the dialog replaces its base with the new terms but keeps the old inputs and never shows what
   changed. Probe: dialog open with discount 1; the api marks `receivedCents: 4500`; Save shows "Someone changed these amounts. Check them and save again." with the switch still off; Save again stored
   `{discountCents: 100, shippingCents: null, receivedCents: null}`. The store would then charge a customer who paid.

3. **Medium - A deal won or changed while the store is being waited for says "Sending the sale to the store…" with no
   reason and no time, for up to an hour.** (criterion 19)
   `holdStore` writes the reason only on sales due at that moment, and `dealSale` ignores the store's hold when the
   sale has no code. Probe: store answering 503 and held (`hold_until` set to +40 min by SQL), another deal won; 13 s
   later `GET /deals/:id/sale` gave `status: "sending", code: null, nextAt: null, can.retry: false`, and the page
   showed only that sentence.

4. **Medium - The purchase link still reaches the AI model in some spellings.** (criterion 27 and the `Must never` row
   "The link leaks")
   `hideSaleLinks` hashes the whole run of non-space characters and needs a lower-case, complete address.
   Probe, input => output: `<link>, obrigado` => hidden; `<link>,obrigado` => unchanged; the link without `https://`
   => unchanged; `HTTPS://Store.example/…` => unchanged. The last three keep the full key.

5. **Low - The store page counts stopped sales twice.** (criteria 2, 28)
   `storeQueue.waiting` already includes the given-up ones; `stopQuestion` adds them again and `queueLines` lists them
   in both lines. Probe: one unsettled sale, given up (by SQL). Card: "1 sale waiting to be sent." and "1 sale stopped after 3 days of failures."; the question: "There are still 2 sales waiting."

6. **Low - With sending off, the card still says the store is being waited for and gives a next try.** (criterion 28)
   Neither `endSending` nor turning the store off or on clears the hold. Probe: store held, turned off, then on after a
   good read: sending is off and the card says "The store is not receiving sales. … Next attempt on 22/12/2026, 10:14." Nothing will be tried.

7. **Low - "Couldn't read the sale in the store now" stays after the store has answered again.** (criterion 19)
   `useSale` never clears `unread`. Probe: page opened with the store at 503, store back, discount changed, sale
   settled again: the page still showed "The sale could not be read from the store now." until a reload.

8. **Low - A sale that was failing when sending was turned off can stop after one failure once it is on again.**
   (criterion 14) `failing_since` survives the pause. Probe (db, dates set by SQL): one failure, sending off, 5 days,
   sending on, one failure => `given_up`, instead of three days of tries.

## Notes

- `store.spec.ts` "win a deal…" failed on desktop in both runs (`toHaveCount(1)`, received 2). The product is right:
  the database has one message for the double click. The locator `name: 'Conversa'` also matches the "Conversations" list
  beside the chat. It will fail the e2e gate.
- Turning the store itself off, or changing its address, drops the sales that never left without asking (probed for
  off: no dialog); criterion 2 reads as asking only for the sending switch.
- Reply Q5 "the store on says that sending is still off": only the unchecked switch says it; there is no sentence.
- A paid order canceled later: if the store answers `canceled` with an order number, the page says only "Canceled in the store", not to create another deal (`consequencias-da-resposta.md`); the contract does not say which state comes.
- An expired link while sending is off says "Renew it" with no button to do it.
- Until the sale is read, reopening a paid deal warns that the link stops working instead of that the order stays.
- One sweep at a time: a store that is slow holds the next sweep, so other stores' new sales can wait for its turn to
  end (30 s plus the request under way).
- A state read by "refresh" is not published, so other people with the deal open do not see it until they reload.
- A repeated send request answers `no_link` if the sale changed after the first one was sent.
- After a store changes address, the old store's link stops being hidden once the new link replaces its hash.
- `emailField` is checked when saved, not when sent: a field deleted and made again with the same key and another type
  would be sent as the e-mail.
- No store name or rule was found in the added code; `STORE_MODE=test` on the dev worker is still to be set.
- Five `serve-store-send` processes of earlier local browser runs (started 09:12 to 09:15) were still running on the
  same throwaway database and Redis during the browser probes. They are not mine, so they were left. The results
  above come from the api and the pages, and findings 1 to 7 do not depend on how many workers run.

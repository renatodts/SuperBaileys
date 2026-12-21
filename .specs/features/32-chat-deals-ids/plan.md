# Every deal of the contact in the chat, and an own id for each file send

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions: 1. Set the plan to Approved, with Q1-Q3 recorded under Answers and the contact-panel assumption confirmed. 2. Make openTotal come from the same scope and filters as total, so that it can't drift from the list. The api test must cover the 52 open + 3 closed case (total 55, openTotal 52, first page 50 items, badge 52). 3. Keep 17's text-retry rule as it is (criterion 4). Make criteria 5-7 each a SendIds unit test, plus the e2e case that reads both requests' ids. The e2e runs locally or through the existing 20-e2e-ci, with no new CI work. 4. Check 'Carregar mais' at 1280x800 and 390x844 against .specs/ui-guidelines.md (spacing, focus ring, loading or disabled state while a request is in flight)." (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Settled mid-build:** none
**Review:** sent at a3d5b4d - fresh reviewer sub-agent on `abbc847..a3d5b4d`; verdict: both parts work, 1 finding ("Carregar mais" dropped keyboard focus to the page body)
**Fix pass:** done - finding 1: "Carregar mais" stays focusable while loading (`aria-disabled`, presses ignored while busy) and moves the focus to the first deal the press added once the list has grown past it, whichever load brought it (`useMoreFocus`; a realtime reload overtaking the press failed this on the phone in a full e2e run), in the chat dialog and the contact panel; e2e asserts it; notes left as notes (see review.md)
**Side effects check:** all rows of `docs/side-effects.md` walked against `abbc847..HEAD` - applied: realtime (the `deal` event reloads every page shown, e2e rename case), screen or control (dialog and contact panel at 1280x800 and 390x844, `chat.spec.ts` S2b, screenshots checked), copy ("Carregar mais", as elsewhere), docs, deploy (the `main` run after the merge); `GET /deals` gains a read-only field, no access change; no table, migration, queue, env var, error code, dependency, WhatsApp behaviour, contact data, log line or paid service; decisions: none new
**Docs check:** re-read `apps/web/AGENTS.md`, `docs/patterns/web.md`, `apps/api/AGENTS.md`, `packages/db/AGENTS.md`, `e2e/AGENTS.md`, `docs/patterns/testing.md`, README sales section - `docs/patterns/web.md` gains the badge-count, paged-reload and per-route id lines; nothing else was false
**Break the plan:** round 1 - critical: 0 - high: 3 - H1 a reload merged into the old list would keep deleted or closed deals: a reload builds a fresh list from pages 1..n and replaces the state (criterion 3); H2 offset pages skip a deal that slid from page 2 to page 1, and a "Carregar mais" could race a reload: `more()` refetches pages 1..n+1 and replaces the list, and an answer older than the latest request is ignored (criteria 2, 3); H3 an upload that timed out after the api stored it would be sent again under a new id: an upload keeps its id after a 5xx or a network error, matched by blob identity (criterion 6); also: the composer's shared `clientId` ref is removed and an e2e case proves the ids on the wire (criterion 5)

## Problem

Two review notes of 10-chat-voice-deals were left open (its `review.md`, notes on S1 and S2).

First, the "Negócios" button in the conversation header (AD-031) and the contact's deal list in
the contact panel read only the first page of `GET /deals?contactId=` (50 deals, `DEAL_PAGE`). The
open-deal badge counts the open deals of that page in the browser, and the dialog lists only that
page with no way to see more. A contact with more than 50 deals shows a partial list, and the badge
can show fewer open deals than there are. Who pays: an agent selling repeatedly to the same
customer (a wholesale buyer, a subscription renewed monthly), who misses an open deal in the chat.
Evidence: none from production; the limit is in `packages/db/src/deals.ts` (`DEAL_PAGE = 50`).

Second, the composer of the inbox keeps one `clientMessageId` ref for both the text route and the
upload route. After a text send fails with a 5xx or a network error, the ref keeps that text's id
so the retry reuses it (17-chat-focus-keys). A voice note recorded next, or an audio file whose
text goes after it, takes the same ref (`clientId.current ??= ...` in `sendFile`), so the upload
carries the failed text's id. The api then answers 409 `duplicate_client_message_id` to one of
the two (04-inbox-media break H4) when the text had been stored, or stores the voice note under the
text's id, and then the text's retry is refused: one of the agent's messages never reaches the
customer, and the agent sees a confusing error. Who pays: an agent on a flaky network. Evidence:
the 10 review note; the 409 rule is in `postMessage` (`packages/db/src`).

When this ships, the badge counts every open deal of the contact, the dialog and the contact panel
list every deal with "Carregar mais" after each 50, and a file or voice note always carries an id
of its own; a text retry keeps its id.

## Must never

| Must never                                                                      | Mechanism                                                                                                                                                                                                                | Criterion |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| The badge shows fewer (or more) open deals than the contact has                 | the count is computed by the server over all the contact's deals (`openTotal`), never from the loaded page                                                                                                               | 1         |
| A deal of the contact cannot be reached from the chat                           | "Carregar mais" appears while fewer deals are listed than `total`; the next page is appended                                                                                                                             | 2         |
| A deal is listed twice, skipped, or shown stale after a change                  | every load (first, "Carregar mais", realtime) refetches pages 1..n from the server and replaces the list; `mergeDealPages` dedupes by id, the later page's copy wins; an answer older than the latest request is dropped | 2, 3      |
| A file or voice note carries the id of a text send (or a text the id of a file) | the text route and the upload route each keep their own id (`SendIds`), so a failed text's id is never read by an upload                                                                                                 | 5, 6      |
| A retry after a 5xx sends a second copy                                         | the text keeps its id for its retry (17's rule); the same attachment keeps its id for its retry; a new attachment or a voice note draws a new id                                                                         | 4, 6, 7   |

## External behavior

None: nothing outside this repository is read or written differently.

## Shape

Reuses `listDeals` (`packages/db/src/deals.ts`), the `/deals?contactId=` route and both deal
screens; adds no route, table or queue. The rules run where vitest reaches: the open count in
`listDeals` (api test), the page merge in `apps/web/lib/sales.ts`, the id choice in
`apps/web/lib/composer.ts` (`SendIds`).

1. chat header / contact panel -> `GET /deals?contactId=<id>&page=<n>` (exists) - `listDeals` (exists) now also returns `openTotal`, the count of the contact's open deals
2. `useContactDeals` (new, `apps/web/app/sales/deals.tsx`) - `load(n)` fetches pages 1..n and replaces the list (`mergeDealPages`, new, `lib/sales.ts`, dedupes by id); first load n=1, `more()` = `load(n+1)`, a realtime `deal` event = `load(n)`; a request counter drops stale answers
3. `ChatDeals` (exists) / `ContactDeals` (exists) - badge from `openTotal`; "Carregar mais" under the list while `items.length < total`
4. composer `postText` / `sendFile` (exist, `apps/web/app/inbox.tsx`) - take their `clientMessageId` from `SendIds` (new, `lib/composer.ts`): `text(retry)` / `textDone(keep)`, `file(blob)` / `fileDone(blob, keep)`; the shared `clientId` ref is removed

```mermaid
sequenceDiagram
    participant W as ChatDeals / ContactDeals
    participant H as useContactDeals
    participant A as GET /deals?contactId=<id>&page=<n> (listDeals)
    participant C as composer (inbox.tsx)
    participant S as SendIds
    W->>H: 2. load(1), more() = load(n+1), realtime = load(n)
    H->>A: 1. pages 1..n
    A-->>H: items, total, openTotal
    H-->>W: 3. badge = openTotal, "Carregar mais" while items < total
    C->>S: 4. text(retry) / file(blob)
    S-->>C: clientMessageId of that route
```

**Changes underneath**

| Front       | What changes                                                                                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | none                                                                                                                                                                    |
| stored data | nothing to migrate                                                                                                                                                      |
| readers     | `ChatDeals`, `ContactDeals` (contact page and the chat's contact panel)                                                                                                 |
| shared code | `listDeals` gains `openTotal` in its result - callers (`grep -rn "listDeals"`): `apps/api/src/sales-routes.ts`; the stage page ignores it; `DealPage` gains `openTotal` |

Data: none - read only; `deals` is read through `listDeals` as today, nothing is written. New: nothing. States: none - no new state.

## Surface

| Route        | In        | Out                                                                     | Status                        | Who                                |
| ------------ | --------- | ----------------------------------------------------------------------- | ----------------------------- | ---------------------------------- |
| `GET /deals` | unchanged | adds `openTotal` (open deals matching the scope and filters, all pages) | `200`; `400`, `404` unchanged | unchanged (members of the company) |

## Landing

- Nothing in this change is hard to reverse

## Criteria

### S1: every deal of the contact in the chat (P1)

The badge and the lists cover all the contact's deals.

**Acceptance Criteria**

1. WHEN `GET /deals?contactId=` is called THEN the system SHALL return `openTotal`, the number of the contact's open deals over all pages, and the "Negócios" button SHALL show that number
   - 52 open and 3 closed deals → `total` 55, `openTotal` 52, first page 50 items, badge 52
2. WHILE fewer deals are listed than `total` THEN the chat dialog and the contact panel SHALL show "Carregar mais", which shows the next 50 after those listed; with all listed it SHALL not show
3. WHEN "Carregar mais" is pressed or a realtime `deal` event arrives THEN the system SHALL refetch every page shown so far (plus the next one for "Carregar mais") and replace the list: each deal once, as the server has it now, in the server order (open first, newest change first); an answer to an older request SHALL not replace a newer one
   - a deal that moved from page 2 to page 1 between two loads → listed once; a deal deleted meanwhile → gone; a deal won meanwhile → shown won

### S2: a file or a voice note has its own id (P1)

**Acceptance Criteria**

4. IF a text send failed with a 5xx or a network error THEN its retry SHALL reuse its `clientMessageId` (17's rule kept)
5. WHEN a voice note or a file is sent after a text send that failed with a 5xx THEN the upload SHALL carry a `clientMessageId` different from the text's, and the text's retry SHALL still carry its own (unit test of `SendIds` and an e2e case reading both requests' ids)
6. IF an upload failed with a 5xx or a network error THEN sending the same attachment (the same `Blob` object) again SHALL reuse its id; a different attachment or a new voice note SHALL draw a new id
7. IF a send failed with a 4xx THEN the next send on that route SHALL draw a new id

## Out of scope

| Excluded                          | Why                                                               |
| --------------------------------- | ----------------------------------------------------------------- |
| Infinite scroll in the deal lists | a button is explicit and keyboard friendly; enough for long lists |
| Sending several files at once     | backlog "Mídia do inbox v2"; this only unblocks it                |
| Running `pnpm e2e` in CI          | delivered by 20-e2e-ci                                            |

## Assumptions

| Assumption              | Chosen default                                         | Rationale                            | Confirmed? |
| ----------------------- | ------------------------------------------------------ | ------------------------------------ | ---------- |
| Contact panel deals too | the same hook fixes the contact panel and contact page | same 50 limit, same component family | y (Q2)     |

**Open questions:** none - all resolved or logged above.

## Side effects

| Item              | Applies? | Where                                                              |
| ----------------- | -------- | ------------------------------------------------------------------ |
| Access            | no       | the route and its checks are unchanged                             |
| Realtime          | yes      | the `deal` event reloads every loaded page (criterion 3)           |
| Screen or control | yes      | "Carregar mais" in the dialog and panel, 1280x800 and 390x844; e2e |
| Copy              | yes      | "Carregar mais" (already used in the panel)                        |
| Docs              | yes      | doc map before the review                                          |
| Deploy            | yes      | the `main` run after the merge                                     |

## Answers

- Q1 load-more style: "Use a 'Carregar mais' button under the list. It is explicit and works with the keyboard, the copy is already used in the panel, and the plan already lists infinite scroll as out of scope. The button shows while items.length < total and disappears once every deal is listed." - criterion 2
- Q2 contact panel too: "Yes. Fix ContactDeals on the contact page and in the chat's contact panel with the same useContactDeals hook. The backlog asks for 'list all of the contact's deals', and the same deal shouldn't be reachable in one screen but missing from another. Mark the Assumptions row as confirmed." - criteria 2, 3 / Assumptions
- Q3 badge number: "Yes. The badge shows openTotal, the server's count of all the contact's open deals across all pages, never a count of the loaded page. Its meaning stays the same: open deals only, not won or lost. Show the badge only when openTotal > 0, as today." - criterion 1

## Differences from the source

None - no source binds

## Sources

- Backlog item `chatv2` (dashboard, Ingest 2026-12-21) - binding - the two fixes and what not to do
- `.specs/features/10-chat-voice-deals/review.md` notes - non-binding - where the gaps are

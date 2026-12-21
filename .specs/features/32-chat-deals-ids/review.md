verified_sha: a3d5b4dd71a730dd438f81106467cd3a17ad9d2b
fix_pass_sha: 70f3858ab2787966feec723010e4cff8976f7a31

# Review of 32-chat-deals-ids (`abbc847..a3d5b4d`, plus the uncommitted `**Review:**` line of plan.md)

## Verdict

Both parts of the request are built and work. (1) The badge shows the server's `openTotal`, which
uses the same scope and filters as `total`. The chat dialog and the contact panel list all 55 deals
of a 52 open + 3 won contact through "Carregar mais", and a realtime change reloads every page
shown. (2) `sendFile` takes its own id from `SendIds` and never reads the text route's id, and a
text retry keeps its id. I found nothing wrong with money, deal data or send ids, and no `## Must
never` row is broken on any path I read. There is one finding, about the screen: pressing
"Carregar mais" drops keyboard focus to `<body>`, in the dialog and in the panel, at both sizes.
That breaks the "works with the keyboard" clause of Q1 and the focus rule that approval
condition 4 asked to be checked. Fix it before merge.

How I checked: I read the diff against the request, Q1-Q3, criteria 1-7 and the Must-never rows.
I ran the unit tests and the api test: `apps/web` composer + sales, 39 passed; `apps/api`
sales-api, 27 passed. I ran the new e2e cases with `E2E_SKIP_BUILD=1 pnpm e2e -g "every deal|own
id"`: 3 passed, 1 skipped (the keys case is desktop-only by design). I also ran a scratch
Playwright spec (`/tmp/review32/tests/look.spec.ts` with `/tmp/review32/pw.config.ts`, passed to
the repo runner as `-c`). It drove the built app at 1280x800 and 390x844 against e2e's throwaway
compose database, and it delayed the page-2 response by stubbing it in the browser to reach the
in-flight state. No dev data was touched. The `.next` and api `dist` builds were made at 10:25:26,
and the last code commit is older than that (a3d5b4d changes only docs).

## Findings

1. **"Carregar mais" drops keyboard focus to the page body (Q1 "works with the keyboard";
   ui-guidelines Focus 1 "after an action, focus goes to where the work continues"; approval
   condition 4).** `MoreDeals` sets `disabled={busy}` on the focused button. The disabled button
   loses focus, and when every deal is listed the button unmounts.
   - Probe: `/tmp/review32/tests/look.spec.ts`, desktop and phone projects. Steps: focus the last
     deal row, press Tab, which lands on "Carregar mais" with a 3px focus ring. Hold page 2 open
     with `page.route`, then press Enter.
   - Result (dialog): `document.activeElement` while busy = `BODY`, and after load = `BODY`.
   - Result (contact panel): after load = `BODY`.
   - The same happens at 390x844. A keyboard user who loads more starts over from the top of a
     55-row modal list.

No capture exists for this feature (`captures/` is empty), so there are no capture inventories
and no `differs` rows. The table below records the screen check that approval condition 4 asked
for. All rows are `same` except focus after the press.

| Thing checked (1280x800 and 390x844)                     | Result                                                                                                                         |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Badge text for 52 open + 3 won                           | same: "52" (aria-label "Negócios: 52 abertos", asserted by the repo e2e)                                                       |
| "Carregar mais" in the dialog, 50 of 55 listed           | same: shown, centered under the list, 14px below the last row, 22px above "Novo negócio" / "Ver todos no funil"                 |
| Button look                                              | same: the default pill button (36px high, 7px 15px padding, radius 99px, `--rim` border), like "Ver todos no funil"             |
| Focus ring when tabbed to                                | same: 3px solid `#3274a0`, offset 2px (`:focus-visible` from base.css)                                                           |
| State while the request runs                             | same: disabled, `aria-busy="true"`, text "Carregando…", greyed                                                                  |
| Focus after the press                                    | differs: moves to `<body>` (Finding 1)                                                                                          |
| After all 55 listed                                      | same: button gone, 55 rows, last row "Ganho"                                                                                     |
| Contact panel                                            | same: shown, left-aligned under the list, 10px gaps, above "Novo negócio"; the phone panel (390 wide) fits with no overflow      |

## Notes

- `mergeDealPages` keeps a duplicated deal at its *later* place. If a deal shows on page 1 and on page 2 within one load (it moved while the n requests were in flight), it is listed at its page-2 position, not in server order (criterion 3 says "in the server order").
- Parallel offset fetches inside one load can, in theory, skip a deal that moved from page 1 to page 2 between the two requests. The realtime `deal` event the change emits starts a newer load, which replaces that answer, so I did not probe it.
- "Carregar mais" is centered in the dialog (`.more-deals` flex, full width) but left-aligned in the contact panel (`.contact-deals` uses `justify-items: start`, so the `<p>` shrinks to fit the button). The two screens differ, and neither is wrong under ui-guidelines.
- The other "Carregar mais" buttons (history, board, audit, deal page, inbox) are never disabled while loading. The new one is, as approval condition 4 asked, so it is the only one that loses focus.
- An attachment that failed with a 5xx, then is removed and picked again from disk, is a new `File` object and gets a new id. That matches criterion 6 ("the same `Blob` object") but can still duplicate if the api had stored the first upload.
- A voice note that fails is not kept, so its kept id (`fileDone(blob, true)`) is never reused. This is harmless, and the voice note is lost as before this change.
- `keepIdAfter` treats any error without a numeric `status` as a network error and keeps the id. That matches the old behaviour, where any non-`ApiError` kept `clientId`.
- `SendIds` is a ref per `Chat`. A text that failed with a 5xx in one conversation and is retyped identically after switching conversation gets the same id, if `failedText` survives the switch. The old shared ref did the same, so this is not new.
- If `more()` is superseded by a realtime reload, `loadingMore` turns false when the dropped request settles, while the reload of n+1 pages is still in flight. The button shows enabled for that moment, and a second press asks for n+2 pages. This is harmless.
- The keys e2e case stubs the media route with a 200 that has an empty body, so the upload never reaches the api. Only the ids on the wire are proven, which is what criterion 5 asks.
- plan.md has an uncommitted change (the `**Review:**` line set to "sent at a3d5b4d"). This is bookkeeping, not code.

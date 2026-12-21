# Pick a number's bot on the Numbers page

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions": the select opens on the current flow and each button names its number; a failed flow list shows an error with Save disabled; the unused text only when numbers and groups are both empty; no broken group link; stale copy in the Bots list and the builder updated; the old route answers 404 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** none
**Review:** fresh reviewer sub-agent on `origin/main...fff22ce`; no high, two medium, five low (`review.md`)
**Fix pass:** done - all fixed but one low, accepted (`review.md`)
**Side effects check:** all rows of `docs/side-effects.md` walked against the diff - applied: audit sentence (`number.bot`, tested), access (403, 404 and 422 in the api test), error texts (`invalid_agent` exists, `invalid_number` removed with its route), realtime (`number` and `message`, tested; activation and rename now publish too), screen (both sizes, e2e), copy, WhatsApp behaviour (go-live steps 7 and 11 reworded, nothing sent differently), docs, decisions (AD-069), deploy (the `main` run); no table, migration, queue, env var, dependency, log line, contact data or paid service - gap fixed: a dialog left open wrote back a value a colleague had changed
**Docs check:** re-read `docs/user-guide.md`, `docs/self-hosting.md` go-live, `docs/decisions.md`, `docs/architecture.md`, `apps/api`, `apps/web`, `packages/db`, `packages/bot-engine` and `e2e` `AGENTS.md` - updated the first three, `packages/db` and `e2e`; `pnpm docs:check` green
**Break the plan:** round 1 - high: 1 - H1 locking the number before its conversations deadlocks with a flow's delete, history batches and inbound messages: the order is flow, conversations, number (`FOR NO KEY UPDATE`, re-read there), with a repeated concurrent test; M2 a run the worker starts while the choice commits is not seen by `endRunsWhere`: it ends without a reply on the customer's next message, as today (criterion 2 covers committed runs); M3 permission is checked before the flow is looked up, so a wrong flow never hides a 403 or 404; M4 activating or renaming a flow now publishes `number`, so an open Numbers page follows; M5 the unused text says "no number or group uses it" (another flow may still lead to it), and groups the number left are listed too, since they block the builder's undo; L6 the dialog uses `errorText`, which already has `invalid_agent`; L7 copy and test callers listed

## Problem

A number answers with at most one flow (`wa_numbers.bot_agent_id`, AD-032), but the link is edited
from the other side: the flow's page lists every number of the company with a switch each. Renato
(2026-12-21, project thread): choosing it on the automations page "makes no sense, it gives the
idea that you can attach several automations to one number"; it should be chosen on the Numbers
page. Checked in the code: one nullable column per number, so moving the choice loses nothing. A
WhatsApp group has its own flow (`wa_groups.bot_agent_id`, AD-044), chosen in the group's panel in
the chat; that stays.

When this ships, an admin opens Numbers, sees which bot answers on each number, and picks one, or
none, there. The flow's page only says where the flow is in use, with links.

## Must never

| Must never                                                        | Mechanism                                                                                    | Criterion |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | --------- |
| A number gets a flow of another company                           | `setNumberBot` reads the flow by id and the number's `company_id`; composite FK stays        | 3         |
| Someone who does not manage the company changes the number's bot  | `assertCanManage` on the number's company: 404 invisible, 403 not an admin                   | 4         |
| A conversation stays with a bot that no longer answers the number | `endRunsWhere({numberIds})` in the same transaction, as today; group runs untouched          | 2         |
| Old messages start the newly chosen bot                           | `bot_linked_at` set to now on every change; choosing the same flow again changes nothing     | 1, 5      |
| The card says saved after a refusal                               | the dialog closes and the list reloads only after the api answered; an error stays inside it | 7         |

## Shape

No migration, queue, env var or dependency.

1. `setNumberBot(tx, actor, numberId, agentId | null)` (`packages/db/src/bot-agents.ts`) replaces
   `setAgentNumbers`: checks the permission, locks the flow (when given), ends the number's 1:1 runs
   when it leaves a flow, then locks the number; writes `bot_agent_id` and `bot_linked_at`; audits.
2. `PUT /numbers/:id/bot {agentId: uuid | null}` (`apps/api/src/bot-routes.ts`) replaces
   `PUT /bot-agents/:id/numbers`; publishes `number` and one `message` per conversation changed.
3. `GET /numbers`: `botAgent` also carries `active`.
4. `GET /bot-agents/:id`: `companyNumbers` goes away; `groups: [{conversationId, name}]` (groups that
   answer with this flow) joins `numbers`.
5. Numbers card: the bot row shows the flow (link), an "inactive" badge when it is off, and for
   an admin a "Choose"/"Change" button that opens a `Modal` with one select ("No bot" + the
   company's flows by name, inactive ones marked), the WhatsApp Business greeting hint moved from the flow's
   page, and Save. A company without flows gets a link to Bots instead of the select.
6. Flow page: the numbers section becomes "Where it is in use": numbers and groups as a list, and a
   link to Numbers. No switch, no save.
7. Builder: the text after Apply and the model's instruction name the Numbers page.

The old route and `companyNumbers` are removed without a transition: during the few minutes of a
deploy, or in a tab left open, the old flow page may need a reload.

## Criteria

1. WHEN an admin chooses a flow for a number THEN the number SHALL answer with that flow only, with
   `bot_linked_at` = now; a flow it had before is replaced.
2. WHEN a number changes flow or is left without one THEN its active 1:1 runs SHALL end at once and
   those conversations go to waiting; runs of groups on that number, and of other numbers of the old
   flow, SHALL go on.
3. WHEN the flow belongs to another company or does not exist THEN the api SHALL answer 422
   `invalid_agent` and nothing SHALL change.
4. WHEN the caller is a member but not an admin of the number's company THEN 403; a number they
   cannot see, 404.
5. WHEN the chosen flow is the one already there (or none and there was none) THEN nothing SHALL be
   written, audited, ended or published.
6. WHEN the bot changes THEN one `number.bot` audit row SHALL be written `{label, agent, from}`, with
   a sentence for choosing and for removing; old `bot_agent.numbers` rows keep their sentence.
7. The Numbers card SHALL show the flow, its inactive state, and the choice to admins only; the
   dialog SHALL keep an api refusal inside it.
8. The flow page SHALL list the numbers and groups that use the flow and link to Numbers and to
   each group's conversation, with no control that changes the link.
9. WHEN a flow is unused THEN its page SHALL say so and point to Numbers.

## Side effects

| Item              | Applies? | Where                                                             |
| ----------------- | -------- | ----------------------------------------------------------------- |
| Audit sentence    | yes      | `number.bot` (6), `apps/web/test/audit-sentences.test.ts`         |
| Access            | yes      | 3, 4; api test with two companies                                 |
| Error texts       | yes      | `invalid_agent` exists in `errorText`; `invalid_number` goes away |
| Realtime          | yes      | `number` with `numberId` and `message` per conversation (Shape 2) |
| Migration         | no       | same columns                                                      |
| Screen or control | yes      | Numbers and flow page at 1280x800 and 390x844; e2e                |
| Copy              | yes      | Portuguese, "bot" as on the Numbers card                          |
| Docs              | yes      | user guide, go-live step 7, `e2e/AGENTS.md`                       |
| Decisions         | yes      | AD-069                                                            |
| Deploy            | yes      | the `main` run after the merge                                    |

## Tests

- `packages/db/test/bot.test.ts`: 1, 2, 3, 5, 6; `group-bots.test.ts`: group runs survive (2), `groups` (8).
- `apps/api/test/bot-api.test.ts`: 3, 4, `active`, the removed route.
- `apps/web/test/audit-sentences.test.ts`: 6.
- `e2e/tests/number-bot.spec.ts`: 1, 7, 8, 9 on both sizes.

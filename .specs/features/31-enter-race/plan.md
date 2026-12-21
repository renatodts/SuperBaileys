# Keep what is typed right after Enter

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions: 1. The Side effects Docs row and `.specs/ui-guidelines.md` Focus rule 2 read: take at the press, put back on failure, a second Enter while the POST runs does nothing. 2. In 17's plan, mark criteria 2 and 3 as refined by 31. 3. The file path (`sendFile`) holds the busy flag for its whole upload, so Enter during an upload also starts nothing; add an e2e example for it. 4. Criterion 5 counts only with the e2e job's retry left as it is; link the three `workflow_dispatch` reports showing 0 flaky in the plan." (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Settled mid-build:** none
**Review:** sent at 3d75f7e - fresh reviewer sub-agent on `1382626..3d75f7e`; verdict not ready: 2 findings (file uploaded twice by Enter during the refresh after an upload; keys typed while an audio file uploads lost), criterion 5 not yet evidenced
**Fix pass:** done - finding 1: `sendFile` drops the attachment (`onAccepted`) before it frees the composer; finding 2: with an audio file the text is taken at the press like a caption and posted by `postText` right after the upload, with no refresh in between; e2e cases for both; notes: 17's criteria 3 and 13a marked refined, Docs check line added; criterion 5 is proved by the CI runs linked below
**Side effects check:** all rows of `docs/side-effects.md` walked against `1382626..HEAD` - applied: screen or control (composer, `keys.spec.ts` desktop and phone), docs (`.specs/ui-guidelines.md` Focus rule 2, 17's plan notes), deploy (the `main` run after the merge); no route, table, queue, realtime, env var, migration, copy, dependency, WhatsApp behaviour, contact data, log line or paid service touched; decisions: none new (AD-037 holds)
**Docs check:** re-read `apps/web/AGENTS.md`, `docs/patterns/web.md`, `.specs/ui-guidelines.md`, `e2e/AGENTS.md`, `docs/patterns/testing.md` - Focus rule 2 of the guideline rewritten; nothing else was false
**CI runs (criterion 5):** met at 0840e7f, e2e retry of the job untouched - `workflow_dispatch` runs [50773696707](https://github.com/renatodts/SuperBaileys/actions/runs/50773696707) (e2e attempts 1 and 2), [50773708726](https://github.com/renatodts/SuperBaileys/actions/runs/50773708726), [50773720787](https://github.com/renatodts/SuperBaileys/actions/runs/50773720787): every e2e job 64 passed, 0 flaky, no retry, desktop and phone; the one red `verify` (run 50773696707 attempt 1) was `apps/wa-gateway/test/history.test.ts`, outside this change (backlog idea `flaky-history-timeout`)
**Break the plan:** round 1 - critical: 2 - high: 2 - C1 a queued Enter would post a half-typed box to the customer and reverses 17's "Enter SHALL not start a second send": the queue is dropped, 17's rule stays, and the busy flag now ends when the POST settles instead of after the timeline refresh (criterion 3); C2 an emptied box let Alt+↑/↓ leave the conversation while the send ran, so a failure lost the text unseen: Alt+↑/↓ is refused while a send runs (criterion 4, new Must never row, `canSwitchConversation` gets `sending`); H1 a queued send from the old closure would re-post the first message: gone with the queue; H2 a queued press after a failure resends unseen: gone with the queue

## Problem

The message box of the inbox (17-chat-focus-keys criterion 2) stays editable while a send runs and,
when the api answers OK, removes the sent text from whatever the box holds then. Two races follow
from doing that removal after the request. First, the removal is a React state update scheduled
after an `await`, so it renders a moment later; a key typed in that gap reaches `onChange` with the
DOM value that still holds the sent text, and that full value replaces the pending removal: the box
ends with "first messagesecond" and the agent sends the first message twice if they do not notice.
Second, the send keeps its busy flag until the timeline refresh after the POST finishes, so an
Enter pressed after the api already answered, while the box shows only the new text, does nothing. Who pays: an agent
who types fast, on a slow network more often. Evidence: backlog item `e2eflaky-enter` (found by the
CI `e2e` job, AD-040). The `keys.spec.ts` test "Enter sends and the cursor stays; typing right after
is kept (2)" failed on its first attempt in two `main` runs on 2026-12-21: run 50725692610 (box
held `primeira mensagemsegunda`, the first race) and run 50754748561 (box showed the new text, the
second Enter sent nothing within 5 s, the second race). Both passed on the retry.

When this ships, the box empties the moment Enter is pressed, what is typed afterwards is never
mixed with the sent text, a failed send puts the sent text back in front of what was typed since,
and the composer is ready for the next Enter as soon as the api answered.

## Must never

| Must never                                                                      | Mechanism                                                                                                                       | Criterion |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------- |
| The sent text comes back into the box after a successful send (sent twice)      | the sent text leaves the box synchronously in the Enter handler (`flushSync`), before any request; success writes nothing to it | 1         |
| A key typed during a send is lost                                               | the box stays editable; every later write to the box is an updater on the current value, committed with `flushSync`             | 1, 2, 3   |
| A failed send loses the text it tried to send                                   | on failure the taken text goes back in front of what was typed since (`restoreText`)                                            | 2         |
| A press sends text the agent did not send, or the same text twice               | 17's rule stays: Enter while a send runs starts nothing (no queue); the primary button shows it disabled                        | 3         |
| The agent leaves the conversation while a send runs and its failure goes unseen | Alt+↑/↓ is refused while a send runs (`canSwitchConversation` with `sending`), as it is over a draft today                      | 4         |
| The composer stays blocked after the api answered                               | the busy flag ends when the POST settles, before the timeline refresh                                                           | 3         |
| A retry after a 5xx posts the text typed after it, or a new `clientMessageId`   | the retry rule of 17's fix pass (`textToSend`, same id) is kept; only the taken part leaves the box                             | 2         |

## External behavior

| Behavior relied on                                                                                                                                                                                                        | Verified by | Evidence                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A state update made after an `await` renders later, not at once, while an input event's update renders at the end of that event; a plain value set by `onChange` in that gap wins over a pending updater queued before it | doc         | React 19 automatic batching and update lanes (react.dev "Queueing a series of state updates", `flushSync` reference); matches CI run 50725692610, where the box kept `primeira mensagemsegunda` |
| `flushSync` commits the update before it returns, so no input event can run between the write and the render                                                                                                              | doc         | react.dev `flushSync` reference; already used by `pickMention` in `apps/web/app/inbox.tsx` for the same reason (24-wa-groups)                                                                   |

## Shape

Reuses the composer of `apps/web/app/inbox.tsx` and the retry rule `textToSend` of
`apps/web/lib/composer.ts`; adds no route, table, queue or text. The rule that decides what leaves
the box and what comes back lives in `apps/web/lib/composer.ts` (`takeText`, `restoreText`), tested
by vitest; the timing is proved by `e2e/tests/keys.spec.ts`.

1. Enter or "Enviar" -> `send()` in `inbox.tsx` (exists) - if a send runs, does nothing (17's rule)
2. `takeText(box, failed)` (new, `composer.ts`) - what to post (the retry part or the whole box) and what stays; `flushSync` writes what stays
3. `send()` - posts as today; success clears the reply and the mentions that were sent; failure writes `restoreText(taken, box)` with `flushSync`; the busy flag ends here
4. out: the timeline refresh runs after the busy flag ended; Alt+↑/↓ (`canSwitchConversation`) is refused while busy

```mermaid
sequenceDiagram
    participant K as inbox.tsx send() (exists)
    participant R as takeText / restoreText
    participant A as POST /conversations/:id/messages
    K->>R: 1. press (ignored while busy)
    R-->>K: 2. posted text, box keeps the rest (flushSync)
    K->>A: 3. post; on failure restoreText (flushSync); busy ends
    K->>A: 4. refresh timeline after busy ended
```

**Changes underneath**

| Front       | What changes                                                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | 17's criterion 2 "on success remove only the sent text" now means "remove it at the press, put it back on failure"                      |
| stored data | nothing to migrate                                                                                                                      |
| readers     | the composer, and the Alt+↑/↓ guard of `Inbox` (`workRef`, `canSwitchConversation` in `lib/shortcuts.ts`)                               |
| shared code | `remainingText` (`apps/web/lib/shortcuts.ts`) is used by `takeText`; callers (`grep -rn remainingText apps/web`): `inbox.tsx`, its test |

Data: none - the change touches only component state; no table, row or stored field.

New: nothing - no data. States: none - the box has no stored state and the third parties are React's own scheduling, which has no states the plan reads.

## Surface

None - nothing consumed outside. The existing `POST /conversations/:id/messages` is called as today.

## Landing

- Nothing in this change is hard to reverse

## Side effects

| Item              | Applies? | Where                                                                                                                                                                                   |
| ----------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Screen or control | yes      | the composer; `pnpm e2e` desktop and phone (criteria 1-5)                                                                                                                               |
| Copy              | no       | no new text                                                                                                                                                                             |
| Decisions         | no       | AD-037 holds; the guideline it points to is refined                                                                                                                                     |
| Docs              | yes      | `.specs/ui-guidelines.md` Focus rule 2 (take at the press, put back on failure, a second Enter while the POST runs does nothing); 17's plan criteria 2, 3 marked refined by 31; doc map |
| Deploy            | yes      | the `main` run after the merge: `verify`, `e2e`, `deploy`                                                                                                                               |

## Criteria

### S1: the box never mixes sent and new text (P1)

An agent who types right after Enter sees only the new text, on a fast or a slow network.

**Acceptance Criteria**

1. WHEN an agent presses Enter (or "Enviar") on a text or a note THEN the system SHALL remove the posted text from the box before the request is sent, keeping the box editable and focused; on success it SHALL leave the box as the agent left it
   - "primeira" Enter, "segunda" typed while the POST waits 800 ms → the box shows "segunda" during and after the POST; a file with the caption "legenda" while the upload waits 800 ms → the box is empty at once, Enter during the upload posts nothing, after it the box is empty
2. IF the send fails THEN the system SHALL put the text it took back in front of what was typed since, show the error and keep the cursor in the box; a retry after a 5xx posts only that text under the same `clientMessageId`
   - "retry-ok" Enter, " retry-bom-dia" typed, 502 → box "retry-ok retry-bom-dia"; Enter → posts "retry-ok", box "retry-bom-dia"
3. WHILE a send's request runs, Enter SHALL start no second send (17 criterion 2); WHEN the api has answered THEN the system SHALL accept the next Enter at once, before the timeline refresh finishes
   - "primeira" Enter, "segunda" typed, Enter after the first POST answered while the messages refresh waits 800 ms → "segunda" is posted; Enter while the POST waits → nothing posted, box keeps "segunda"
4. WHILE a send runs THEN Alt+↑/↓ SHALL not change conversation, even with an empty box
   - "primeira" Enter, Alt+↓ while the POST waits → same conversation; after it answered → the next one opens
5. WHEN the CI runs `keys.spec.ts` THEN its tests SHALL pass on the first attempt, desktop and phone, in at least three runs in a row
   - three `workflow_dispatch` runs of the `ci` workflow on the branch, each report shows 0 flaky

## Out of scope

| Excluded                                                    | Why                                                                                     |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| The CI retry of the `e2e` job                               | the backlog item says not to touch it (AD-040)                                          |
| Bot and AI tester chats (`bots/*/tester.tsx`)               | no flaky report there; they block typing while a turn runs                              |
| An optimistic bubble in the timeline before the api answers | a separate UX change; the timeline already shows the message as "Enviando" via realtime |

## Assumptions

| Assumption                                          | Chosen default                        | Rationale                                                                                         | Confirmed? |
| --------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------- |
| The flaky test is a real race, not only test timing | fix the screen, keep the test's claim | both CI failures match a race a fast typist can hit; the test asserts what criterion 2 of 17 says | y - Q1     |

**Open questions:** none - Q1-Q4 answered by the product-owner proxy (## Answers).

## Answers

- Q1 Fix the screen rather than only the test: "Fix the screen and keep the test's claim. Both CI failures match a race that a fast typist on a slow network will hit, and an agent who sends the first message twice to a customer is a real product defect, not a test problem." - criteria 1, 2 / Assumptions
- Q2 Enter while the POST runs, no queue: "Keep 17's rule: Enter while the POST runs does nothing, with no queue. Shrinking the busy window to the POST alone fixes the "Enter ignored" complaint without ever sending something the agent did not send." - criterion 3
- Q3 Refuse Alt+↑/↓ while a send runs: "Yes. Refuse Alt+↑/↓ while a send runs, even with an empty box. A failed send must never go unseen, and this is the same protection 13a already gives a draft." - criterion 4
- Q4 A file's caption follows the same rule: "Yes. A file's caption follows the same rule as text: it leaves the box at the press and comes back in front of what was typed since if the upload fails." - criteria 1, 2

## Differences from the source

None - no binding source.

## Sources

- Dashboard Backlog item `e2eflaky-enter` (Ingest 2026-12-21) - binding - scope, done criterion (passes without retry, desktop and phone, several runs), do not touch the e2e retry
- `.specs/features/17-chat-focus-keys/plan.md` criteria 2, 3 - binding - what the box does around a send

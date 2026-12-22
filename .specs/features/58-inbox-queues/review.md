verified_sha: 55ee3f66cb0f008e602c3b913c3e1fc7fab676f9

# Review: 58-inbox-queues

**Verdict: needs a fix pass.** Four defects confirmed by a probe. One breaks a `## Must never` row for people who work in several companies (1), two let the bot back in where a person should keep it out (2 and 3), and one changes a queue's people with no audit row and a wrong answer (4). The owner's decision that a queue is only a filter is respected: no code path uses a queue to decide who sees, takes or answers a conversation. Of the other quoted answers, Q1 to Q5 are respected too.

How it was checked: every commit after 1b8657f was read against the request, the answers, the criteria and the `## Must never` rows, along with the bot entry and hold rules in `packages/db/src/bot.ts`. The probes were throwaway tests on the dev Postgres and Redis, using the seeds of the existing test files, and have been deleted. The existing suites, the browser suite and the screens were not run; the web code was only read. Nothing was checked against real WhatsApp.

## Findings

1. **High - one sweep gives a person one conversation per company, not one, and the limit of 3 unopened is also per company** (criterion 22, Must never row "the first person in gets the whole night's backlog"). `distributeCompany` keeps `served` for one company, and the unopened count filters by `company_id`, while `processInboxDistribute` runs it for every company in the same sweep.
   - Probe: Ana is online and is the only member of a round-robin queue in each of two companies of one agency, with 4 conversations waiting in each. Five calls of `processInboxDistribute` assigned `[2, 2, 2, 0, 0]`. Expected `[1, 1, 1, 0, 0]`. She ends up with 6 unopened conversations; with N companies it is up to N per sweep and 3N unopened.
   - It affects masters and anyone who works in several companies.
   - Fix direction: carry who was served across the companies of an agency within a sweep. The unopened count also has to span companies, which one-company tenant scope cannot see today.

2. **Medium - an answer from the business phone during an unopened assignment loses the bot hold when the conversation is taken back** (the phone rule in `bot.ts`, and the request's "mind the bot rule"). `botOnInbound` holds the bot when somebody answers on the phone. While the conversation is assigned the hold is already on, so nothing records the phone's own hold; `takeBack` then restores `auto_assigned_hold`, the value from before the assignment.
   - Probe, on a number with a bot: customer message, round-robin gives it to Ana, a phone message goes through `ingestInbound` and `botOnInbound`, Ana does not open it, sweep at 7 min. Result: `returned 1`, `waiting`, `bot_hold = false`. Control, same steps with no assignment: `waiting`, `bot_hold = true`.
   - Consequence, from reading: the phone message still blocks bot entry for 2 h (`BOT_HUMAN_REENTRY_MS`). After that a customer message can start the bot in a conversation a person is handling on the phone, which the hold would have prevented until it was resolved.
   - The code follows the letter of criterion 20 ("held only if it was held before the assignment"); the criterion did not foresee a phone answer in between. Fix direction: a phone message on an assigned conversation sets `auto_assigned_hold = true`.

3. **Medium - after a transfer to a queue, the bot hold ends at the next "Give back", not when a person resolves it** (criterion 5: "the bot held until a person resolves it"). `releaseConversation` goes through `setOwner`, which clears `bot_hold`.
   - Probe: Ana takes a conversation and moves it to a queue (`bot_hold = true`), round-robin gives it to Bruno (`true`), Bruno gives it back. Result: `waiting`, `bot_hold = false`.
   - The older rule in `setOwner` says a release lets the bot back, so the two rules conflict; criterion 5 is the newer and more specific one. The bot's re-entry windows still delay it, as in finding 2.
   - Fix direction: remember that the hold came from the transfer and keep it on release, or change criterion 5 if a release is meant to free the bot.

4. **Medium - replacing a queue member with another person of the same name saves the change, writes no audit row and answers with the old member** (criterion 2). `updateQueue` detects member changes by comparing names, after `setMembers` has already written them, then returns `before`.
   - Probe: two people named "Ana", ids ending `0a` and `0b`; queue with `0a`; `updateQueue` with `memberIds: [0b]`. It returned member `0a`; `queue_members` holds `0b`; the audit log has only `queue.created`.
   - Two people with one name is a case the dialog itself expects (`peopleChips` numbers them). Fix direction: compare ids.

## Notes

None of these was probed; all come from reading.

- Criterion 13: `botSay` exists only on messages planned with a typing delay; a bot message queued without one is not waited for. Its send is already queued, so it should still leave, but a retry of that job after the assignment would cancel it.
- Criterion 21: "last message" orders by WhatsApp's whole second, then by a random id, so a customer message and a phone answer in the same second can be read in the wrong order.
- Criterion 20 with a bot that enters after some minutes: if its timer fires while the conversation is assigned and unopened, it does not enter, and the take-back does not schedule it again; the bot can enter only after the next customer message.
- If somebody switches the bot on in the conversation during an unopened assignment that began with the hold on, the take-back puts the hold back.
- `removeMember` clears the round-robin stamp but not `bot_hold`, so an unopened conversation of a removed person waits with the bot held even if it was free before; the hold on removal is older behavior, the lost `auto_assigned_hold` is new.
- `deleteQueue` locks the company row before the conversations; a transaction that holds a conversation and then inserts a row referencing the company could deadlock with it, and one of the two would fail.
- Inbox: if the last visible queue is deleted while its filter is active, the list stays filtered and the control disappears (the effect skips an empty list); the button that shows all conversations resets it.
- Inbox: queues reload on a reconnection, or on events only for people who already receive by turns, so someone just added to a round-robin queue sees the "Receive conversations" switch only after a reload or reconnection.
- Numbers: if loading the queues fails, an admin's card shows the "Create queue" link even when the number has a queue.

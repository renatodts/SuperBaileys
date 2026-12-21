# Bots in WhatsApp groups

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions: 1. Add the Must never row above, plus its test in criterion 21 (a participant who also has a 1:1 conversation with a CRM contact: neither that history nor that contact's fields reach the group AI context or `{nome}`). 2. Say explicitly in the spec what happens to a keyword-only call (no mention) that a cap, a cooldown, the human window or the participant rule refuses. It sends nothing and does not change the group's status [...] A refused direct mention still sends the group to waiting, per AD-043 and criterion 1. 3. The "Bot no grupo" panel section shows a short Portuguese note that in groups the flow does not read or save CRM data [...] 4. Record these answers in plan.md's Answers section. Fix the "Open questions" line [...] Write AD-044 so that it says AD-043's "bots never run in groups" is superseded only for groups with a flow picked." - conditions carried by criteria 21, 33, 27 and AD-044 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** none
**Review:** pending
**Fix pass:** pending
**Break the plan:** round 1 - critical: 1 - high: 4 - C1 a run on a group that was already waiting resolved it and lost earlier calls: criterion 23 now counts every unanswered call since the business last spoke in the group; H1 a participant's plain answer (no mention, no reply) was ignored and the group resolved silently: criterion 12 feeds every message of the run's participant, criterion 23 keeps the group waiting when the participant wrote after the bot's last message; H2 `bot_hold` after every non-resolve end kept the bot off for the night: criterion 23 sets the hold only for handoff reasons, criterion 16 no hold from a phone message without a run, and `endRun` is listed as changing; H3 caps slow but never end a bot-to-bot loop: criterion 31 (fast-reply loop guard ends the run as `loop` with the hold) and criterion 15 (3 runs per participant per 24 h); own numbers matched by participant alt JID too (criterion 10); H4 group AI turns could drain the company's monthly budget: criterion 32 (100 model calls per group per 24 h); low-confidence human priority after release: criterion 16 adds the 1:1 two-hour window after an attendant's or phone message

## Problem

A business number in a WhatsApp group (a customer community, a supplier group, a team group) can
answer there only through a person: bots are refused in every group conversation
(`packages/db/src/bot.ts` `botOnInbound`, "Bots never answer in a group", 24-wa-groups criterion
14, AD-043). A customer who mentions the business in a group at night waits for an attendant
even when the company has a flow or an AI agent that answers the same question in one-to-one
chats. Evidence: Renato's Backlog item `groupbots` ("Bots em grupos de WhatsApp", part (b) of the
WhatsApp groups item, split 2026-12-21): a flow or AI agent triggered in groups by a mention of the
number or by a condition (keyword, participant), reusing the "Chat com IA" step and the existing
bot engine without another engine; the spec must define that the bot replies quoting the message
of whoever mentioned it, never answers other bots nor every group message, has per-group limits
so it does not look like spam, and a human attendant who has the group keeps priority.

When this ships, a company admin opens a group's side panel, picks one of the company's flows
(which may contain a "Chat com IA" step) and, optionally, keywords and which participants may call
it. From then on, when someone in that group mentions the number or writes a keyword, the flow
answers that person in the group, each reply quoting their message, and follows up only on that
person's mentions or replies. It stops when an attendant takes the group, when the per-group
limits are hit, or when the flow ends; groups without a flow picked never get a bot.

## Must never

| Must never                                                                                  | Mechanism                                                                                                                                                                                               | Criterion  |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| A bot answers in a group nobody switched on (public spam in every group the number is in)   | the group entry rule requires `wa_groups.bot_agent_id` set by a company admin; default null; existing groups stay null                                                                                  | 1, 2       |
| A bot answers every group message                                                           | entry only on a mention of the number or a configured keyword; follow-ups only from the run's participant                                                                                               | 6, 7, 12   |
| A bot answers another bot (two bots loop in a group)                                        | never on `fromMe`; never on a participant who is one of the company's own WhatsApp numbers; 3 runs per participant per 24 h; a fast-reply loop guard ends the run and holds the bot until a person acts | 10, 15, 31 |
| A bot looks like spam (bursts of bot messages in a group)                                   | per group: at most 6 runs started and 20 bot messages per rolling hour; one active run per group (existing unique index); one WhatsApp message per turn                                                 | 13, 14     |
| A bot answers while an attendant has the group                                              | entry and every turn require `owner_type` not `user`; any human ownership change ends the run (existing `setOwner` -> `endRunForHuman`); phone message ends it                                          | 16, 17     |
| A bot writes group members into the CRM or reads a CRM contact's data into a group          | group runs read no contact and apply no contact effects; AI CRM tools are not offered in groups; `{nome}` is the participant's WhatsApp name                                                            | 19, 20     |
| The AI reads other participants' messages (privacy, cost)                                   | group AI context holds only the run participant's consumed messages and this run's bot messages                                                                                                         | 21         |
| A bot reply quotes or addresses the wrong person                                            | each bot message quotes the message the turn answers, with that message's `participant`                                                                                                                 | 8          |
| A bot answers old messages (offline batch, before the flow was picked)                      | existing freshness rule with `wa_groups.bot_since` in place of `bot_linked_at`; offline batch never triggers                                                                                            | 11         |
| A bot sends to a group the number left or where only admins write                           | the entry rule and every turn check `left_at` and announce/`self_admin`; the run ends without sending                                                                                                   | 18         |
| Switching the 1:1 bot of a number on or off changes group runs                              | group runs never read `wa_numbers.bot_agent_id`; `endRunsWhere({numberIds})` skips group conversations                                                                                                  | 3, 24      |
| Someone without the right changes a group's bot                                             | `PUT /conversations/:id/group/bot` requires `canManageCrm` (the role that manages flows); 404 for another company's group                                                                               | 25         |
| A call to the business is silently lost (another participant's, or one from before the run) | at the run's end the group is resolved only when no call to the business arrived since the business last spoke there, other than what the run consumed; otherwise waiting                               | 23         |
| Group bots drain the company's AI budget and stop 1:1 AI support                            | at most 100 model calls per group per rolling 24 h; past it the run ends as `ai_budget` and the group waits                                                                                             | 32         |
| The bot jumps into a conversation an attendant just had                                     | no new run within 2 h of an attendant's or the phone's message in the group (the 1:1 human window)                                                                                                      | 16         |
| A group run brings a participant's private 1:1 conversation or CRM data into the group      | the group AI context reads only this run's consumed messages and bot messages; the participant is never resolved to a CRM contact; db test with a participant who has a 1:1 chat                        | 19, 21     |
| A mention or message text is logged                                                         | no new log line carries text (AD-006)                                                                                                                                                                   | 26         |

## External behavior

| Behavior relied on                                                                                                                                                                  | Verified by | Evidence                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| A group message carries the author (`key.participant`, `participantAlt`) and `contextInfo.mentionedJid`; the gateway already turns these into `sender`, `mentionsMe`, `repliesToMe` | test        | 24-wa-groups `apps/wa-gateway/test` normalize tests; AD-043                                                                                   |
| A quote in a group needs the quoted author's `participant`, else WhatsApp attributes it to the group                                                                                | doc         | 24-wa-groups plan External behavior row; gateway `processSend` already sends `quoted.participant` (24-wa-groups criterion 18)                 |
| A bot cannot tell another bot from a person on WhatsApp: message ids of Baileys (`3EB0` + hex) and of WhatsApp Web have the same shape                                              | doc         | baileys 7.2.4 `lib/Utils/generics.js` lines 135-151 (`generateMessageID`, `generateMessageIDV2`), read 2026-12-21; so no id heuristic is used |
| WhatsApp can't be reached from the sandbox; gateway behavior is tested with the FakeSocket harness                                                                                  | test        | `apps/wa-gateway/test/harness.ts`; README real-phone check gets a group-bot step (AD-012)                                                     |

## Shape

Reuses the bot engine and the run machinery end to end (`bot_runs`, `applyTurn`, `endRun`, the
`bot-ai` job, the send queue with `quoted`); a group run is a run whose conversation has a
`group_id` and whose counterpart is one participant. Every rule that changes an outcome (the group
entry rule, which messages feed a run, caps, cooldown, own-number detection, end status, quote
target, AI context) runs in `packages/db/src/bot.ts`, `bot-ai.ts` and a new `group-bots.ts`, all
covered by db tests; the screen only edits the settings.

1. Group message -> `apps/wa-gateway` (exists, unchanged) -> `wa-group-inbound` -> `apps/worker`
   `processWaInbound` (exists) -> `ingestInbound` (exists, unchanged) -> `botOnInbound` (exists)
2. `botOnInbound` (exists) - for a group conversation calls `groupBotOnInbound` in
   `packages/db/src/group-bots.ts` (new) instead of returning nothing: the group entry rule, the
   follow-up rule, caps; starts or advances the run with `bot_runs.participant` set (door 2)
3. `applyTurn` / `storeTexts` (exist) - in a group: `to` is the group JID, each text quotes the
   turn's input message (`payload.quotedId`, `payload.quoted`), no contact effects
4. `bot-ai` worker job (exists) -> `prepareAiTurn` / `applyAiTurn` (exist) - in a group: the
   participant context, no CRM tools, same re-checks under the conversation lock
5. `deliverBot` (exists) -> `enqueueSend` (exists) with `quoted` -> gateway `processSend` (exists)
6. Settings: web group panel (exists) -> `PUT /conversations/:id/group/bot` (new) ->
   `setGroupBot` in `group-bots.ts` (new) persists `wa_groups.bot_*` (door 1);
   `GET /conversations/:id/group` (exists) returns them

```mermaid
flowchart LR
    WA[WhatsApp group] -->|1 message| GW[wa-gateway]
    GW -->|wa-group-inbound| W[worker processWaInbound]
    W -->|1 ingestInbound| DB[(messages, conversations)]
    W -->|2 botOnInbound -> groupBotOnInbound| R[(bot_runs participant)]
    R -->|3 applyTurn quoted| Q[send queue]
    W -->|4 bot-ai job| AI[model]
    W -->|5 deliverBot enqueueSend| Q
    Q -->|5 processSend| GW2[wa-gateway] --> WA
    WEB[web group panel] -->|6 PUT group/bot| API[api] --> G[(wa_groups bot settings)]
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | "a bot run" meant a run with the conversation's CRM contact; now a run serves either the contact (1:1) or one group participant (`bot_runs.participant`). Who branches on the contact today: `bot.ts` (`botOnInbound`, `botOnTimeout`, `applyTurn`, `runContext`, `agentServes`, `requeueAi`), `bot-ai.ts` (`prepareAiTurn`, `applyAiTurn`), `ai-crm.ts` (tool writes, refuses without a 1:1 contact), web `bots/switch.tsx` (1:1 only, unchanged)                                                                                                                      |
| stored data | nothing to migrate: new nullable / defaulted columns; every existing group has no bot and every existing run has no participant                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| readers     | group panel (criterion 27); chat timeline shows `bot_start`/`bot_end` events and bot messages with quotes (existing rendering, criterion 28); bot reports none; `listConversations` owner filter "Bot" includes groups (existing, unchanged)                                                                                                                                                                                                                                                                                                                            |
| shared code | `endRun` - group runs: end status by criterion 23, hold only for handoff reasons (callers: every end path in `bot.ts`, `bot-ai.ts`, `ai-crm.ts`); `windowOpen` - group: only the human window; `BotSend` gains optional `quoted` - callers `deliverBot` (worker), `botOnInbound` retry path; `endRunsWhere({numberIds})` - callers `bot-agents.ts` number unlink: restricted to 1:1 conversations; `GroupPanel` type - callers web `group-panel.tsx`, api route: gains `bot`; `botOnTimeout` / `botOnIdle` - groups never schedule `timeout`; idle reads the group rule |

```mermaid
erDiagram
    wa_groups }o--o| bot_agents : "answered by"
    wa_groups ||--o| conversations : "talks in"
    conversations ||--o{ bot_runs : "has"
    bot_runs }o--|| wa_group_participants : "serves (by jid)"
    conversations ||--o{ messages : "holds"
```

New: `wa_groups.bot_agent_id` (composite FK to `bot_agents` in the same company, `ON DELETE SET
NULL (bot_agent_id)`), `wa_groups.bot_keywords`, `wa_groups.bot_participant_mode`,
`wa_groups.bot_participants`, `wa_groups.bot_since`; `bot_runs.participant` (door 1, 2).

```mermaid
stateDiagram-v2
    [*] --> resolved
    resolved --> waiting : mention of the number (24-wa-groups)
    waiting --> open_bot : entry rule passes (mention or keyword)
    resolved --> open_bot : entry rule passes (keyword)
    open_bot --> resolved : flow ends, or idle 10 min, and no one else called the business
    open_bot --> waiting : handoff, limit, error, or someone else called during the run
    open_bot --> open_user : attendant takes or replies (run ends "human")
    waiting --> open_user : attendant takes
```

## Surface

| Route                              | In                                                                                                                                      | Out                                          | Status                                                                                                        | Who                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `PUT /conversations/:id/group/bot` | `agentId` (uuid or null), `keywords` (0-10 strings, 2-40 chars), `participantMode` (`all`/`only`/`except`), `participants` (0-256 JIDs) | `{ bot: GroupBotSettings }`                  | 200; 400 `invalid_group_bot`; 404 not a visible group conversation; 403 `forbidden`; 422 `invalid_agent`; 401 | members who `canManageCrm` the conversation's company; others 403; another company 404 |
| `GET /conversations/:id/group`     | -                                                                                                                                       | adds `bot: GroupBotSettings`, `canManageBot` | 200; 404; 401 (unchanged)                                                                                     | unchanged                                                                              |

## Landing

| One-way door                       | Literal shape                                                                                                                                                                                                                                                                                                                                      | Alternative rejected                                                                                                                                                                     |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. group bot settings on the group | `wa_groups.bot_agent_id uuid null` FK `(bot_agent_id, agency_id, company_id)` -> `bot_agents` `ON DELETE SET NULL (bot_agent_id)`; `bot_keywords text[] not null default '{}'`; `bot_participant_mode text not null default 'all'` CHECK in (`all`,`only`,`except`); `bot_participants text[] not null default '{}'`; `bot_since timestamptz null` | settings on the flow agent ("answer in groups") - one switch would turn a bot on in every group of the number, the spam the request forbids; a separate table - one row per group anyway |
| 2. run counterpart                 | `bot_runs.participant text null` (the participant JID as stored in `wa_group_participants.jid`; null for 1:1); one active run per conversation stays (`bot_runs_active_key`)                                                                                                                                                                       | one active run per participant - two flows talking to two people at once in one group doubles the noise and breaks the conversation-level owner                                          |
| 3. decision                        | AD-044 in `.specs/STATE.md`; AD-043's "bots never run in groups" is superseded for groups with a flow picked                                                                                                                                                                                                                                       | -                                                                                                                                                                                        |

- Nothing else in this change is hard to reverse

## Side effects

| Item                    | Applies? | Where                                                                                                                                        |
| ----------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Audit sentence          | yes      | `group.bot` audit action with agent name and keyword count; sentence in `auditSentence` (criterion 25)                                       |
| Tenant isolation        | yes      | new columns on tables with RLS already; composite FK keeps the agent in the company (criterion 2)                                            |
| Access                  | yes      | new route: 401, 403, 404 (criterion 25)                                                                                                      |
| Error texts             | yes      | `invalid_group_bot`, `invalid_agent` in the inbox error texts (criterion 27)                                                                 |
| Queue or job            | no       | reuses `wa-group-inbound`, `bot-events`, `bot-ai`; payload of `wa.send` already has `quoted`                                                 |
| Realtime                | yes      | settings change publishes `conversation` for the group (criterion 27)                                                                        |
| Migration               | yes      | 0024 additive columns, 0025 FK (criterion 2)                                                                                                 |
| Screen or control       | yes      | group panel section (criterion 27), 1280x800 and 390x844, e2e                                                                                |
| Copy                    | yes      | Portuguese labels in the panel                                                                                                               |
| WhatsApp behaviour      | yes      | README real-phone check step for group bots (criterion 29)                                                                                   |
| Contact data            | no       | group runs store no contact data; `bot_runs.participant` is a JID already in `wa_group_participants` (covered by the LGPD item's group note) |
| Logs                    | yes      | no text in logs (criterion 26)                                                                                                               |
| Paid service            | no       | none                                                                                                                                         |
| Deploy, Docs, Decisions | yes      | AD-044, architecture inbound/bot notes, packages/db AGENTS.md, README                                                                        |

## Criteria

### S1: a mention in a group with a flow picked gets a quoted bot reply (P1)

A company admin picks a flow for a group; a participant mentions the number; the flow's first
message goes to the group quoting that participant's message.

**Acceptance Criteria**

1. The system SHALL never start a bot run in a group whose `bot_agent_id` is null, which is the
   default for every new and existing group
   - group with no flow, message mentioning the number -> no run, conversation goes to waiting as
     in 24-wa-groups
2. IF the agent named is another company's, deleted or not a flow agent THEN the system SHALL answer
   `PUT /conversations/:id/group/bot` with 422 `invalid_agent` and store nothing;
   deleting the picked agent SHALL set the group's `bot_agent_id` to null
3. The group entry rule SHALL use the group's picked agent and never `wa_numbers.bot_agent_id`; the
   agent must be active and its flow valid (`checkFlow`); the agent's 1:1 `entryMode` and
   business hours SHALL NOT apply in groups
   - number has no 1:1 bot, group has flow A -> A answers; number has 1:1 bot B, group has none -> no run
4. WHEN a fresh group message mentions the number THEN the system SHALL start, for a non-`fromMe`
   message (`payload.mentionsMe`) from a participant who passes the participant rule (criterion 9), a run of
   the group's agent with `bot_runs.participant` = the sender's JID, set the conversation `open`,
   owner `bot`, write the `bot_start` event, and send the flow's first turn
5. IF the group conversation is owned by a user THEN the system SHALL NOT start a run, nor when it
   has `bot_hold`, `bot_off`, or already has an active run
6. A message that mentions everyone (`mentionAll`) or only replies to a business message SHALL NOT
   start a run; a keyword (criterion 7) or a direct mention SHALL
7. WHEN a group run sends a turn THEN each bot message SHALL be sent to the group JID quoting the
   message the turn answers (`quoted.id`, `quoted.participant` = that message's sender JID,
   `quoted.text`) and store `payload.quotedId`; a turn with no input message (an AI turn after the
   debounce, a bridge) SHALL quote the latest message of the run's participant that the run
   consumed; a retry of a pending bot message SHALL resend it with the same quote
   - mention by Ana, reply by the bot quotes Ana's message with participant Ana's JID

### S2: keywords, participants and follow-ups

The run follows only its participant; keywords and the participant rule decide who starts one.

7. WHEN the group has keywords and a fresh message's text or caption contains one as a whole word,
   compared without case and accents THEN the entry rule SHALL treat it as a call, even without a
   mention
   - keyword "preço": "qual o PRECO?" -> starts; "precos" -> no; "apreço" -> no; keywords empty ->
     only mentions start
8. The participant rule SHALL be: mode `all` - anyone; `only` - the sender's JID or alt JID is in
   `bot_participants`; `except` - neither is in it; `only` with an empty list SHALL start nothing
9. WHILE a group run is active, a fresh message SHALL feed it only WHEN its sender (JID or alt JID)
   is the run's participant; any other message SHALL be stored as usual and SHALL NOT be stamped
   `bot_turn_at`, advance the run or start another
   - run for Ana: Ana types "12345" without reply or mention -> fed; Bruno mentions the number ->
     ignored (and criterion 23)
10. IF a group message is in the offline batch, older than 10 min when processed (`BOT_FRESH_MS`),
    or older than the group's `bot_since` (set each time the agent is picked or changed) THEN it
    SHALL neither start nor feed a run
11. IF the sender is one of the company's own WhatsApp numbers (a `wa_numbers.phone` of the
    company matching the user part of the sender's JID, alt JID, or the participant row's alt JID)
    or the message is `fromMe` THEN the system SHALL NOT start or feed a run
12. The handoff keywords of the agent (`wantsHuman`) SHALL work in a group run as in 1:1

### S3: limits and human priority

13. IF 6 runs started in the group in the last 60 minutes THEN the entry rule SHALL NOT start
    another, sending nothing
14. IF a turn would make the group's bot messages in the last 60 minutes exceed 20 THEN the system
    SHALL send only up to 20 and end the run as `limit` (the conversation goes to waiting); the
    agent's per-run `maxMessages` SHALL still apply
15. IF the same participant's previous run in the group ended less than 5 minutes ago, or 3 runs
    for that participant started in the group in the last 24 hours THEN the entry rule SHALL NOT
    start a run for them
16. WHEN an attendant takes, is assigned or replies in the group, or a message is sent from the
    business phone in the group THEN the active run SHALL end (`human`) as in 1:1; no new run SHALL
    start while a user owns the group, nor within 2 hours of an attendant's or the phone's message
    in the group (`BOT_HUMAN_REENTRY_MS`, counted after `bot_since`); a phone message with no active
    run SHALL NOT set `bot_hold` on a group
17. WHILE a user owns the group, no turn of a run SHALL be applied, including an AI answer that
    returns after the owner changed (existing re-check under the conversation lock)
18. IF the group has `left_at` set, or announce on and `self_admin` false THEN the entry rule SHALL
    NOT start a run, and an active run's next turn SHALL end it as `agent_off` without sending
19. WHEN a group run ends as `end` (with or without resolve) or `idle` THEN the group SHALL be
    resolved only IF no call to the business (a non-`fromMe` message with `mentionsMe`,
    `mentionAll` or `repliesToMe`) arrived after the business's last message in the group before
    the run started, other than the messages this run consumed, AND the run's participant wrote
    nothing after the bot's last message; otherwise the group SHALL go to waiting. Every other end
    reason SHALL put the group in waiting. `bot_hold` SHALL be set only for `handoff`,
    `customer_asked` and `loop` (criterion 31); the other reasons leave it clear so the next call
    can start a run once the caps allow
    - run ends quietly, nobody else called -> resolved; Bruno mentioned the number during the run
      -> waiting; Bruno mentioned it before Ana's run started -> waiting; the run ends `limit` ->
      waiting without hold, a mention an hour later starts a run
20. Changing or unlinking a number's 1:1 bot (`endRunsWhere({numberIds})`) SHALL NOT end group
    runs; switching off or deleting the picked agent SHALL end them (`agent_off`)
21. A group run SHALL go idle after 10 minutes without a fed message (`bot.idle`), not 30
22. IF, in one group run, 3 messages of the participant arrive less than 3 seconds after the bot's
    previous message THEN the run SHALL end as `loop` with `bot_hold` set (the group waits for a
    person), sending nothing more
    - another bot answering instantly three times -> run ends; a person answering in 10 s -> fed
23. IF the group's runs made 100 model calls (`ai_usage` rows of runs of this conversation) in the
    last 24 hours THEN the next AI turn of a group run SHALL end the run as `ai_budget` without a
    call; the company's monthly budget SHALL still apply

### S4: what the bot reads and writes

19. A group run SHALL read no CRM contact and apply no contact effect (set name, set field, add
    tag are skipped); field and tag conditions SHALL see no value; `{nome}` SHALL be the
    participant's WhatsApp name (`payload.sender.name`, else the participant row's name, else empty)
20. A group AI turn SHALL NOT offer the CRM tools (`ler_contato`, `salvar_campo`,
    `adicionar_etiqueta`, `remover_etiqueta`, `criar_negocio`, `mover_negocio`); default tools and
    skills stay as the agent has them; web search privacy SHALL use the participant's phone
21. A group AI turn's context SHALL hold only the messages of the run's participant that the run
    consumed (`bot_turn_at` set, after the run's start) and this run's bot messages
    (`payload.botRunId`), the last 30, oldest first; never other participants' messages
    - Ana also has a 1:1 conversation and a CRM contact with fields: neither that history nor
      those fields reach the group context, and `{nome}` is her WhatsApp name in the group
22. IF a call refused by a cap, the cooldown, the human window or the participant rule was a
    keyword without a mention THEN the system SHALL send nothing and leave the group's status as
    it was; a refused direct mention SHALL still send the group to waiting (24-wa-groups)
23. No new log line SHALL carry message text, keywords or names (AD-006)

### S5: the settings screen

25. `PUT /conversations/:id/group/bot` SHALL answer 401 without a session, 404 for a conversation
    that is not a visible group, 403 `forbidden` for a member who cannot manage the company's CRM;
    it SHALL write audit `group.bot` with the agent name (or none) and keyword count
    - keywords: 11 items, an item of 1 or 41 chars, a participant not a JID -> 400
      `invalid_group_bot`; keywords trimmed and deduplicated without case
26. WHEN a company admin opens a group's side panel THEN the system SHALL show a "Bot no grupo"
    section with the flow picker ("Nenhum" by default), keywords, and who may call it ("Todos",
    "Só estes participantes", "Todos menos estes" with the group's participants to tick); WHEN
    they press "Salvar" THEN the panel SHALL show "Salvo." only after the api answered 200, the
    api's error text otherwise, and other open panels SHALL refresh (realtime `conversation`);
    the section SHALL say that in groups the flow does not read or save CRM data; a member
    without the right SHALL see the current flow's name read only; it SHALL work at
    1280x800 and 390x844
27. The chat timeline SHALL show group bot messages with their quote and the `bot_start` /
    `bot_end` events as for 1:1 (existing rendering), and the e2e seed's group SHALL get a case
    that saves the settings in the panel
28. The README real-phone check SHALL gain a group-bot step: a mention gets a quoted reply, a
    second mention by another participant during the run is not answered, an attendant taking
    the group stops the bot

## Out of scope

| Excluded                                                                 | Why                                                                                                                              |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Several runs at once in one group (one per participant)                  | doubles the noise; door 2 keeps one per group; Backlog note if asked                                                             |
| Detecting other bots by message id or behaviour                          | WhatsApp ids of bots and people look the same (External behavior); caps, cooldown, own numbers and the participant rule bound it |
| The bot mentioning the participant (`@Ana`) in its replies               | the quote addresses the person; mentions notify and add noise                                                                    |
| A group bot in the flow editor's "Testar"                                | the test chat is 1:1 and unchanged                                                                                               |
| Group-level schedules (only answer at night) and per-group rate settings | fixed limits first; a later backlog item if needed                                                                               |
| Bot reports per group                                                    | no bot reports exist yet                                                                                                         |

## Assumptions

| Assumption | Chosen default | Rationale | Confirmed? |
| ---------- | -------------- | --------- | ---------- |

**Open questions:** none - all resolved or logged above.

## Answers

Questions Q1-Q10 were asked to the product-owner proxy (2026-12-21); its replies, verbatim:

- Q1 where configured: "Per group, in the group's side panel, default \"Nenhum\" (none). A switch on the flow would turn the bot on in every group the number is in at once." - criteria 1, 27, door 1
- Q2 who may change it: "Use `canManageCrm` (company admins and agency masters); other members see it read only." - criteria 25, 27
- Q3 concurrency: "One active run per group, serving the participant who called. Calls from other participants are not answered by the bot and leave the group waiting for an attendant." - criteria 5, 12, 23, door 2
- Q4 what starts a run: "Accept the recommendation. A run starts on a direct mention of the number or a configured keyword (whole word, case and accent insensitive, up to 10). A mention of everyone or a plain reply to a business message does not start one. The participant rule is all / only these / everyone except these." - criteria 4, 6, 7, 9
- Q5 limits: "Accept the fixed limits: per group: 6 runs started and 20 bot messages per rolling hour; per participant: a 5-minute cooldown and 3 runs per 24 h; 100 AI model calls per group per 24 h; a group run goes idle after 10 minutes." - criteria 13, 14, 15, 30, 32
- Q6 other bots: "never answer `fromMe`, nor any of the company's own WhatsApp numbers (matched by JID and alt JID); a loop guard: 3 messages arriving under 3 seconds after the bot's message end the run as `loop` and hold the bot until a person acts; the caps, plus \"everyone except\" so an admin can exclude a known bot." - criteria 9, 10, 31
- Q7 CRM in groups: "Accept. Group runs never read or write CRM contacts. Steps that set name, fields or tags are skipped, and field and tag conditions see no value. The AI's CRM tools are not offered. `{nome}` is the person's WhatsApp name." - criteria 19, 20
- Q8 follow-ups and end: "while a run is active, every message from its participant feeds it; at the end, the group is resolved only if nothing else called the business, otherwise it waits for an attendant; `bot_hold` is set only for `handoff`, `customer_asked` and `loop`; other ends leave it clear." - criteria 12, 23
- Q9 entry mode: "No. In groups the call itself is the trigger and the bot answers at once. The 1:1 \"after N minutes\" and business-hours modes do not apply. The 2 h window after a human message (AD-032) still applies, per criterion 16." - criteria 3, 16
- Q10 reply style: "Accept. Every bot message in a group quotes the message it answers, with the quoted author's `participant`, and the bot does not @mention the person." - criterion 8, Out of scope
- Must never: "Accept all 16 rows of the plan's table and add one: \"A group run brings a participant's private 1:1 conversation with the business (or their CRM data) into the group.\"" - Must never row, criterion 21

## Differences from the source

None - no binding source; the Backlog item's scope note is the request

## Sources

- Backlog item `groupbots` scope note (Renato's queue, 2026-12-21) - binding - the request
- 24-wa-groups plan and AD-043 - the group model this builds on

# packages/shared

The contracts between processes: queue names, job payloads (each a zod schema), job options and
the small `enqueue*` helpers, plus the realtime event schema. Every producer and consumer imports
from here, so a payload is defined once.

## Entry files

- `src/queues.ts` - `QUEUES.system` and the ping job
- `src/wa.ts` - `WA_QUEUES` (`wa-session-status`, `wa-inbound`, `wa-group-inbound`,
  `wa-message-update`, `wa-group-update`, `wa-send-expiry`), `waGroupUpdateSchema`, `isGroupJid`, `waSendQueueName`, `waReadQueueName`, `waPresenceQueueName` and `enqueuePresence` (AD-059), job options `WA_JOB_OPTIONS`,
  `WA_EVENT_JOB_OPTIONS`; history (AD-045): `WA_HISTORY_INBOUND_QUEUE` (`wa-history-inbound`),
  `waHistoryQueueName`, `waHistoryFetchSchema`, `waHistoryBatchSchema`, `enqueueHistoryFetch`;
  names (AD-087): `WA_CONTACT_NAMES_QUEUE` (`wa-contact-names`), `waContactNamesSchema`;
  progress (AD-047): `WA_HISTORY_KEYS.wait`/`limits`, `historyJobsQueued`, realtime kind `history`
- `src/special.ts` - `waSpecialSchema`, `waPollSchema`, `cleanText`, the text of a poll (AD-081)
- `src/media.ts` - `MEDIA_QUEUES` (`wa-media-expiry`), `waMediaQueueName`
- `src/wa-ask.ts` - questions of the api to a number's gateway with an awaited answer, `wa-ask-<numberId>` and `wa-photo-<numberId>`, and their daily limits (AD-080)
- `src/bot.ts` - `BOT_QUEUE` (`bot-events`, incl. `bot.say`, AD-059, and `bot.enter`, AD-095), `BOT_AI_QUEUE` (`bot-ai`, incl. `bot.mcp`, AD-072, and `bot.summary`, AD-153), `BOT_HTTP_QUEUE` (`bot-http`, AD-066), `BOT_HOOKS_QUEUE` (`bot-hooks`, AD-070)
- `src/store-send.ts` - `STORE_SEND_QUEUE` (`store-send`), its scheduler and the hint that asks for a sweep now (AD-089); `src/store-check.ts` - the same for the daily check of the stores' orders (AD-093)
- `src/inbox-distribute.ts` - `INBOX_DISTRIBUTE_QUEUE` (`inbox-distribute`), its scheduler, and who is using the panel (`markPanelOnline`, `panelOnline`; AD-076)
- `src/flow-reads.ts` - the flow keys the running worker says it reads (AD-107): a new step key of an additive change goes through it
- `src/tag-similar.ts` - `TAG_SIMILAR_QUEUE` (`tag-similar`) and its daily scheduler (AD-083)
- `src/privacy.ts` - `PRIVACY_QUEUE` (`privacy`), its scheduler and hint, and removing the waiting sends of who was erased (AD-113)
- `src/number-removal.ts` - what a removed number leaves in Redis: its waiting sends, queues and keys (AD-148). A new queue or key of a number is added there
- `src/transcribe.ts` - `TRANSCRIBE_QUEUE` (`transcribe`), `transcribeSchema`, per-attempt `transcribeJobId`, `enqueueTranscription` (AD-046)
- `src/realtime.ts` - event schema and `publishRealtime` on Redis `rt:events`
- `src/slots.ts` - `takeSlot`: in-flight slots on a Redis sorted set (AI tests, bot turns, transcriptions);
  tested in `apps/api/test/slots.test.ts`, which has a Redis client; its Lua script
  writes after `TIME`, so it needs Redis 5 or later (prod and dev run Redis 7)

## Rules that bind it

- AD-008 - every new queue name and job payload lives here with a zod schema
- AD-011, AD-014 - job options and which jobs are retried
- AD-016 - realtime events carry ids only, never content
- AD-005 - open-source BullMQ only
- Index and full text: [decisions](../../docs/decisions.md)

## How to test it

- `pnpm --filter @superbaileys/shared test`
- A new queue also appears in `docs/architecture.md` (`pnpm docs:check` fails otherwise)

## Do not

- Do not put a rule about stored data here: it is contracts only
- Do not add a realtime field with text, names or phones
- Do not rename a queue or a job type without draining it first: jobs in Redis keep the old name

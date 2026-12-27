# Search the knowledge base by meaning

**Approved:** 2026-12-25 - Approved by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with changes, all taken: "Off" instead of "None", progress in documents, the texts of
the tab, one link in the knowledge base while it is off, the use of the month apart, bge-m3 measured before a tag, and Renato told that the word search alone goes from 33 to 32 of 56.
**Break the plan:** round 1 (fresh agent) - 1 critical, 4 high, 6 medium, 1 low, all taken: the first two hits by words are always kept, or a code could be locked out; an edit or a new name
clears the vector; the address of the connection is part of the choice; a passage the provider refuses is skipped instead of holding the rest; locks and one transaction for each document split again; late
answers never touch a newer choice; taking a connection away is refused as deleting it is; slow providers hold only themselves; the update test gets a real document.
**Review:** a fresh code reviewer and a fresh visual reviewer, one fix pass ([review.md](review.md)).
**Side effects check:** audit, tenant isolation, access, error texts, queue, migration, update test, screen, copy, contact data, logs, docs, decisions - found and fixed: the test that lists who may call a model.
**Docs check:** `docs/user-guide.md`, `docs/architecture.md`, `docs/decisions.md`, `docs/privacy.md`, `docs/privacy/processing-agreement.md`, `.specs/STATE.md`, the `AGENTS.md` of `packages/ai`, `packages/db` and `apps/worker`.

## Problem

An AI agent finds a passage of the knowledge base only when the customer uses its words. "Can I send the shoes back?" finds nothing in a
document called "Exchange policy". In a measurement of 2026-12-25 with 12 documents of a shop and 56 questions written as customers write, in Portuguese,
today's search had the right passage among its 5 in 33 of the 56.

Renato, 2026-12-25, after comparing the choices: "Yes! go for it", to embeddings made by the workspace's AI connection (Cloudflare suggested),
kept in the Postgres of today, joined with the word search, and documents split by subject with rules.

When this ships, a workspace admin picks a connection in Settings › AI connections, and agents find what answers the question whatever its words.
A workspace that picks none keeps the word search, over passages that are each about one subject.

## What was measured

The corpus above; two small open models run locally, because bge-m3 cannot be downloaded in the sandbox. Questions with the right passage among the first 5, 8, 10:

| Search                                     | 5   | 8   | 10  |
| ------------------------------------------ | --- | --- | --- |
| words, split of today                      | 33  |     |     |
| words, split by subject                    | 30  | 31  | 32  |
| meaning, split by subject (embeddinggemma) | 54  |     | 56  |
| both joined, split by subject (the same)   | 54  | 56  | 56  |
| both joined (qwen3-embedding 0.6B)         | 52  |     |     |

- Vectors rounded to 8 bits give the same result as whole ones, in a quarter of the space.
- No lowest similarity separates a question that has an answer from one that has none (0.41 to 0.52 against hits from 0.37), so none is used.
- Comparing 2,500 vectors of 1,024 numbers in Node: 47 ms, reading included.
- With up to 10 passages the word search alone finds 32 of 56, against 33 today. Joined, with the first 2 by words always kept: 56 in the first 8.
- bge-m3 itself is measured in dev through a real Cloudflare connection before a version with this is tagged: at least 50 of the 56 in the first 8, or Renato decides.

## Must never

| Must never                                                      | Mechanism                                                                                                                                                   | Criterion |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A passage of another workspace is found                         | every read is inside `withTenant` and filters by workspace; RLS on the setting, `kb_chunks` as today                                                        | 17        |
| The customer waits or gets no answer because the provider fails | the question has 4 s, outside any transaction; any failure falls back to the word search, and a failure pauses the next tries                               | 14, 15    |
| Text leaves the installation without the admin's choice         | off until an admin picks a connection; the list of who receives data names it                                                                               | 7, 11     |
| Passages of one model are compared with another's               | each vector carries the `space` of the setting that made it, new when connection, its address or model changes                                              | 9         |
| An edit is answered with the vector of the old text             | a vector is stored only if the passage's text and the document's title are still those that were sent                                                       | 8         |
| Indexing silences a bot                                         | tokens of `embed` stay out of the sum that the bot's limit reads, and have the same limit for themselves; the shared Cloudflare quota is told on the screen | 10        |
| Texts or questions end in a log                                 | logs have ids, codes and counts only                                                                                                                        | 12        |

## Shape

**Split** (`packages/db/src/knowledge-chunks.ts`): a title, a question or a paragraph opens a subject, whose title is repeated on each of its passages; very
short subjects (under 150 characters) are joined; still at most 1,200 characters. `kb_chunks.chunker` says which rules made the row; the version before
writes none, so its rows get 1 and are split again later.

**Data.** `kb_chunks` gets `chunker integer default 1`, `embedding bytea null` (one signed byte for each number) and `embedding_space uuid null`. New `kb_search`, one row per
workspace: `connection_id`, `base_url` (the connection's when `space` was made), `model`, `space`, `failures`, `retry_at`, `last_error`; the row exists = it is on. Keys as `ai_transcription` has. `ai_usage.source` accepts `embed`.
Embeddings are in the backup, as they are ordinary columns.

**Background** (queue `kb-index`): once a minute, and right after a document or the setting is saved, for each workspace with work: first splits again documents of old rules, then
asks vectors in batches of 20 passages, each sent with its document's title, and stores them. One workspace at a time in turns, so a large base does not hold the others. Three workspaces run at once, one call each, 15 s at
most. Splitting again takes one document for each transaction, with the locks of an edit, and reads the text after them. Saving a document clears the vector of each passage whose text changed, and all if the title did.
A failure stores its code and when to try again, only if the choice is still the one that was sent: a spent daily quota after 00:05 UTC, anything else in 1 minute, then 5, 15 and 60. When the provider refuses the input
itself, the passages go one by one, and one that is refused alone is skipped for that `space`, with no pause.

**Search** (`findKnowledge`, `packages/db`): used by the bot turn and both testers, which pass it the function that calls the provider.

```mermaid
sequenceDiagram
    participant T as search_knowledge
    participant F as findKnowledge
    participant P as provider
    participant D as Postgres
    T->>F: question
    F->>D: setting of the workspace
    F->>P: vector of the question (4 s)
    F->>D: words, and vectors of the space
    F-->>T: up to 10 passages, 6,000 characters
```

The two lists are joined by position (reciprocal rank, `1/(5 + position)`, words weighing 0.15), and the first 2 by words are always there, so a code or a passage that has no vector yet is never pushed out. When meaning was used, the text ends with a line that tells the model that these are the
closest passages and may not have the answer.

**Routes:** `GET` and `PUT /workspaces/:id/knowledge-search`, admins of the workspace: `{connectionId, model}` in; out also `documents`, `ready`, `error`, `retryAt`. The `PUT` asks for one vector
before it stores a new choice, so a wrong model is told at once: 400 `ai_*` as the test of a connection.

**Screen:** a third tab in Settings › AI connections, "Knowledge base search": connection ("Off (search by words)"), model, and one line with how many documents are ready or why it stopped.
While it is off and there are documents, Bots › Knowledge base has one link to it.

## Criteria

### S1: split by subject

1. WHEN a document is saved THEN each title, question or paragraph SHALL start a passage, with its title on each passage of the subject, and very short ones SHALL be joined
2. A passage SHALL have at most 1,200 characters; a longer paragraph SHALL be cut at a sentence end, else a space, never inside a character
3. No text of the document SHALL be left out
4. WHEN a document was split by older rules THEN it SHALL be split again in the background, its text, date and author unchanged
5. The word search SHALL return up to 10 passages, within 6,000 characters

### S2: embeddings

6. WHEN an admin picks a connection of the workspace, or one shared with it, and a model THEN one vector SHALL be asked, and the choice stored only if it comes; another workspace's connection SHALL be 404; an agent 403
7. WHEN no connection is picked THEN nothing SHALL be sent to a provider
8. WHEN a choice is stored or a document saved THEN the passages without a vector SHALL get theirs in the background, and only those; a passage changed meanwhile SHALL not get the old one
9. WHEN the connection, its address or the model changes THEN old vectors SHALL not be used and new ones SHALL be made
10. Tokens of embeddings SHALL be recorded and SHALL not count in the limit of the bot; past the connection's monthly limit no more SHALL be asked
11. The list of who receives data SHALL name the connection; one in use SHALL not be deleted or taken from the workspace, and the refusal SHALL say where it is used
12. WHEN the provider fails THEN the work SHALL stop for that workspace alone until its time to try again and go on from where it was; a passage refused by itself SHALL not hold the others; logs SHALL have only ids, codes and counts

### S3: search

13. WHEN a question has none of the words of its answer THEN the passage SHALL be found by meaning; WHEN it has a code or a name THEN the passage with it SHALL be found
14. WHEN the provider fails, is slow, or its quota ended THEN the answer SHALL be the word search's, in at most 4 s more
15. WHEN it failed THEN the next questions SHALL not wait for it until its time to try again
16. While part of the passages has no vector, those SHALL still be found by words
17. Another workspace's passages SHALL never be found

### S4: screen

18. An admin SHALL pick connection and model in the tab, see how many documents are ready, a refused passage counting as done, and why it stopped, in words that say what to do
19. For Cloudflare the model SHALL come filled with `@cf/baai/bge-m3`; providers with no embeddings SHALL be marked

## Slices

S1 (1 to 5), S2 (6 to 12), S3 (13 to 17), S4 (18, 19), which waits for 131's screen. One pull request.

## Decisions to approve

1. Off until an admin picks a connection: documents and questions go to a third party, as audio does (AD-046).
2. The new split is for everybody, also without a connection, although the word search alone loses 1 or 2 of 56 questions in the measurement: one split for both, and up to 10 passages instead of 5.
3. No switch: "Off (search by words)" is the first connection.
4. Indexing and the bot have separate counts against the same monthly limit.
5. No cut by an AI, no `pgvector`, no reranker: later, if measuring asks for them.

## Side effects

| Item             | Applies? | Where                                                                                                                                                     |
| ---------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Audit sentence   | yes      | the setting's changes                                                                                                                                     |
| Tenant isolation | yes      | 6, 17; `findRlsGaps`                                                                                                                                      |
| Migration        | yes      | additive; `pnpm compat:check`; the version before keeps writing passages, which are then split again                                                      |
| Update test      | yes      | `update-fill.mjs` invents passages that are not of their document: the old version saves a real document of one passage instead, which must stay as it is |
| Queue            | yes      | `kb-index`, in `docs/architecture.md`                                                                                                                     |
| Contact data     | yes      | 11: the question the agent asks may have what the customer wrote                                                                                          |
| Logs             | yes      | 12                                                                                                                                                        |
| Paid service     | no       | Cloudflare's free daily quota, shared with the transcription; the workspace's own connection                                                              |
| Docs, decisions  | yes      | user guide, architecture, privacy, `AGENTS.md` files; the release note goes in the pull request; a new AD that amends AD-053                              |

## Measured while building

- Words are weighted by rarity, so a code or a rare name found by words is not lost among passages near in meaning. Same corpus, 56 questions, right passage among the first 5 / 8: words alone 31 / 32, joined 54 / 55.
- Speed with 13,000 passages in one workspace: words 128 ms, both 240 ms (median), 272 ms at most; the event loop waits 12 ms at most. Read a page at a time after the review, the vectors alone take 93 ms (1,024 numbers) or 235 ms (3,072).
- `bge-m3`, measured on 2026-12-26 with the vectors that Cloudflare made in dev for the same corpus and 56 questions. Right passage among the first 1 / 5 / 8 / 10: words alone 20 / 32 / 32 / 32, meaning alone 43 / 54 / 55 / 56, joined 43 / 54 / 55 / 56. The bar was 50 in the first 8.

## After delivery

2026-12-25, Renato in dev: with a LiteLLM connection that only has conversation models, the field listed them under "Other models" and the provider refused each. Amends criterion 5 of 133 ("a guess never hides one") for this field alone:

- The list SHALL have only models that make embeddings: the ones Cloudflare (`task`), LiteLLM (`model_info.mode`) and OpenRouter (`/embeddings/models`) say, and by the name elsewhere. Any name can still be typed.
- WHEN a connection has none THEN the field SHALL say so before saving, and ask for another connection or for the name of the model.
- WHEN the provider does not answer which models make embeddings THEN the field SHALL say that the list did not come, not that there is none.

**Review of it:** see [review.md](review.md#after-delivery).

## Out of scope

Cuts chosen by an AI; embeddings run on our server; searching conversations by meaning.

## Sources

Cloudflare Workers AI: pricing (10,000 neurons a day, bge-m3 1,075 neurons per million tokens), limits (3,000 embedding requests a minute), OpenAI compatibility (`/v1/embeddings`), read on 2026-12-25.

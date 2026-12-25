# AI agents send the store's product photo

**Review:** sent at 66e76a4
**Approved**: 2026-12-25 - Approved by proxy under Renato's standing authorization of 2026-12-20: "APPROVED WITH CHANGES" (the changes are in 1, 4, 7 and the user guide)
**Fix pass:** done - all four findings of `review.md`: a refused photo never goes, also when the text is kept, and frees its place; a photo shared by different products names none; the notice for a photo not sent reads negations and more ways to say it
**Break the plan:** round 1 - critical: 1, high: 4 - three places built a send from a row, and the paths of a planned or retried message would have sent the caption as text: one builder (5); deleting the files at the end of the turn could delete one already sent: a record that the transaction takes back (6); rows of the same instant had no order: 1 ms apart (4); a photo that failed to send was read by the agent as sent, and an install without storage would promise photos: both are told (3, 7);
an answer with photos and no text failed the turn: it gets a short text (4); medium: a group's count per photo (4), a photo promised and not sent (7), one time limit for all the photos (3), the correction could not take a photo back (7)

## Problem

An AI agent that knows the store's products (119-store-product-search) can only write the address of a photo. A customer who asks to see a product gets a link, has to open it, and often doesn't.
When this ships, the agent sends the photo itself as a WhatsApp image, with the product's name as caption, before its answer.

Source: Renato, 2026-12-25 (translated): "I liked both ideas", of "the AI sends the image in the conversation, instead of only its address".

## Must never

| Must never                                                                   | Mechanism                                                                                                                     | Criterion |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------- |
| The agent sends a picture that is not a product of the workspace's store     | the tool takes only an address that is the `imageUrl` of a product for sale in this turn's reading of the store               | 2         |
| The download reaches a private address or carries the store's key            | the guard of `packages/ai` (no private hosts, no redirects, size and time limits), and no credential in the request           | 3         |
| The agent says it sent a photo that did not go                               | the file is downloaded, converted and stored while the tool runs, so a failure is the tool's answer; the check reads the call | 3, 7      |
| A photo leaves with an answer that was discarded or after a person took over | photos are rows of the same turn: same transaction, same plan, same guards as its texts                                       | 4, 5      |
| The same photo leaves twice when a job is retried                            | each photo has a `clientMessageId`, the id of its send job; a retried turn finds the run's turn changed                       | 5         |
| Files nobody points to pile up in the storage                                | a row in `file_deletions` before the file, due in an hour, taken back by the transaction that stores the message              | 6         |
| A group gets more messages than its limit an hour                            | photos count in the limit; texts have the first places                                                                        | 4         |

## External behavior

| Behavior relied on                                      | Verified by              | Evidence                                                                                                      |
| ------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------- |
| The photos open without a login, and are JPG and WebP   | vendor support, observed | the store's answer of 2026-12-24, and the real photos opened in the panel that day (120-product-photos)       |
| WhatsApp shows JPEG as a photo; WebP is not safe as one | vendor support           | the store's note of 2026-12-24: convert WebP. Everything is converted, so the source's format does not matter |
| The gateway sends `media.kind = 'image'` with a caption | code                     | in production since 04-inbox-media; nothing changes in the gateway                                            |
| ffmpeg reads JPEG, PNG and WebP, not animated WebP      | code                     | `apps/worker/src/images.ts` (AD-096)                                                                          |

## Shape

1. `packages/bot-engine/src/tools.ts`, `products.ts` (exist): tool `send_product_photo` (door 1), offered with `search_products`; its rules, pure, with the IO as a function
2. `packages/ai/src/http.ts` (exists): `getFile`, the guarded request of `sendHttp` returning bytes; `packages/store/src/photo.ts` (new): one photo of a store
3. `apps/worker/src/product-photo.ts` (new): download, JPEG on white, at most 1600 px, stored at `sentMediaKey`
4. `packages/db/src/bot.ts`, `bot-say.ts`, `bot-ai.ts` (exist): a turn carries photos before its texts; `BotSend.media`
5. `apps/worker/src/bot-ai.ts` (exists): wires 1 to 4
6. `apps/api/src/ai-tools-exec.ts`, the two testers of `apps/web` (exist): simulated, with the photo shown

```mermaid
sequenceDiagram
    participant M as Model
    participant W as bot-ai.ts (worker)
    participant P as product-photo.ts
    participant S as S3
    participant D as applyTurn (bot.ts)
    participant G as wa-gateway
    M->>W: send_product_photo(photo address)
    W->>P: address found in this turn's products
    P->>S: JPEG at sentMediaKey
    W-->>M: "the photo goes before your answer"
    M-->>W: answer
    W->>D: answer and photos, one transaction
    D->>G: photo with caption, then the text
```

Data: rows of `messages` with `kind = 'image'` and `payload.media`, as an attendant's photo. No migration. States: none new.

## Landing

| One-way door | Literal shape                                                                                                  | Alternative rejected                                                                                                                            |
| ------------ | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Tool      | `send_product_photo` with `photo` (the address as the search gave it); no switch of its own, like `load_skill` | a switch in three settings screens for something that only makes sense with the search; an id of the product: the model never gets one (AD-140) |
| 2. AD-150    | a photo a bot sends is a message of its turn, before the texts; only photos of the workspace's store           | the answer as caption: it is limited, split by the typing simulation and checked as text                                                        |

## Criteria

### S1: the tool (P1)

1. `send_product_photo` SHALL be in a turn exactly WHEN `search_products` is. Its description SHALL tell the agent to use it when the customer wants to see a product or asks for a photo, with the address the search gave; the description of `search_products` SHALL no longer tell it to write the photo's address, except when sending failed, and SHALL say that a photo was sent only WHEN the tool succeeded. A photo already in the conversation is not sent again unless the customer asks.
2. The tool SHALL accept only the `imageUrl` of a product for sale in this turn's reading of the store. Another address → an error that says to search first; the store not answering → the search's error. At most 3 photos an answer; the 4th → an error. The same photo twice in an answer → "already going", and it goes once.
   - two variants with the same photo: the caption is the first one's name without the variant
   - different products with the same photo: a neutral caption that names none
3. The tool SHALL download the photo (at most 10 MB, no redirect, no private address, no credential), make it a JPEG of at most 1600 px on a side, with white where it was transparent, and store it, all the photos of an answer in at most 10 s together. IF any of it fails THEN it SHALL answer an error that says the photo did not go and that its address may be written, and the turn goes on. An install without object storage fails the same way. The log gets the workspace's id and a code, never the address.
4. The photos SHALL go before the answer's texts, each with the product's name and variant as caption, in the order they were asked. They do not count toward the flow's "Maximum messages"; WHEN that limit cut the answer whole, or the correction gave up and a person was called (`handed_off`), they do not go. In a group each counts in the messages an hour, and with no place left beside the answer's the tool answers an error. An answer with photos and no text gets a short fixed text.
5. WITH "Simulate an attendant" or the opening wait, photos SHALL be planned as the texts are: the first one waits the reply's time, and cancelling, expiring or re-evaluating the turn takes them along. A retried job SHALL send each photo once.
6. A photo stored for a turn that ended without a message pointing to it SHALL be deleted from the storage, by the `privacy` sweep, about an hour later.

### S2: what the agent and the team see (P1)

7. The check of the answer (AD-137) SHALL see the call and its result; the correction may still send a photo, and WHEN the reader says that a photo is of another product, those chosen before do not go and free their places; IF the text still shows a photo and none goes THEN a person is called (`handed_off`). A later turn SHALL read the photo as an image marker with its caption, or as one that did not reach the customer WHEN its send failed. An answer that speaks of a photo it did not send gets the notice of AD-071.
8. The conversation SHALL show the photo as any sent photo, from the bot; the history names the tool, in both languages.
9. Both "Test" chats SHALL say that the photo would be sent and show it, without downloading or storing it.

## Out of scope

| Excluded                                           | Why                                                                             |
| -------------------------------------------------- | ------------------------------------------------------------------------------- |
| Photos from the knowledge base or of a flow's step | not asked; the message side of this feature serves them later                   |
| A switch to turn only the photos off               | the instructions of the agent can say so; turning the search off turns both off |
| Several photos of one product                      | the store's contract has one                                                    |

## Side effects

| Item              | Applies? | Where                                                                                     |
| ----------------- | -------- | ----------------------------------------------------------------------------------------- |
| Copy              | yes      | 8, 9: both catalogs; the tool's row says it sends photos; model text in Portuguese        |
| Screen or control | yes      | 9: a picture in the two testers; visual review                                            |
| WhatsApp behavior | yes      | 4: bots send images for the first time; told to Renato, a line in the real-phone check    |
| Contact data      | no       | the store's public photo; the row has the same `payload.media` that erasure already reads |
| Logs              | yes      | 3: workspace id and code                                                                  |
| Queue or job      | no       | `wa.message.send` with `media` exists                                                     |
| Migration         | no       |                                                                                           |
| Docs, decisions   | yes      | user guide, architecture, store contract, AGENTS.md files, AD-150                         |

**Visual review:** changes needed, one: the flow's "Test" showed the photo faded, so its tool lines now look as the agent's do. Checked again in new screenshots, with the list of tools, the dark theme and a photo that does not open, at 1280x800 and 390x844
**Side effects check:** copy, screen, WhatsApp behavior, logs, docs, decisions - none missing.
**Docs check:** `docs/user-guide.md`, `docs/architecture.md`, `docs/store-contract.md`, `docs/self-hosting.md`, `docs/decisions.md`, the `AGENTS.md` of `packages/bot-engine`, `packages/ai`, `packages/store` and `apps/worker` - all changed; README still true.

## Assumptions

| Assumption                   | Chosen default                                                                  | Rationale                                                 | Confirmed? |
| ---------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------- | ---------- |
| No switch of its own         | comes with the product search                                                   | fewer controls; the photo is public                       | y - proxy  |
| When the agent sends a photo | when the customer asks for it or wants to see a product, not with every mention | a photo in every answer would be noise and data           | y - proxy  |
| Photos first, then the text  | yes                                                                             | the question that closes an answer stays the last message | y - proxy  |

**Open questions:** none

# Forwarded messages: the inbox shows "Encaminhada" and "Encaminhada com frequência" on messages the customer forwarded

**Approved**: 2026-12-20 - product-owner proxy: "APROVO, com 2 condições." (1) no label on deleted messages, as WhatsApp shows only "Mensagem apagada"; (2) the browser check covers both labels on incoming and outgoing bubbles and their absence on internal notes - Approved by proxy under Renato's standing authorization of 2026-12-20
**Review:** 0 findings (fresh reviewer at 0440e53); fix pass: spec wording aligned to the positive-integer score
**Gates:** lint, typecheck, tests (658 passed) and build green; visual check of both labels on incoming and outgoing bubbles, hidden on deleted messages and notes
**Break the plan:** round 1 - critical: 0 - high: 2 - H1 `InboundMessage` is hand-written, so it gains `forwardingScore` explicitly (criterion 4); H2 a schema failure drops the whole message, so the gateway sends only a positive integer and the schema field uses `.catch(undefined)` (criterion 3). Medium: deleted bubbles hide the label (criterion 6), contact messages read `contextInfo` (criterion 2), both `TimelineItem` types gain the field (criterion 5). Low: an ephemeral-wrapped forwarded image is tested; polls and video notes (kind `other`) are out of scope; gateway and worker deploy together

## Problem

Renato (2026-12-20): "quando o cliente envia mensagens encaminhadas, nao aparece um ícone na UI".
WhatsApp marks a forwarded message in its `contextInfo` (`isForwarded`, `forwardingScore` = how many
times it was forwarded along the chain). The gateway reads `contextInfo` only for `stanzaId` (quotes),
so the flag is lost before the worker stores the message and the bubble looks like the customer typed it.

WhatsApp's own app shows a small forward arrow with "Encaminhada" and, from a score of 5 up (the
threshold WhatsApp uses for "Forwarded many times"), a double arrow with "Encaminhada com frequência".
The inbox should do the same, in the Glass bubble style.

## Must never

| Must never                                      | Mechanism                                                                                                                                    | Criteria |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| A message the customer typed shows as forwarded | the label is shown only when the stored `payload.forwarded` is present, set only from WhatsApp's `isForwarded` true or `forwardingScore > 0` | 1, 2, 5  |
| A malformed score breaks the inbound pipeline   | `forwardingScore` is optional in `waInboundSchema`, a positive integer; the gateway clamps anything else away                                | 1, 3     |
| A deleted message still shows it was forwarded  | the bubble hides the label when `deletedAt` is set, as WhatsApp shows only "Mensagem apagada"                                                | 6        |

## External behavior

WhatsApp (Baileys `proto.IContextInfo`): `isForwarded?: boolean`, `forwardingScore?: number`. No call
is made; we only read what already arrives.

## Acceptance criteria

1. The gateway's `toInbound` sets `forwardingScore` on the event when the message's `contextInfo` has `isForwarded` true or a `forwardingScore` above 0: the score, or 1 when only `isForwarded` is set. Otherwise the field is absent.
2. This works for every kind that carries `contextInfo`: text (extended), image, video, audio, document, sticker, location, and also contact / contacts-array messages (their `contextInfo` is read now too).
3. `waInboundSchema` accepts an optional positive integer `forwardingScore`; the gateway sends only a positive integer, and a bad value reaching the worker parses as absent (`.catch(undefined)`) so the message is still stored.
4. `ingestInbound` stores it as `payload.forwarded = { score }` for incoming and phone-sent (`fromMe`) messages alike. A repeat of the same message stores nothing twice (unchanged rule).
5. `GET /conversations/:id/messages` timeline items gain `forwarded: { many: boolean } | null`; `many` is true when the score is 5 or more. Messages stored before this feature have `null`.
6. The bubble shows, above the quote and content, a small muted line with a forward arrow icon and "Encaminhada", or a double arrow and "Encaminhada com frequência" when `many`. It is shown for incoming and outgoing bubbles, never for deleted messages, internal notes or events.
7. The line has an accessible name (the text itself is visible; the icon is `aria-hidden`).
8. The chat list preview is unchanged (WhatsApp does not mark forwarded in the list).

## Shape

1. WhatsApp -> `toInbound` (exists, `apps/wa-gateway/src/normalize.ts`) reads `contextInfo.isForwarded` / `forwardingScore`
2. -> `wa.message.inbound` event (`packages/shared/src/wa.ts`, gains optional `forwardingScore`)
3. -> worker `processWaInbound` -> `ingestInbound` (exists, `packages/db/src/inbox.ts`) writes `payload.forwarded`
4. -> `listTimeline` (exists) maps it to `forwarded: {many}` -> web `TimelineItem` -> `Bubble` (exists) renders the label with new `forward` / `forwardMany` icons in `visual.tsx`

**Changes underneath**

| Front       | What changes                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------- |
| domain      | none                                                                                            |
| stored data | `messages.payload.forwarded` jsonb key (no migration)                                           |
| readers     | timeline item gains `forwarded`                                                                 |
| shared code | `waInboundSchema` gains an optional field; all consumers parse with zod and ignore unknown keys |

New: nothing - one optional jsonb key, no new entity or relation.

## Tests

- gateway `normalize.test.ts`: forwarded text (score 1 via `isForwarded`), image with score 7, plain text without the field, contact message with `contextInfo`, negative/fractional score dropped.
- db `inbox.test.ts`: ingest with `forwardingScore` stores `payload.forwarded`; timeline returns `{many:false}` for 1 and 4, `{many:true}` for 5, `null` without.
- web: typecheck; a quick visual check of both labels in a browser.

## Out of scope

- Forwarding messages from the inbox to another chat (a send feature, backlog).
- Showing forwarded on messages stored before this feature (old rows have no flag).
- Kinds stored as `other` (polls, video notes) never show the label.

# Webhook address: copy it at any time, instructions, and English fields

**Status:** Approved by proxy under Renato's standing authorization of 2026-12-20, with conditions (all taken in below); it is Renato's own request.
**Side effects check:** done, see "Side effects".
**Docs check:** user guide, self-hosting step 12, architecture, AD-123.

## Goal

Two requests of Renato of 2026-12-23, on the webhooks of a flow (51-http-integrations S3):

- 16:11 UTC: "Did you already translate everything to English in the code? because the webhook's fields are in Portuguese, in the post" (translated).
- 16:12 UTC: "in the webhook you can't copy the address link again nor see instructions to add it" (translated).

Today only a SHA-256 of the address's secret is stored, so the address is lost after its first dialog, and the example of what to send starts from the field `telefone`.

## Shape

1. Column `bot_webhooks.secret` (nullable): the secret sealed with the webhook cipher (AES-256-GCM, HKDF info `bot_webhooks/v1`), bound to the row. `secret_hash` stays the only thing a call is checked against.
2. `GET /bot-webhooks/:id/address` answers `{ secret }`, null when it is not kept. The list never carries it.
3. A call with the right address of a webhook without a kept secret keeps it: old webhooks in use heal by themselves.
4. The row of a webhook gets "Address and instructions", which opens the dialog that a new webhook opens: address with "Copy", steps, JSON example with "Copy".
5. New webhooks start with the fields `phone` and `name`; the examples in the form are English.

## Criteria

1. WHEN a webhook is created or its address is generated again THEN the secret SHALL be stored sealed beside its hash; no column, log, list or audit row SHALL hold it readable.
2. WHEN a company admin or a master asks for the address of a webhook they manage THEN the api SHALL answer the same secret, with `cache-control: no-store`; an attendant gets 403, another company or agency 404.
3. IF the webhook was made before this version THEN the answer SHALL be null, the dialog SHALL say that the address can't be shown yet and comes with the next call, and then offer "Generate new address", which asks first and says that the current one stops; the example and the steps still show.
4. WHEN a call passes the size and rate limits and arrives with the right address and no secret can be read for the row (never kept, sealed under another `APP_SECRET`, or not the one of `secret_hash`) THEN it SHALL be kept, also when the call is then refused, and only if the address was not changed meanwhile. A failure to keep it SHALL NOT lose the call.
5. IF the stored secret does not match `secret_hash` (a version back generated a new address) THEN the api SHALL answer null, never an address that does not work.
6. WHEN the dialog opens from the list or right after a save THEN it SHALL show: the address with "Copy"; the steps (paste it as a webhook or notification of the type POST; send JSON in the format; see the result in "Latest calls"); the example with its own "Copy"; the header of the signature when there is one. The text "It won't be shown again" goes away.
7. A new webhook SHALL start with the phone field `phone` and the name field `name`. A webhook that exists SHALL keep reading the fields it has, and the screen SHALL show those, because they are what its sender sends.

8. The address is read by people who can already change it, so reading it writes no audit row (creating and rotating do).

## Out of scope

- Renaming the stored fields of a webhook: its sender would stop working. The admin changes them in "Edit" together with the sender.
- `{{nome}}` and other names of flow variables: they are the bot author's words, not part of what another system sends.
- The CSV of contacts: its import already reads English and Portuguese headers; its export is a spreadsheet for a person.

## What other systems exchange with us (checked)

| Contract                                     | Fields                                                                                                          |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Webhook of a flow                            | chosen by the admin; the default was Portuguese, English from now on                                            |
| HTTP step                                    | the address, body and paths are written by the admin; the example of a body was Portuguese, English from now on |
| Store contract, MCP, copy of a person's data | English already                                                                                                 |

## Must never

| Never                                                    | Mechanism                                           | Criterion |
| -------------------------------------------------------- | --------------------------------------------------- | --------- |
| The address reaches a log, the list or the audit         | own route, `no-store`; no log of the answer         | 1, 2      |
| A member without the right, or another company, reads it | the same check as editing (company admin or master) | 2         |
| A webhook in production stops working                    | the hash and the stored fields do not change        | 4, 7      |

## Side effects

| Item            | Applies? | Where                                                            |
| --------------- | -------- | ---------------------------------------------------------------- |
| Migration       | yes      | one nullable column, the version before ignores it (criterion 5) |
| Access          | yes      | criterion 2                                                      |
| Screen, copy    | yes      | criteria 3, 6; both sizes                                        |
| Logs            | yes      | criterion 1                                                      |
| Docs, decisions | yes      | user guide, self-hosting step 12, AD-070 amended by AD-123       |

## Tests

db: sealed, read back, null, healed, stale; api: access, `no-store`, not in the list; web: new defaults, example; e2e: the dialog again from the list at both sizes.

verified_sha: 9d2c7b388a5d0972a9c0e8a9bcd0425df262b565

# Review: panel in English and Portuguese

**Verdict: changes needed.** The choice of language, the catalogs, deal amounts and the label work follow the
request. The company's own number and amount fields do not: in English a typed `1,234` is saved as
1.234, which the plan's second `## Must never` row forbids.

## Findings

### 1. High - in English, a custom number field saves `1,234` as 1.234, and an amount field saves `1.234` as 1,234.00

Criterion 13, `## Must never` row 2. `FieldsEditor.save` in `apps/web/app/contacts/fields.tsx` sends
the typed text as it is; the api (`parseFieldValue`, `packages/db/src/field-values.ts`) reads it the
Portuguese way. The plan's "Shape" says this file sends numbers through the reader of criterion 13,
but `numberToSend` is only called by `apps/web/lib/ai.ts`. The deal's own fields use the same
component, so the same path (read, not probed there).

Probe: real stack, browser in `en-US`, `<html lang="en">`, a contact with one number field and one
amount field; each value typed in "Edit fields", saved, and read back with `GET /contacts/:id`.

| Field  | Typed      | Answer | Stored  | Criterion 13 asks |
| ------ | ---------- | ------ | ------- | ----------------- |
| number | `1,234`    | 200    | 1.234   | 1234              |
| number | `1,234.56` | 422    | nothing | 1234.56           |
| number | `1,5`      | 200    | 1.5     | refused           |
| amount | `1.234`    | 200    | 1234    | refused           |
| amount | `1,234`    | 422    | nothing | 1234              |
| amount | `1,5`      | 200    | 1.5     | refused           |
| amount | `1.234,56` | 200    | 1234.56 | refused           |
| amount | `1,234.56` | 200    | 1234.56 | 1234.56 (right)   |

No warning shows when the wrong value is saved. The refusals say only "Invalid value in Field ...",
without the valid example the criterion asks for.

### 2. Medium - the conversation history names the tools a bot used in Portuguese in the English panel

Criteria 8 and 10 (history lines; tool names are in Shape 7). The `bot_tools` event stores the
Portuguese labels (`toolsEvent`, `packages/db/src/bot-ai.ts`) and `eventText` in
`apps/web/lib/format.ts` joins them as stored, without a code or a translation.

Probe: `eventText` with the English translator and the event the worker stores for the calculator and
add-tag tools returned "Bot · Lia used: " followed by both names in Portuguese.

### 3. Low - deleting an AI connection in use shows a Portuguese word in the English error

Criterion 8. `inUseText` in `apps/web/lib/ai.ts` (`const sep`) joins the two holders with the
Portuguese word for "and" written in the code. The source test misses it.

Probe: `inUseText` in English with one agent and one company's transcription returned "In use by the
agent Lia (Acme) [Portuguese 'and'] by the audio transcription of Acme. Change the connection before
deleting it."

`differs` rows: none, there are no design captures.

## Notes

- The history line of a failed HTTP request (`bot_http`, `callEvent` in `packages/db/src/bot-http.ts`) stores a ready Portuguese failure text with no code, and `eventText` shows it as stored: same kind as finding 2, read and not probed.
- `withUndone` in `apps/web/lib/builder.ts` finds the "changes applied" lines by their text in the current language: after a language change in the same builder session, an undo keeps links to what it deleted (not probed).
- English texts still use "flow(s)", "agent(s)" and "tool(s)" although the catalogs have a plural form.
- The option label for the end of a flow still has a detail in brackets (an attendant takes over); it is a choice in a list, not a field label.
- Checked by reading, nothing wrong found: order of saved choice, cookie and browser; the 2 s limit; `PATCH /me/preferences` on the caller's row; the migration; deal amounts (`parseMoney` of the web); yes/no values sent as stored; provider label and hint in AI connections; guidelines and patterns text.
- Not checked: screens at 390x844 by eye, Portuguese texts against the earlier wording one by one, and the full browser suite. Web unit tests: 340 of 340 pass.

## Fix pass

- Finding 1: `fieldsToSend` (`apps/web/lib/field-input.ts`) reads the changed number and amount
  fields in the language shown, for contacts and deals, and refuses with the field's name and a valid
  example; a refusal by the api shows the example too. Tests: every row of the table in
  `field-input.test.ts`, and the browser in `english.spec.ts`. Portuguese is sent as before.
- Finding 2 and the first note: `storedToolName` and `storedHttpFailure`; `stored-text.test.ts` reads
  the names and failures from the code that stores them, so a new one without a translation fails.
- Finding 3: two catalog keys; the source test now also catches that word.
- Notes on the undo and on "(s)": fixed. The end-of-flow option stays as it is.

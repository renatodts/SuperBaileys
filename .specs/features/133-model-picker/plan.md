# Model picker

**Approved:** 2026-12-25 - Approved by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with changes, all
taken but one: Esc gives back the model from before, the transcription changes model with the connection, a failed list is asked again, skeleton
rows, one line of help, the wording. Left out: a new help under "Models that accept images", whose own still holds.
**Break the plan:** round 1 - critical: 0, high: 3, all taken - Gemini's `models/` prefix is taken off in one place, and compared without it for
photos (5, 12); a pick in the connection's form counts as a change (11); no list while its address or key is edited (11). Its note on more
than 500 models: the cut goes to 2000.

**Review:** a fresh code reviewer (2 findings) and a fresh visual reviewer (3).
**Fix pass:** done - Tab leaves the open list for the next field; a saved `models/x` is marked in the list; over the box the list leaves the field's
name in sight; only conversation models are suggested as the ones that accept images; the failed list says to type the name. The empty box while
loading, on the phone, was a picture taken before the skeleton shows.
**Side effects check:** access, error texts, screen, copy, docs - none missing.
**Docs check:** `docs/user-guide.md`, `docs/patterns/web.md`, `.specs/ui-guidelines.md`, the `AGENTS.md` of `packages/ui`, `packages/ai`, `apps/web` and
`apps/api` - the field and `ComboBox` added.

## Problem

Renato, 2026-12-25: "In the LLM inputs, can we have a search select with the available models?" Today a model is typed from memory. The AI
agent's page has the browser's own `<datalist>`, which looks different in each browser, says nothing on a phone and, once a model is
filled in, offers only that model. Audio transcription, Knowledge base search, and the connection's "Default model" and "Models that accept
images" are bare boxes. A wrong letter is found only when a customer writes and the agent fails.

When this ships, each of those fields opens the list of the models of its connection, which is searched by typing.

## Must never

| Must never                                                    | Mechanism                                                                                       | Criterion |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------- |
| A model that works cannot be used because the list lacks it   | the box takes any text; the list only helps, and what is not on it gets a note, never a refusal | 4, 5, 6   |
| Opening a screen changes the saved model                      | only a pick or typing calls `onChange`                                                          | 5         |
| The models of one connection are offered for another          | the answer is kept with the connection it was asked about, and dropped when another is chosen   | 7         |
| Someone reads the models of a connection they may not use     | `useConnection` as today; the platform's route is `superAdmin` over `platformConnection`        | 9         |
| An agent stops seeing photos because of how a name is written | one comparison of names for `readsImages` and `seesImages`                                      | 12        |
| Listing models uses up the provider's limits                  | the counts per user and per connection that exist also cover the new route                      | 9         |

## External behavior

| Behavior relied on                                                   | Verified by | Evidence                                                                  |
| -------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------- |
| `GET /models` lists names, with no common field for what each is for | test        | `packages/ai/test/ai.test.ts`; `describeModels` only trims Gemini's names |
| Gemini lists `models/<name>` and takes `<name>` too                  | doc         | ai.google.dev, OpenAI compatibility: its examples send the bare name      |
| OpenRouter does not list embeddings with the others                  | doc         | openrouter.ai: they have a list of their own (`/embeddings/models`)       |

## Shape

Reuses the route `GET /ai-connections/:id/models` and the list rules of `packages/ui`. The rules (search, order, what is for what, when the note
shows) are pure functions with tests in `packages/ui/src/combo.ts` and `apps/web/lib/models.ts`.

1. `packages/ui`: `ComboBox` (new), a text box with a button that opens its list, in a popover (top layer, works in a dialog).
2. `apps/web/app/model-field.tsx` (new): `useModels(connectionId)` reads the list; `ModelField` is label, `ComboBox`, one line of help.
3. Used in the agent's page, the transcription, the knowledge base search and the connection's form, where
   `ChipsInput` gets the same names as suggestions.
4. `GET /admin/ai/connections/:id/models` (new route), for the form of the platform's connections: a super-admin is often in no workspace.

Data: none, nothing stored changes. Landing: none, nothing here is one-way.

## Surface

| Route                                  | In  | Out                                                                                 | Status                  | Who                              |
| -------------------------------------- | --- | ----------------------------------------------------------------------------------- | ----------------------- | -------------------------------- |
| `GET /admin/ai/connections/:id/models` | -   | as `/ai-connections/:id/models`: `{ok, models, images, embeddings}` or `{ok, code}` | 200, 401, 403, 404, 429 | super-admin, platform's own only |

## Criteria

### S1: the field, in the AI agent

1. WHEN a person clicks the box or its arrow, or presses the down arrow in it, THEN the whole list SHALL open, with the current model marked and in view
2. WHEN they type THEN the list SHALL keep the names that contain every word typed, in any order, ignoring case (`mini gpt` finds `gpt-4o-mini`)
3. WHEN they click a name, or press Enter on the marked one, THEN the box SHALL hold it and the list SHALL close. Esc SHALL close only
   the list, never the dialog, and give back the model from before the typing; leaving by Tab or a click elsewhere keeps what was typed
4. IF no name fits what was typed THEN the list SHALL say so and that the typed name can be used, and saving SHALL send it
5. WHILE the saved or typed model is not on the list, the field SHALL say it, without blocking Save; never while the list is open, loading or
   failed, nor when the list is cut (2000) or has no model for that use; `gemini-x` and `models/gemini-x` are the same
6. IF the list cannot be read THEN the field SHALL say why and stay a text box, and opening it again SHALL ask again; WHILE it loads, the open
   list SHALL show skeleton rows
7. WHEN another connection is chosen THEN the list SHALL be the new one's, also if the answer about the first comes later
8. The models of the field's use SHALL come first: conversation for agents, transcription, embeddings for the knowledge base; the others stay under
   "Other models"; with only one group there is no heading. What a model is for is read from its name

### S2: the other fields

9. `GET /admin/ai/connections/:id/models` SHALL answer a super-admin about the platform's connections, 404 for a workspace's, 403 for others, 429
   past the same limits
10. Audio transcription and Knowledge base search SHALL use the field. WHEN their connection changes THEN the model SHALL be the saved one for the
    saved connection, else the suggested one of the new provider
11. The form of a saved connection SHALL offer its models in "Default model" and "Models that accept images", asked for only when "More options" opens.
    A name marked for images that is not on the list SHALL be shown as such. A pick is a change: closing asks before losing it. In a new connection, and WHILE the address or the key is being changed, both are plain
    boxes and say that the models show after saving
12. Gemini's models SHALL be listed by their bare name, the one its presets use, and an agent saved with `models/x` SHALL still see photos when
    `x` is marked, and the reverse

## Out of scope

| Excluded                                 | Why                                                                                          |
| ---------------------------------------- | -------------------------------------------------------------------------------------------- |
| The models of a connection not saved yet | needs a route that calls a provider with a key typed and not stored; the default is optional |
| "Model" in the bot builder               | it is already a select, of the few models the agents use                                     |
| Prices, context size, a favorite         | not asked                                                                                    |

## Decisions, all approved

1. Any text is accepted, with a note when it is not on the list, instead of a closed select.
2. Models of other uses are shown last instead of hidden, because the use is a guess from the name. Amended for the knowledge base search, which lists only its own: [132](../132-knowledge-by-meaning/plan.md#after-delivery).
3. A new connection has no list until it is saved.
4. The builder's select stays as it is.

## Side effects

| Item              | Applies? | Where                                                             |
| ----------------- | -------- | ----------------------------------------------------------------- |
| Access            | yes      | 9                                                                 |
| Error texts       | yes      | no new code; `models_rate_limited` and the provider's have a text |
| Screen or control | yes      | all; both sizes, light and dark                                   |
| Copy              | yes      | both catalogs                                                     |
| Docs              | yes      | user guide, `AGENTS.md` of ui and web, ui-guidelines              |

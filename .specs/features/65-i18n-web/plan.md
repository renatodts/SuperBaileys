# Panel in English and Portuguese

**Approved**: 2026-12-22 - product-owner proxy sub-agent: "APPROVE with conditions" - 1 carried by criterion 4, 2 by 13, 3 by 16, 4 by 15, 5 by 17 and door 2, 6 by 17 and the delivery message, 7 by 7 and 8 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** what the builder proposes goes out as codes with their values in place of ready lines, since a line written in Portuguese can't be told apart from text a person wrote; a proposal kept by an open tab from before the deploy is dropped and has to be asked again
**Review:** changes needed at 9d2c7b3 - 1 high, 1 medium, 1 low and 4 notes, see [review.md](review.md)
**Fix pass:** all three findings and three of the notes fixed: a contact's and a deal's own numbers and amounts are read in the language shown before they are sent (`lib/field-input.ts`); tool names and HTTP failures stored in a conversation's history are translated when shown; the joining words and the plurals of the remaining texts come from the catalogs; an undo in the builder clears the links whatever the language. The option that ends a flow keeps its detail, being a choice in a list
**Break the plan:** round 1 - critical: 0, high: 2, both fixed - H1 many more texts the api writes for the panel (import refusals, conversation previews, proposal lines, history fields, search tests, simulated tools, a deleted flow, provider names, yes and no) were not named: each now has a way to be translated (10, Surface) and stored values are never replaced by their translation (9a); H2 people with an English browser who read Portuguese today would switch mid-shift: the migration saves Portuguese for everyone who already has an account (2a, door 1)

## Problem

The panel only speaks Portuguese: its texts are written inside about 150 screen and rule files, so
an agency whose people do not read Portuguese cannot use the product, and changing a word means
finding it in the code. Labels also carry details between brackets ("optional", "minimum 12
characters", "OpenAI compatible" even when the chosen provider is Cloudflare), which makes forms
hard to scan. Evidence: backlog item `i18n-web`, asked by Renato on 2026-12-21, with his request to
tidy labels and texts with brackets merged into it.

When this ships, a person sees the panel, from the login page to every error, in Portuguese when
their browser is in Portuguese and in English otherwise, or always in the language they picked in
their profile; labels are short, and the details are in a hint under the field.

## Must never

| Must never                                                                                      | Mechanism                                                                                                                                                                | Criterion |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| A text sent to a customer, or a bot's stored content, changes because of who has the panel open | the language lives only in `apps/web` and in `users.locale`; no send, worker, gateway or bot path reads it; texts the panel pre-fills into a bot are not in the catalogs | 9         |
| An amount or number typed in one language is saved as another value ("1,234" as 1.234)          | one reader of typed amounts and numbers per language, in `lib/i18n`, that refuses the other language's grouping                                                          | 12, 13    |
| Two people served at the same time see each other's language                                    | no module-level language: the translator is passed as an argument or read from React context                                                                             | 5         |
| A person who reads Portuguese today finds the panel in English after the deploy                 | the migration saves Portuguese for every existing account; only new accounts start unset and follow the browser                                                          | 2a        |
| A stored value is replaced by its translation (a yes/no field, a field name the web compares)   | only what is shown is translated; the value sent and compared is the stored one                                                                                          | 9a        |
| A key without a text shows on screen                                                            | both catalogs have the same keys and the same placeholders, by type and by test                                                                                          | 7         |
| A language choice changes someone else's panel                                                  | the choice is a column of the caller's own user row, written only by `PATCH /me/preferences`                                                                             | 3         |

## External behavior

| Behavior relied on                                                   | Verified by | Evidence                                                                            |
| -------------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------- |
| Browsers send `Accept-Language` with quality values on page requests | doc         | https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Accept-Language |

## Shape

This reuses the profile's preferences route, the request-scoped `loadBrand` pattern of
`apps/web/lib/server.ts` and the per-area text modules of `apps/web/lib`. The rules (choosing the
language, filling a message, reading a typed number) are pure functions in `apps/web/lib/i18n`,
which vitest reaches.

1. A page request -> `RootLayout` (exists) calls `loadLocale` (new, `lib/server.ts`): the signed-in
   user's saved choice from `GET /me`, else (signed out) the `sb_lang` cookie, else `Accept-Language`, else English
2. `I18nProvider` (new) gives the language to client components; `useT()` returns the translator
   `tr`; server components use `getT()`
3. `translator(locale)` (new) reads the catalogs `lib/i18n/en` and `lib/i18n/pt` (door 2), one file
   per area with the same keys; `{name}` placeholders and a plural form
4. Text functions of `lib/*.ts` take `tr` as their first argument; tests pass the Portuguese one
5. `packages/ui` has no app import: its few texts come from `UiTextProvider` (new), filled by the web
6. Profile -> `PATCH /me/preferences {locale}` (exists) persists `users.locale` (door 1), sets the
   `sb_lang` cookie and reloads
7. Texts the api writes for the panel (tool and provider names, why a tool is unavailable, import
   refusals, search tests, the builder's fixed replies and proposal lines, simulated tool results,
   history field names, a deleted flow) are translated by the web from an id or a code beside the
   text; the few that are stored as text (`[Imagem]` in a conversation's preview, `Sim`) are
   recognised in one file, `lib/server-text.ts` (new), at the moment they are shown

```mermaid
sequenceDiagram
    participant B as Browser
    participant W as RootLayout
    participant A as api
    participant P as I18nProvider
    B->>W: 1. page, cookies, Accept-Language
    W->>A: 1. GET /me
    A-->>W: preferences.locale
    W->>P: 2. language
    P->>P: 3. translator, 4. text functions, 5. UiTextProvider
    P-->>B: page in one language
    B->>A: 6. PATCH /me/preferences
    A-->>B: 7. codes beside texts
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                                                          |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | none                                                                                                                                                                                                                                                                                                                  |
| stored data | `users.locale` added; the migration sets `pt-BR` on the accounts that exist then, new ones stay null                                                                                                                                                                                                                  |
| readers     | `GET /me` and its web type gain `preferences.locale`                                                                                                                                                                                                                                                                  |
| shared code | every text function of `apps/web/lib` gains `tr` as first argument; the compiler names every caller; `toolCatalog`, `getHiddenTools`, `toolView`, `agentMcpView` gain `reasonCode` beside `reason`; the import report's refusals gain `code` (additive); `contacts/fields.tsx` sends numbers through the reader of 13 |

```mermaid
erDiagram
    users {
        text locale
    }
```

New: the column `users.locale`, null or one of two values by CHECK (door 1).

States: none - the choice is a single value.

## Surface

| Route                                                                                          | In                              | Out                                                                                                                                                       | Status              | Who                                  |
| ---------------------------------------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | ------------------------------------ |
| `PATCH /me/preferences`                                                                        | `locale`: `en`, `pt-BR` or null | the `me` body with `preferences.locale`                                                                                                                   | `200`, `400`, `401` | the signed-in person, for themselves |
| `GET /ai-tools`, `GET /agency-ai-hidden/tools`, the MCP tool lists                             | unchanged                       | `reasonCode` beside `reason`                                                                                                                              | unchanged           | unchanged                            |
| `POST /contacts/import`                                                                        | unchanged                       | `code` and what it names beside each refusal's `reason`                                                                                                   | unchanged           | unchanged                            |
| `GET /builder/turns/:id`                                                                       | unchanged                       | `replyCode` beside a fixed reply; the preview's settings, lists, lines and warnings as `{code, values, next}` or a plain text a person or the model wrote | unchanged           | unchanged                            |
| `POST /bot-builder/applies/:id/undo`                                                           | unchanged                       | `dropped`: `{name, kinds}` per agent                                                                                                                      | unchanged           | unchanged                            |
| `POST /admin/ai/search-test`, `POST /bot-agents/simulate-http`, the agent testers, bot reports | unchanged                       | `search_monthly_limit` told apart from the provider's limit; the call's `code`; a simulated tool's `args`; `unnamed` on a deleted flow                    | unchanged           | unchanged                            |

## Landing

| One-way door                                | Literal shape                                                                                                                         | Alternative rejected                                                                                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. The stored choice                        | `users.locale text` null, CHECK `locale in ('en', 'pt-BR')`; null = follow the browser; accounts older than the migration get `pt-BR` | storing the detected language at sign-up: it would freeze a guess the person never made                                                                              |
| 2. How every panel text is written (AD-084) | `tr('inbox.send')`, `tr('contacts.count', { n })`; keys `<area>.<camelCase>` in English, `en` is the source of the key type           | an i18n library: routing, ICU and loaders we do not need, one more dependency to follow Next.js majors; Portuguese text as the key: a word change breaks the English |

- Nothing else in this change is hard to reverse

## Criteria

### S1: the panel picks and keeps a language (P1)

The login page and the profile work in both languages and the choice sticks.

**Acceptance Criteria**

1. WHEN a signed-in person with a saved language opens any page THEN the system SHALL show it in that language, whatever the browser or cookie says
2. IF no language is saved THEN the system SHALL use Portuguese when the most preferred language of `Accept-Language` that the panel has is Portuguese, and English otherwise
   - `pt-PT,pt;q=0.9,en;q=0.8` → Portuguese; `en-US,en;q=0.9,pt;q=0.8` → English; `fr,pt;q=0.5` → Portuguese; `pt;q=0,en` → English; `es`, `*`, empty or malformed → English
   - 2a: an account that existed before this feature keeps Portuguese until the person picks something else; one created later starts with none saved
3. WHEN a person picks Automatic, English or Portuguese in "My profile" THEN the system SHALL save it on their own account only, and show the page again in that language; `locale: 'fr'` → 400 and nothing saved
4. WHEN a signed-out page (login, invite, reset, first installation) opens in a browser where a language was picked THEN the system SHALL use that language; Automatic removes it
   - after a sign-in, and on any page of a signed-in person, the browser's remembered language becomes the saved one (or none), so the login page after signing out is in the language they had
5. The system SHALL set `<html lang>` to the language shown, and two requests in different languages served at once SHALL each get their own
6. IF the api does not answer within 2 s THEN the language SHALL fall back to the cookie, then the browser's

### S2: every panel text in both languages (P1)

No screen, tooltip, spoken label, error, history line or audit sentence is left in one language.

**Acceptance Criteria**

7. The two catalogs SHALL have the same keys, and each pair of texts the same placeholders; a missing key fails the type check and the test
8. The system SHALL have no user-facing text outside the catalogs in `apps/web` and `packages/ui`: a test walks the source and fails on a Portuguese literal or on text written straight into JSX, except the listed bot content of 9
9. Messages sent to customers, texts the panel pre-fills into a bot, notes and summaries stored in conversations, what the AI model reads, and names stored in the account SHALL stay as they are in both languages
   - 9a: a yes/no field shows `Yes` and still sends and compares the stored value; a phone in a contact's history is still recognised and formatted
10. WHEN the api sends a code (an error, an unavailable tool, a builder reply) or one of the panel texts of Shape 7 THEN the panel SHALL show its own text for it in the person's language; an unknown code shows the general error
11. Dates and times SHALL follow the language: `28/02/2027` and `14:30` in Portuguese; `Feb 28, 2027` and `2:30 PM` in English, so day and month cannot be swapped; time zones stay as today
12. Amounts SHALL stay in reais and be written the language's way: `R$ 1.234,56`, `R$1,234.56`
13. WHEN a person types an amount or number THEN the system SHALL read it in the language shown, and refuse what is only valid in the other
    - English: `1,234.56` → 1234.56; `1,234` → 1234; `1.5` → 1.5; `1.234,56` and `1,5` → refused; an amount `1.234` → refused, never 1.23; Portuguese: `1.234,56` → 1234.56; `1,5` → 1.5; `1,234.56` → refused
    - Portuguese accepts exactly what each field accepts today (an amount `1.234` stays 1234); a refusal shows a valid example in the language shown
    - a field opened and saved without a change keeps its exact value in both languages
14. The conversation screen, Contacts, Sales, Numbers, Bots, Team and Admin SHALL work in English at 1280x800 and 390x844 with nothing cut off, and a browser test in English SHALL open each

### S3: short labels, details in hints (P1)

**Acceptance Criteria**

15. No field label SHALL carry a detail between brackets: "optional", limits, units and examples move to a hint under the field, tied to it with `aria-describedby`; a detail that does not help the person fill the field is dropped, and a hint never explains an internal rule; Portuguese texts that no criterion names stay as they are
16. WHEN a provider is picked in AI connections THEN the label and hint of the address SHALL follow it: "Base URL" with a hint that says it must be OpenAI compatible for a custom one, where to find the account id and that it goes inside the address for Cloudflare, whose placeholder is in the person's language; "OpenAI compatible" never shows with Cloudflare picked
17. `.specs/ui-guidelines.md`, `docs/patterns/web.md` and `docs/patterns/backend.md` SHALL say that every new text is a key in both catalogs, and that a label is short with its detail in a hint; AD-084 amends AD-041 (panel text in both languages, bot defaults and what the model reads in Portuguese); `.specs/STATE.md` records the gaps left for English-speaking agencies as ideas

## Side effects

| Item                                                                                 | Applies?                                                 | Where                                               |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------- | --------------------------------------------------- |
| Audit sentence                                                                       | every sentence moves to the catalogs                     | 8; `audit-sentences.test.ts` runs in both languages |
| Access                                                                               | `locale` only on the caller's row                        | 3                                                   |
| Error texts                                                                          | every error map moves                                    | 8, 10                                               |
| Migration                                                                            | one nullable column, compatible with the running release | door 1                                              |
| Screen or control                                                                    | language picker, hints                                   | 3, 14, 15                                           |
| Copy                                                                                 | all                                                      | 7, 8, 15                                            |
| Contact data, queue, realtime, env var, dependency, paid service, WhatsApp behaviour | none                                                     | -                                                   |
| Decisions, docs                                                                      | AD-084, guidelines, web patterns, user guide             | 17                                                  |

**Side effects check:** all rows of the checklist against the diff: audit sentence (both languages, by test), access (`PATCH /me/preferences` writes the caller's row), error texts, migration (nullable column, compatible with the running release), screen, copy, contact data (none new), logs (none new), decisions applied - gaps found and fixed: an icon and the phone's main action were chosen by comparing a Portuguese label
**Docs check:** AGENTS of the root, web, ui, ai and e2e, ui-guidelines, web and backend patterns, side effects, user guide, decisions, STATE - lines that said the panel is Portuguese; architecture, self-hosting and README: nothing was false

## Out of scope

| Excluded                                                                                                                   | Why                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Guessing the country from the IP address                                                                                   | needs a country database to download and renew; the browser's language already answers it (the backlog asks for it only if free and local) |
| A third language, or an agency-wide default                                                                                | not asked; a new catalog file would add one                                                                                                |
| Translating bot content, the bot builder's conversation and prompts, stored notes, default stage names and the CSV columns | stored data or what the model reads; the request excludes customer messages and bot content                                                |
| Renaming Portuguese identifiers                                                                                            | the next item, `ptterms-refactor`                                                                                                          |
| Redesigning screens                                                                                                        | belongs to the finished screen layout item                                                                                                 |

## Assumptions

| Assumption                                 | Chosen default            | Rationale                                                                      | Confirmed? |
| ------------------------------------------ | ------------------------- | ------------------------------------------------------------------------------ | ---------- |
| Both catalogs ship to the browser          | yes, in the cached bundle | about 40 KB compressed each; loading one on demand would delay the first paint | y          |
| English dates                              | month names, 12 h clock   | `02/03` cannot be misread                                                      | y          |
| The language picker is only in the profile | yes                       | what the backlog asks; the login page follows the cookie or the browser        | y          |

**Open questions:** none - all resolved or logged above.

## Answers

By the product-owner proxy, 2026-12-22:

- Q1 English dates: "Use `Feb 28, 2027` and `2:30 PM`. A month name cannot be misread as day/month. Amounts stay in reais." - 11, 12
- Q2 picker only in the profile: "yes. Signed-out pages follow the cookie, then the browser" - 3, 4
- Q3 texts the panel pre-fills into a bot stay Portuguese: "yes. They become stored bot content sent to customers, which the request excludes" - 9
- Q4 both catalogs in the bundle: "yes. It is the simplest option" - Assumptions
- Q5 no country lookup by IP: "leave it out. `Accept-Language` covers the case without a database to maintain" - Out of scope
- Q6 the builder's chat keeps answering in Portuguese: "yes, for this feature. Its prompt fixes Portuguese, and changing what the model reads needs its own testing" - Out of scope, 17
- Q7 existing accounts are saved as Portuguese: "yes. Nobody should have it switch mid-shift. Existing accounts do not auto-detect until they pick Automatic. Renato must be told this" - 2a, door 1

## Differences from the source

None - no binding source

## Sources

- Dashboard backlog item `i18n-web` (Renato, 2026-12-21) - binding - scope

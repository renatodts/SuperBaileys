# 103-platform-currency

The installation works in one currency, chosen on `/setup` and changed later in Settings, and every field that holds an amount
shows its symbol and formats what is typed.

**Approved**: 2026-12-23 - by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with changes, all
taken: connected means turned on, amounts of the store stay in reais, the reason shows before saving, a bare "$", the words of "Test",
name and symbol in the lists.

**Break the plan:** 4 high, 6 medium, 2 low, all taken: the other mark of thousands and decimals is settled by what follows it, a paste
that cannot be read stays and is refused, two decimals for every currency, turning a store on is guarded, translators by language and
currency with a remembered cookie, one canonical text for each amount, required currency arguments, nothing equals what is not read.
Accepted: in the minutes between the deploy of the api and of the worker a new currency reaches bots late.

**Side effects check:** every row below done; unit, database, api and worker tests, and the browser specs of deals, funnels, store and setup.
**Docs check:** user guide, self-hosting guide, architecture, decisions index, STATE, ui-guidelines and the `AGENTS.md` of db, web and bot-engine; README needed no change.
**Review:** approved with fixes by a fresh reviewer (`review.md`): two high, two medium, two low.
**Fix pass:** done, all six.

## Request

Renato, 2026-12-23 (translated): "The amount inputs of the platform have no mask of real, dollar, etc. Put an option in the panel to
define the currency the platform will use (in the onboarding at /setup the person selects it too)." His screenshot is the field Value
of the new deal: a bare "50" with the hint "In reais".

## Problem

An amount is typed as loose text, so "50" looks like any number and a mistake of a zero is hard to see. And everything is in reais:
the labels, the engine that writes amounts to customers and what the AI is told. A business that sells in another currency cannot use
the amounts at all.

## Must never

| Must never                                                    | Mechanism                                                                                            | Criterion |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------- |
| Opening or leaving a field changes the amount stored          | the mask only rewrites the same amount; an untouched field sends nothing                             | 8, 9      |
| An amount is read as another one (1.234 as 1,234; 50 as 0,50) | the mask formats what was typed, never shifts digits; `parseMoney` stays the one reader of the panel | 7, 8      |
| An amount of the store, in reais, shows in another currency   | another currency is refused while a store is on, and turning one on while it is not real; one lock   | 5, 12     |
| An amount written in one currency is taken as another         | the reader takes only the symbol and the name of the platform's currency                             | 10        |
| An installation that exists changes                           | the migration sets `BRL`                                                                             | 1         |

## Shape

- `instance_settings.currency`, text, default `BRL`, CHECK in the list: BRL, USD, EUR, GBP, CAD, AUD, CHF, MXN, ARS, COP, PEN, UYU. All
  have two decimals, so stored cents stay cents. CLP, PYG and JPY have none and are left out.
- `packages/bot-engine/src/currency.ts` (pure, no dependency): `CURRENCIES`, for each one the symbol and names customers and models
  read, in Portuguese, and the prefixes and words the reader accepts. `parseMoney(raw, currency)`, `moneyText(value, currency)`.
- `packages/db/src/currency.ts`: `getCurrency`, `setCurrency`, `assertStoreCurrency`. An advisory lock,
  before any row lock: exclusive to change the currency, shared to turn a store on.
- `GET /me` carries `currency`. `GET /admin/currency` gives `{ currency, stores }`; `PUT /admin/currency` changes it. `POST /setup`
  takes `currency`.
- Panel: `tr.currency` beside `tr.locale`, so `moneyLabel`, `parseMoney` and `fieldValueLabel` keep their signatures. `lib/i18n/money.ts`
  holds the mask, pure and tested. `app/money-input.tsx` is the one field of an amount.
- The mask: the symbol stands inside the field, before the number. While typing, thousands are grouped in the panel's language and
  letters do not enter; on leaving, the cents are completed ("50" becomes "50,00"). The form always holds the complete text, so the same
  amount typed in another way is not a change.

## Criteria

1. WHEN the migration runs THEN the currency SHALL be `BRL`
2. WHEN the first installation is completed with a currency THEN the same transaction SHALL set it; without one it SHALL be `BRL`; an
   unknown one is 400. `/setup` SHALL show a list with the currency, opened on BRL when the panel is in Portuguese and on USD otherwise
3. WHEN the super-admin sends another currency THEN it SHALL change, with one audit row `instance.currency_changed` (from, to); anybody
   else gets 403; the same currency writes nothing
4. WHEN the super-admin changes it in Settings > Platform > General (the tab of the operation mode, renamed) THEN the screen SHALL ask
   first, saying that saved amounts keep their numbers and are not converted; after it the panel SHALL show the new one without signing
   in again. Lists show name and symbol
5. WHILE any company has its store turned on THE change to another currency SHALL be refused with 409 `currency_store`, and the card SHALL
   say so before; WHILE the currency is not BRL turning a store on SHALL be refused with 409 `store_needs_brl`; also when both run at the
   same moment. A store that is off counts for nothing: it is never deleted (AD-088)
6. Every amount of the panel SHALL show in the platform's currency with two decimals, in the format of the panel's language, in the lines
   of "Test" of bots and agents too
7. WHEN a person types in a field of an amount (deal value, discount, shipping, money received, a contact's or deal's field of type
   amount) THEN it SHALL show the symbol, group the thousands, keep the cursor where they type and open the number pad on a phone; no
   letter, no third decimal and nothing over the limit enters. The other language's mark is thousands when three digits follow it and
   decimals when one or two do. A paste is read whole ("R$ 1.234,56") or stays as it is, and saving says it is not valid
8. WHEN the field loses focus THEN "50" SHALL become "50,00" and "50," the same; empty stays empty; Enter without leaving saves the same
9. WHEN a field is opened and left without typing THEN nothing SHALL count as changed
10. Bots and AI SHALL write amounts to customers in the platform's currency ("US$ 1.234,50"), tell the model its name, and read "US$ 50",
    "50" with its name, "$50" (where the currency writes "$") and "50" as 50; an amount in another currency is not read, as an invalid one today,
    and equals nothing in a condition
11. The words "in reais" SHALL leave the panel, but where they speak of the store; the symbol takes their place, with no new hint
12. Orders and refunds of the store SHALL always show in reais, also after it is off and the currency is another

## One-way doors

1. The column and its list. Adding a currency of two decimals later is a migration of the CHECK. The choice is reversible at any time.

## Out of scope

- Converting amounts, rates, a currency for each company or deal, currencies without two decimals
- A store in another currency (the store contract says BRL)
- Masks in the flow editor and in the pages of AI agents: those fields take variables and text

## Slices

1. S1: column, rules, routes, `me.currency`, `/setup`, the setting (1 to 5)
2. S2: the panel's amounts and the mask (6 to 9, 11)
3. S3: bots and AI (10), docs

## Decisions of the product owner

1. Format as typed, never fill from the cents: it is what the fields do today, and pasting works.
2. The tab Operation mode of Platform becomes General, with a card for each; its address stays.
3. Refused while a store is on. 4. Saved amounts are not converted, after a question. 5. The 12 currencies above.

Accepted: totals (columns of the board, the month of closed sales) add the numbers as they are, so after a change they mix amounts typed
under both currencies, as each deal does.

## Side effects

| Item               | Applies? | Where                                                                     |
| ------------------ | -------- | ------------------------------------------------------------------------- |
| Audit sentence     | yes      | `instance.currency_changed`, both languages                               |
| Tenant isolation   | yes      | the table has none; the runtime role only reads it                        |
| Access             | yes      | criterion 3                                                               |
| Error texts        | yes      | `currency_store`, `store_needs_brl`                                       |
| Migration          | yes      | a column with a default; the version in production ignores it             |
| Screen or control  | yes      | `MoneyInput`, both sizes; the setup; the tab                              |
| Copy               | yes      | both catalogs                                                             |
| WhatsApp behaviour | yes      | amounts in texts of bots; unchanged in BRL                                |
| Docs               | yes      | user guide, self-hosting, AGENTS of db, web and bot-engine, ui-guidelines |
| Decisions          | yes      | AD-121                                                                    |

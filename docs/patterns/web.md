# Web patterns

How the panel's code is put together; look, focus, keyboard and tooltips are in [ui-guidelines](../../.specs/ui-guidelines.md) and are not repeated here.

| Section                                         | What                             |
| ----------------------------------------------- | -------------------------------- |
| [Talking to the api](#talking-to-the-api)       | client, proxy, server side       |
| [Running an action](#running-an-action)         | `useRunner`, errors, done states |
| [Texts](#texts)                                 | catalogs, labels and error maps  |
| [Components and styles](#components-and-styles) | what to reuse                    |
| [Realtime on a screen](#realtime-on-a-screen)   | listen and refetch               |
| [Logic and tests](#logic-and-tests)             | keep rules in `lib/`             |

## Talking to the api

- Client components call `api<T>(path, {method, body})` from `apps/web/lib/client.ts`. It goes
  to `/api<path>` with `x-sb-csrf: 1`, throws `ApiError(status, code, body)` and sends a 401 to
  `/login`. Files go through `uploadFile`.
- Server components call `requireMe()` (and friends) from `apps/web/lib/server.ts`, which forwards
  the session cookie and host to `API_INTERNAL_URL`.
- Never call the api's port from the browser: everything passes the proxy
  `app/api/[...path]/route.ts` (AD-017).

## Running an action

- Say that it worked in a toast (AD-125): `const say = useToast('success')` from `@superbaileys/ui`, `say(null)` before
  the call and `say(tr('common.saved'))` after the api answered; never a line that pushes the page. Outside a
  component, `toast.success(text)`. A success outlives the form it closes and even a full page load.
- For an action with no form of its own (a row's menu, a switch), `useRunner('toast')` or `useToast('error')`.
- Wrap each call in `run()` from `useRunner()` (`app/ui.tsx`) and show `<ErrorLine error={error} />`;
  `busy` blocks a second submit. Pass a screen's own error map when it has one.
- Show the saved state or move a card only after the api answered OK; on failure put the old state back.
  A screen that showed success for a refused request was a review finding three times (10, 13).
- After an action, refresh what the action changed, including controls that no longer apply
  (09-sales review 1: Delete still offered after a deal existed).
- Keep the field being typed in editable while the request runs (ui-guidelines, Focus 2).
- A count shown on a badge comes from the api over every page, never from the loaded page. A paged
  list that realtime refreshes reloads pages 1..n and replaces itself, dropping answers older than
  the latest request (`useContactDeals` in `app/sales/deals.tsx`, 32-chat-deals-ids).
- Each send route keeps its own `clientMessageId`; only a retry of the same text or the same
  attachment after a 5xx or a network error reuses one (`SendIds` in `lib/composer.ts`,
  `Outbox` in `lib/outbox.ts` for files).
- Work that must survive opening another conversation (files attached, a batch being sent) lives in
  the inbox, not in `Chat`, which is remounted per conversation (`lib/outbox.ts`, AD-077).

## Texts

- Every text of the panel is a key in both catalogs, `apps/web/lib/i18n/en/<area>.ts` and
  `pt/<area>.ts` (AD-084): `tr('inbox.send')`, `tr('contacts.contactCount', { count, n })`. The
  English file is the source of the keys; a missing or unused key, a different placeholder or a text
  written in the code fails a test.
- Components get `tr` from `useT()` (`app/i18n.tsx`), pages from `getT()` (`lib/server.ts`), and
  functions of `lib/` take it as their first parameter. Never keep a language or a translated text in
  a module variable: the server renders for many people at once. `rich()` fills a text with elements.
- Write the whole sentence as one key with its values and plurals
  (`{n, plural, one {# deal} other {# deals}}`); never glue translated pieces or compare a label
  to decide what to do. Dates and numbers come from `lib/dates.ts`, typed ones are read by
  `lib/i18n/numbers.ts` (a contact's or a deal's own fields by `lib/field-input.ts`): the api reads
  numbers the Portuguese way, so typed text never goes to it as it is.
- Not in the catalogs: what a customer receives, what the panel fills into a bot, what the model
  reads, and stored values. A stored word the panel shows (a yes/no answer, a preview such as an
  image's) is translated only when shown, by `lib/server-text.ts`.
- Each area has `<area>ErrorText(tr, code, body)` in `apps/web/lib/<area>.ts` mapping every api error
  code to a sentence; a new api code gets its line there in the same change. A text the api writes
  for the panel carries a code beside it, said by `lib/server-text.ts` (`lib/proposal.ts` for the
  bot builder's preview).
- A label is a short name. Limits, units, examples and "optional" go in a `Hint` (`app/ui.tsx`)
  that the field names with `aria-describedby` (ui-guidelines, Labels).
- Audit sentences live in `auditSentence` (`apps/web/lib/accounts.ts`); deal history in
  `dealActivityText` (`apps/web/lib/sales.ts`), reused by the audit log.

## Components and styles

- `Tabs`, `useRunner`, `ErrorLine` in `app/ui.tsx`; `Icon` in `app/visual.tsx`; `Tip` and
  keycaps in `app/keys.tsx`. From `@superbaileys/ui` (AD-054, AD-057): `Modal`, `Drawer` (phone
  navigation), `SortableList` (reorder by handle, `onMove(id, after)`), `SidePanel` (edit beside a
  list, a sheet on the phone, or at every size with `over`), `SectionNav` (a page's sections), `Card` (a titled region)
  and `ChatScroll` (the messages of any chat, AD-133).
- While data is read, draw a `Skeleton` with the shape of what comes (AD-119): the same elements and classes,
  a `Bone` for each text. Shapes of several screens are in `app/skeletons.tsx`, one screen's stays in its
  file. Only the branch with no data yet draws it: a refresh keeps the list, a failure keeps its words.
  The skeletons of a new page stay for 300 ms and those of a tab for 100 ms, every other one leaves with its answer: the GETs of `api()`
  wait for `skeletonsSettled()`, and `PageOpened`, `Tabs` and `BotArea` say `skeletonsNavigated()` (a filter that looks like tabs does not). What
  does not come from `api()` (a part of the code loaded later) waits for it by itself. `pnpm e2e` builds with `NEXT_PUBLIC_SKELETON_MIN_MS=0`.
- A reorder sends `PATCH {after: <sibling id or null>}`; show 409 `order_changed` as an error and
  reload the list.
- A component shared across screens goes to `packages/ui` with the shape of AD-054: `.tsx`, pure
  rules in a `.ts` with tests, and a `.css` imported once in `app/layout.tsx`.
- Main navigation items come only from `navItems(me)` (`lib/nav.ts`), for the rail, the tablet row and
  the phone drawer.
- The theme of the device is `useTheme()` (`app/theme.tsx`, rules in `lib/theme.ts`, AD-127).
- Tokens and the "Glass" look in `app/base.css`; one stylesheet per area (`inbox.css`,
  `sales.css`, `bots.css`, `settings.css`). Rules for the conversation header must be
  `.chat > header`, or they also hit headers of panels and dialogs inside the chat.
- Keyboard shortcuts only in `lib/shortcuts.ts` (AD-037).

## Realtime on a screen

Use `useRealtime(onEvent, onReconnect)` from `app/chrome.tsx` (one `EventSource` on
`/api/events` for the whole page in `lib/realtime.ts`, event name `change`, reopened with backoff
after an error; never open another one: over HTTP/1.1 a browser has six connections per host). Refetch by the event's
`kind` and ids; events carry no data (AD-016). Pass `onReconnect` to refetch what may have
changed while the stream was down.

## Logic and tests

Anything a test should reach (filtering, sorting, counting, permissions shown, text building,
key matching) is a function in `apps/web/lib/*.ts` with a test in `apps/web/test/`. Components
stay thin. Screens are used in a browser at 1280x800 and 390x844 before they count as done, and
`pnpm e2e` covers the main gestures.

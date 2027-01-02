# apps/web

The panel: Next.js 16 App Router, React 19, no UI library. Server components read the session
through the api (`lib/server.ts`); client components call the api through the `/api/*` proxy
(`lib/client.ts`). Every text comes from the English and Portuguese catalogs (AD-084).

## Entry files

- `app/<route>/page.tsx` - routes: `/` (inbox), `/contacts`, `/sales` (and `fields`, `store`, `orders`), `/bots` (and `ai`,
  `credentials`, `skills`, `knowledge`, `mcp`, `tools`, `reports`), `/numbers`, `/settings/[section]`, `/status`, `/setup`,
  `/login`, `/invite/[token]`, `/reset/[token]`
- `app/settings/` - the settings page (AD-102): `settings.tsx` is the shell and its `TABS`, `parts.tsx` what the tabs
  share (`useSettings`, `Rows`, `TabAction`); the categories in `lib/settings.ts`. A new one is an entry in each.
  `/team`, `/admin` and `/profile` only redirect to it
- `app/settings/version.tsx` - the notice of a new version and the dot on Platform (AD-126); what is newer is decided in the api
- `app/settings/platform-elsewhere.tsx` - Platform on a workspace's domain: the way to the main address (AD-144)
- `lib/mode.ts` - what each operation mode shows (AD-111): `severalWorkspaces(me)`; `app/mode-cards.tsx` - its cards, in `/setup` and in Settings
- `lib/money.ts` - amounts in the platform's currency (`tr.currency`, AD-121): how they show, how a text is read, the mask; `app/money-input.tsx` - the one field of an amount
- `app/api/[...path]/route.ts` - the proxy to `API_INTERNAL_URL` (AD-017)
- `app/ui.tsx` - `useRunner`, `ErrorLine`, `CopyButton`, `Tabs`; `app/visual.tsx` - `Icon`;
  `app/keys.tsx` - `Tip` and keycaps; `app/chrome.tsx` - the shell (`TopBar`: side rail, tablet row,
  phone drawer from `@superbaileys/ui`); `app/audit.tsx` - the audit log
- `app/theme.tsx` - the theme of the device, picked in the account menu of `TopBar`; rules in `lib/theme.ts` (AD-127)
- `app/skeletons.tsx` - the shapes of loading several screens share (AD-119)
- `app/base.css` (tokens, the "Glass" look) plus one CSS file per area
- `app/bots/area.tsx` - `BotArea`, the head and tabs of every page of Bots; its categories in `lib/bot-areas.ts` (AD-116). `app/form-dialog.tsx` - a form in a dialog
- `app/onboarding.tsx` - the welcome, the tour and the first steps of the inbox; what is shown and to whom in `lib/onboarding.ts` (AD-117)
- `app/powered-by.tsx` - the branding of SuperBaileys itself: the signature (menu, pages outside the panel) and the star invitation, which `TopBar` draws under every page (AD-154)
- `app/inbox-search.tsx` - the search over the conversation list: `useInboxSearch`, the field and the results; its rules in `lib/inbox-search.ts` (AD-146). `app/conversation-row.tsx` - a conversation of the list or of the results. `Chat` (`app/inbox.tsx`) opens at a message with `showAt`: while newer ones are missing it never shows the newest after an old one, and reads nothing until the last is in view
- `app/bots/[id]/editor.tsx` - the flow editor, a page without `TopBar` (it calls `usePanelPresence()` itself): the canvas and the bars that float over it (AD-122). `board.tsx` - its canvas (`@xyflow/react`, AD-063): gestures, keys, menus, copy and paste; `blocks.tsx` - the blocks and arrows; `palette.tsx` - the list of blocks; `canvas.tsx` - the read-only drawing of the builder's previews. Rules in `lib/canvas.ts`, undo in `lib/flow-history.ts`, keys in `lib/shortcuts.ts` (`editorShortcut`)
- `app/bots/[id]/tester.tsx`, `trace.tsx` - "Test" of a flow, with the tabs Conversation and Trace; the words of each reason and the box over each block come from `lib/flow-trace.ts` (AD-135)
- `app/model-field.tsx` - every model of an AI connection: `useModels` reads the connection's list, `ModelField` offers it; what a model is for and when a name gets a note in `lib/models.ts`
- `app/variable-field.tsx` - every text that takes variables, of a flow's step or of a quick reply: the marks behind the box and the list; its rules in `lib/variables.ts` over `@superbaileys/bot-engine/variables` (AD-118)
- `app/bots/builder.tsx` - the bot builder: panel, preview and proposal board (AD-065), the steps of a turn and how its check ended (AD-130); its rules in `lib/builder.ts`
- `app/attachment-list.tsx` - the files to send; rules in `lib/attachments.ts`, the batch in `lib/outbox.ts` (AD-077)
- `app/special-card.tsx` - menus, codes, polls and contact cards in a bubble; rules in `lib/special.ts` (AD-081); `app/poll-dialog.tsx` - sending a poll, rules in `lib/poll.ts`
- `app/sales/sales.tsx` - Sales: the head and its three tabs, `board.tsx` (in negotiation and lost) and `closed.tsx` (won, the one opened slides over them); words in `lib/closed-sales.ts` (AD-112)
- `app/sales/funnels.tsx` - the workspace's funnels: read, picked and remembered (AD-082); `app/settings/pipelines.tsx` and `deal-fields.tsx` manage them and the deal fields
- `app/c/[id]/` - the address a store keeps for a contact: opens the latest conversation (AD-097)
- `app/sales/store/` - the workspace's online store, a tab of Settings: a list of parts, each opened in a dialog, with its state and problem in `lib/store-parts.ts` (AD-112); `app/sales/[id]/products.tsx` - its products and the amounts of a deal, in one dialog; rules and texts in `lib/store.ts` (AD-088) and, for its contacts, `lib/store-contacts.ts` (AD-092); its events and check in `lib/store-events.ts` (AD-093); its people in `lib/store-people.ts`, also read by the alert of Sales (AD-143)
- `app/chat-panel/` - the panel of a conversation, Contact and Sales (AD-108); what it remembers and the words of a row in `lib/chat-panel.ts`; new deals being typed and saved, by conversation, in `lib/deal-drafts.ts`
- `app/sales/new-deal.tsx` - the one form of a new deal, on the board, in the chat and on a contact, in a dialog or in the panel (`frame`); rules in `lib/new-deal.ts` (AD-104). It shares `pick-list.tsx`, `terms-fields.tsx` and `app/contacts/field-input.tsx` with the deal page
- `app/sales/product-photo.tsx` - the photo beside the name of a store's product (AD-141); whose it is in `lib/product-photos.ts`
- `app/sales/[id]/step.tsx` - the one next step of a deal, with its sale in the store and the link; also in the dialog after a new deal. What it highlights is decided only in `lib/next-step.ts` (AD-105); texts of the sale in `lib/sale.ts` (AD-089). `data.tsx` - the deal's data and fields
- `app/sales/orders.tsx` - the store's orders, read by the conversation, the contact, the deal and the closed sales; texts in `lib/orders.ts` (AD-090)
- `app/contacts/tags.tsx` - the tags, with a notice of what waits for a decision; `suggested-tags.tsx` - its dialog, suggested tags and similar tags to join (AD-083); texts in `lib/crm.ts`
- `app/contacts/[id]/copy.tsx`, `app/settings/privacy.tsx` - the ZIP of a person's data, and Settings › Privacy, whose record of processing is made in the browser by `processingRecord` (AD-113)
- `app/numbers/numbers.tsx`, `lib/numbers.ts` - Devices, one workspace at a time; a link from something of a workspace uses `numbersHref`
- `app/numbers/remove.tsx`, `lib/number-removal.ts` - removing a WhatsApp number: what its dialog says (AD-148)
- `app/contacts/[id]/erase.tsx` - erasing a person; its texts and the sentences of erased audit rows in `lib/privacy.ts` (AD-113)
- `lib/` - pure logic the tests reach: `client.ts`, `server.ts`, `shortcuts.ts`, and one module per
  area (`accounts.ts`, `crm.ts`, `sales.ts`, `bots.ts`, `ai.ts`, ...) with its texts, which take `tr` first;
  `nav.ts` is the one list of main navigation items

## Rules that bind it

- AD-084 - texts by key: `lib/i18n/{en,pt}/<area>.ts`, `useT()` in `app/i18n.tsx`, `getT()` in
  `lib/server.ts`; what the api writes, by its code, in `lib/server-text.ts` and `lib/proposal.ts`
- AD-037 - every screen follows [ui-guidelines](../../.specs/ui-guidelines.md): focus,
  shortcuts only in `lib/shortcuts.ts`, tooltips via `Tip`, tokens from `base.css`
- AD-017 - the browser talks only to `/api`; `api()` sends `x-sb-csrf: 1`
- AD-016 - realtime: listen to `/api/events`, refetch on the event's ids
- AD-026, AD-100 - white-label: brand from the host, then from the only workspace of who is signed in
- AD-102 - what a person configures goes in a category of Settings, one workspace at a time
- AD-054 - shared components come from `packages/ui`; phone navigation is the drawer
- Index and full text: [decisions](../../docs/decisions.md)

## How to test it

- `pnpm --filter @superbaileys/web test` - vitest on `lib/` (and SSR of a component when needed)
- Screens: use them in a browser at 1280x800 and 390x844, then `pnpm e2e` ([e2e](../../e2e/AGENTS.md))
- `pnpm dev`; open `http://localhost:3000` (not 127.0.0.1: the dev client is blocked there)
- Patterns: [web patterns](../../docs/patterns/web.md)

## Do not

- Do not write a user-facing text in the code, or translate one a customer or the model reads
- Do not put an outcome rule (filter, sort, count, permission) only in a component
- Do not show "Saved" or a done state before the api answered OK, nor in a line of the page: it is a toast (AD-125)
- Do not use a raw colour, a new icon set or a dialog other than `Modal`, `SidePanel` or `Drawer`
  from `@superbaileys/ui`; reorder with `SortableList`, never with arrow buttons
- Do not register a key outside `lib/shortcuts.ts` (the arrows of `Tour` are its own: it is a native modal dialog)
- Do not remove the two blocks below: `next dev` writes them (committing them keeps the tree clean)
- Do not act on a Next.js upgrade reminder inside a feature: note it as a dashboard Backlog idea

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

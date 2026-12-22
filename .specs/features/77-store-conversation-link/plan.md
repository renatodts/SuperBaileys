# The store's team opens a buyer's conversation here

Phase 1 of four of what the store's panel asks of SuperBaileys. The contract of all four was agreed by the owner and the store
on 2026-12-22 (the owner's message of 19:41 UTC); it is built as agreed and changes only by them.

**Approved**: by proxy under Renato's standing authorization of 2026-12-20 (fresh product-owner sub-agent, 2026-12-22), with the
changes below, all in.

**Break the plan:** round 1 - critical: none. High: 3, all taken - a worker of the version before could settle a contact without its
address (the sweep applies the domain, criterion 3); a store that reads at one domain and sends to another would tell everybody
again every 10 minutes (only a message changes it); learning the domain could hold the orders (it waits for nothing there). Medium:
the address could arrive before its page during a deploy (only the new worker sends it). Accepted: a contact told for the first
time in the same instant as its first conversation begins may go with `null` until its next change; somebody in two agencies picks
the right one first, as with every link of the panel.

**Settled mid-build:** none

**Side effects check:** tenant isolation, access, migration, screen, copy, logs, docs, decisions - none missing

**Docs check:** store contract, user guide, decisions, STATE, AGENTS of db, web, e2e

**Review:** sent at efc7bd0

**Fix pass:** done, all three findings (see `review.md`)

## Problem

The store's team sees a buyer in its own panel and has no way to reach the talk with that person: they copy the phone, open
SuperBaileys and search. When this ships, the store gets with each contact the address of the conversation, and a click opens it
here, after signing in if needed.

## Must never

| Must never                                               | Mechanism                                                                                                       | Criterion |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------- |
| The address shows a conversation to who may not see it   | it holds only the contact's id; the page asks the api as the signed-in person, and every rule of access applies | 6         |
| The address carries a phone, a name or a key             | it is the panel's domain, `/c/` and the contact's id                                                            | 1         |
| Signing in sends somebody to another site                | only `/invite/<token>` and `/c/<uuid>` are accepted as the way back                                             | 5         |
| A stranger changes the domain of the addresses           | it is learned only after the signature, or our read key, is checked, and never a domain of another agency       | 3         |
| The first conversation makes a new version of the sale   | the sale's trigger does not look at it                                                                          | 2         |
| Contacts told before this get a version with nothing new | without an address the hash of a contact is the one of today                                                    | 4         |
| Deploying breaks a worker or api of the version before   | the function of two arguments stays; the column may be null                                                     | -         |

## External behavior

`contact` in `contact.changed`, `sale.won` and the reading of changes gains `conversationUrl`, text or `null`. The store ignores
unknown fields, by the contract, so it may be sent at once. It starts with `https://` and has the domain of the panel that
receives the store's messages.

## Shape

- Migration `0061` or the next free number: `stores.panel_heard` and `panel_origin`; `store_contact_view` of three arguments, the third the origin; `track_store_contact`
  uses it; a deferred trigger on `conversations` (insert, delete, another contact) calls it with `changed`.
- `packages/db/src/store-contacts.ts`: `retellContacts` (was `retellEmails`) after a new origin as after a new e-mail field;
  `hearPanel`, of the receiver and the reading of changes, keeps where the store called; `applyPanel`, of the sweep, makes it the
  one in use and tells the contacts again.
- `apps/web`: page `/c/[id]`, which asks `GET /contacts/:id`, follows a joined contact and opens `/?c=<latest conversation>`;
  `requireMe` takes the way back; `safeNext` accepts it.

The address is of the contact, not of a conversation, so it does not change with a new conversation, another number or a join.

## Doors

1. The migration, additive. 2. `/c/<contact>` is kept by other systems: it never
   changes meaning.

## Criteria

1. A contact with a conversation on any number goes with `https://<panel>/c/<contact id>`; without one, with `null`. Both in its
   message, inside a sale and in the reading of changes. A group is no conversation of a contact.
2. The first conversation of a contact the store knows makes one `contact.changed`, and no version of its sales; the next
   conversations and messages make none. Losing the last one makes one with `null`.
3. The domain is the one of the last message of the store, over `https` and with a good signature; a reading with our key counts
   only while no message came. Until the first call it is
   unknown and the address is `null`; once known, or changed, the next sweep tells the contacts it changes again; it tries later while many contacts are being changed. An `http` call, or one at
   the domain of another agency, teaches nothing. A failure to learn never fails the call.
4. After the update nothing is told again until the domain is known, and a contact without a conversation is not told again at all.
5. Without a session `/c/<id>` asks to sign in and then comes back to it. Any other destination goes to `/`, as today.
6. The page opens the conversation with the latest message. A joined contact opens the one that stayed. With no conversation it opens
   the contact. An id that is not visible to the person says so, with the words the panel already has.

## Slices

S1 the address leaves (1-4). S2 the page and the sign-in (5, 6).

## Side effects

| Item             | Applies? | Where                                                                            |
| ---------------- | -------- | -------------------------------------------------------------------------------- |
| Tenant isolation | yes      | no new table; the function runs as `track_store_contact` does; tests as app role |
| Access           | yes      | 6: the page only uses `GET /contacts/:id`                                        |
| Migration        | yes      | additive, the old function stays                                                 |
| Screen, copy     | yes      | one loading line and one error, both catalogs                                    |
| Logs             | yes      | nothing new is logged                                                            |
| Contact data     | no       | only an address with an id                                                       |
| Docs             | yes      | store contract, user guide, architecture, AGENTS, AD-097                         |

## Out of scope

Requests of the store (phases 2 and 3), `linkSentAt` (phase 4), a button to the store from here.

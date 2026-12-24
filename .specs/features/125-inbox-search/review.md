verified_sha: 0d618fc39ace2c0d1d806bcfdae03b164d934df7
fix_pass_sha: be3fd8edc90d9a332d0ac82c42bd303e6e556001

# Review: search conversations and contacts in the inbox (125)

**Verdict: not ready - changes needed.** The request is met: one field on the first page finds people, contacts and what was said. But one `## Must never` row is broken (finding 1), and what was erased or deleted stays on screen in the results (finding 2). Findings 3 to 5 are small.

How it was checked: the request, the `## Answers` and each criterion read against the diff `71070f0..0d618fc`; one throwaway database test; one throwaway browser spec on its own `superbaileys-e2e-desktop` stack (desktop, api and web as already built). Rows were changed only in those throwaway databases, and one response was delayed in the browser, as said below. The probes are in `/tmp/probe`, outside the repository. The feature's own suites were not run again.

## Findings

### 1. High - messages nobody saw are marked as read (Must never row 6, criterion 18)

`apps/web/app/inbox.tsx`: `showAt` sets `endUnseen = true` before it asks for the stretch, while the chat still shows the old content. A scroll in that interval calls `lookAtEnd`, which sees the last message of the old content in view and sets `endUnseen = false`. The chat then opens at the old message with the guard off, and from there every refresh calls `/read`, which is also the read receipt on WhatsApp. `lookAtEnd` does not look at `opening.current`.

- Probe: conversation "Helena Prado" open at its end; search "velas azuis"; `GET ...?around=` delayed by 1.2 s in the browser; choose the message; turn the wheel 60 px up and down before the answer. With the chat at the old message, set `unread_count = 3` in the throwaway database, add a note to the conversation by the api, and fire `visibilitychange`.
- Returned: 2 calls to `/read`, unread 3 -> 0, with the last message loaded out of view (1677 px below) and the newest ones not even loaded.
- Control, the same without the wheel: 0 calls, unread stays 3.

### 2. High - the text of an erased person, and of a deleted message, stays in "Messages" (criterion 22; Must never rows 2 and 3)

A live change reads again only the conversation (`reread` -> `withConversation` in `apps/web/lib/inbox-search.ts`); the message found keeps its old excerpt and author for as long as the search is on. A one-to-one chat of an erased person does leave, because its conversation answers 404; what that person wrote in a group does not.

- Probe, erased: search the words of a group message -> its row, with the name of its author, in a group. `POST /contacts/:id/erasure` of the author -> 200, `groupMessages: 2`. After 2.5 s the row was still there, with name and text; `POST /search/messages` with the same words -> 0 items. (The contact with the id of that sender was added to the throwaway database.)
- Probe, deleted: search "baunilha"; `deleted_at` set on the message in the throwaway database; a note in the conversation to cause its event; the conversation was read again (200). The row still showed the whole text; the api -> 0 items.

### 3. Medium - a name typed exactly as it is on screen is not found, for some letters (criterion 2)

`personMatches` folds the typed words with `fold` (every accent removed) but the column with `foldSql`, which knows only a fixed list of letters. A letter with an accent outside that list never matches. The rule of the column is older than this feature; the search is new. "Messages" folds both sides in the same way and has no such problem.

- Probe, `searchConversations`: a Czech, a Turkish and a Chinese (pinyin) name, each typed as it is shown, and "ana" over the same letters in full width -> not found. Control: a name with an acute accent, typed without it -> found.

### 4. Low - a code made of digits, "e", digits and a letter is not found in messages (criterion 7)

`to_tsvector` reads such a word as a number in scientific notation and a second word, while the query looks for the whole.

- Probe, `searchMessages` with a word and the code, over a message that has both: `1e5a`, `7e3x`, `10e5kg` and `4e4rua` -> not found (stored as `'7e3' 'x'`). The other 24 shapes tried (`12e5`, `500ml`, `12h30`, `r2d2`, `0x1f`...) -> found.

### 5. Low - choosing the conversation's row does nothing when its chat is at a message with all the newer ones loaded (criterion 5)

The effect over `at` goes to the end only when `newer.current || opening.current`. With 25 newer messages or fewer, the chat stays where it was, not at its end.

- Probe: search the 62nd message, open it; Esc in the field; choose "Helena Prado" in the list. Distance to the end 1335 px before and 1335 px after, last message out of view.

## Notes

- Not probed: a name stored with separate accent marks in the middle ("Joa" + U+0303 + "o") should not be found by "joao", for the reason of finding 3.
- Not probed: with a stretch on screen, `refresh` keeps messages the answer no longer has (`now.get(m.id) ?? m`), so a group message of an erased person would stay in the open chat too; if it is the one in the middle, `around` answers 400 and an error shows.
- Coming back from a contact after the workspace chip was removed restores the search in all workspaces, and the workspace filter of the list is empty after it, though removing the chip should widen only the search.
- A workspace the person lost while searching answers 404, which is not in the Surface table, and the screen says to check the connection.
- An answer already on its way when a person is erased could still put their rows on screen; the window is one request.
- Excerpts and authors are read message by message in `searchMessages`; for groups that is some queries for each of the 20 rows.
- Read and found right: tenant scope of the three routes and of `search_messages`, the lock and the retry of the index, a restart during its build, logs without the typed text, an old answer against a new one, the paging of the three lists, `around` and `after`.

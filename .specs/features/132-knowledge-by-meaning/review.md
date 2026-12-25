# Review: 132-knowledge-by-meaning

2026-12-25, one pass by a fresh code reviewer and one by a fresh visual reviewer over real screenshots, then one fix pass.

## Code

Isolation, access, key handling, races, metering and logs were read with nothing found.

| Severity | Finding                                                                                                      | Outcome                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| high     | A line of more than some 1,200 characters starting with `#` never ended the split: it held the api or worker | fixed: a line over 200 characters is a paragraph; tested at each limit |
| medium   | A key or limit put right did not end the pause, up to an hour, and the screen kept its old reason            | fixed: changing address, key or monthly limit clears it                |
| low      | After a rollback the version before counts the tokens of the search in the agents' month                     | accepted: it cannot be fixed there; it is in the release note          |
| low      | A batch refused one by one by a slow provider could hold the sweep for minutes                               | fixed: 30 s, and the next turn goes on                                 |
| low      | Vectors of more than some 4,000 numbers passed the try and never fitted in the answer of a batch             | fixed: 10 MB for that answer                                           |
| low      | Long vectors of a full base were all in memory at each question                                              | fixed: read 1,000 at a time, only the best are kept                    |

## Screens

1280x800 and 390x844, light and dark, in both languages; 12 states.

- Fixed: a refused key says who can put it right, and links there; a refused model says what to do; help for the model; the saved state is not shown
  beside another choice; clearer texts for the quota, the ready state, the empty state and the link of the knowledge base;
  what to do when no connection offers the search.
- Found before the reviewer: the empty state spoke of audio, lines without room, and the link of another workspace that opened the last one used.
- Left: a notice on the knowledge base page while the search is stopped. "Off" stays the first connection, with no `Switch`, as the plan decided.

## After delivery

2026-12-25, the list of only embedding models: one fresh code reviewer, one fresh visual reviewer, then one fix pass.

- Fixed: an embedding model the provider names was offered for conversations; a failed second call read as "no model"; names such as
  `paraphrase-multilingual` were not known; no note for a chat model when only the provider says which make embeddings; a list cut at 2,000.
- Fixed on the screen: the message names the feature and says that a name can be typed; with nothing to list, no box opens over "Save".
- Left: the tabs' cut edge on a phone, the two kinds of arrow and the height of the list's rows on a phone, all older than this.

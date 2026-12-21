# Review: 50-bot-builder

**Verdict:** no critical finding; 1 high, 6 medium, 7 low. Fresh reviewer sub-agent on commit
76f4c3b (2026-12-21). One fix pass: all fixed except L5, reduced and left open.

No path was found that activates a bot, links a number or stores anything before "Aplicar". The
reviewer ran the four builder test files and throwaway checks, not the e2e suite.

| #   | Finding                                                                                         | Outcome                                                                                            |
| --- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| H1  | Apply, undo and trials deadlocked with an ordinary "Salvar" (company `FOR UPDATE` before items) | fixed: `FOR NO KEY UPDATE` there and in `createAgent`/`createAiAgent`; concurrency test            |
| M1  | A step nobody touched looked changed after the browser round trip (key order)                   | fixed: compared with `canon`; test                                                                 |
| M2  | "Descartar" during a turn came back when the turn ended                                         | fixed: disabled while a turn runs                                                                  |
| M3  | The model could claim a proposal that had been refused                                          | fixed: the fixed text answers instead; test                                                        |
| M4  | A slow load could show another company's models and undo                                        | fixed: the loaded state carries its company                                                        |
| M5  | Edits typed on the page during apply or undo were lost                                          | fixed: the page content is inert until it is read again                                            |
| M6  | Undo impossible after renaming an agent and creating one with the old name                      | fixed: the created item steps aside first; test                                                    |
| L1  | Hours or delays stored without showing in the preview                                           | fixed: values that have no effect are not taken; test                                              |
| L2  | The second `propor` of one answer was dropped                                                   | fixed: the turn ends after the answer's last call; test                                            |
| L3  | A company switch while sending lost the turn                                                    | fixed: written to the conversation it belongs to; a message without a turn offers "Tentar de novo" |
| L4  | A turn could pass 300 s                                                                         | fixed: a call's timeout is cut to the time left                                                    |
| L5  | After an api crash its slots stay taken                                                         | open: 360 s at most (was 510 s); the panel says to wait                                            |
| L6  | Focus lost after a choice, "Aplicar" or "Descartar"                                             | fixed: goes to the message box, except on a touch screen                                           |
| L7  | "Sair" on the invitation page kept the stored conversations                                     | fixed                                                                                              |

## Test evidence still missing

Behaviors read in the code but with no automated test: "most used pair" ordering of models, the
200,000-token stop, the "ainda não há documentos" line, an MCP tool or skill of another company in a
hand-made draft, undo on an active bot with numbers, and the button hidden from agents (the api's 403
is tested).

# 57-flow-deal-step - review

Fresh reviewer sub-agent over the feature commit, 2026-12-21. Verdict: changes requested (0 high, 1 medium, 5 low). One fix pass closed all six.

| #   | Severity | Finding                                                                                               | Fix                                                                                                                                                                                    |
| --- | -------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | medium   | The run's message limit reached just before an AI fill ended the run with no deal and no history line | The engine hands over the step's deal without the AI (`owedDeal`); `applyTurn` and "Testar" add it when the limit ends the run, note `message_limit`. db test, immediate and simulated |
| F2  | low      | `parseMoney` joined numbers separated by a space and read "0.125" as thousands                        | Inner spaces and a grouped number starting with 0 are refused; cases in the table                                                                                                      |
| F3  | low      | A deal not created dropped the reason the AI failed                                                   | `notes` kept and shown on skipped lines; db test                                                                                                                                       |
| F4  | low      | The first customer message after a fill's planned reply expired got nothing                           | `owedFill` expires overdue messages first, then re-reads the run; db test                                                                                                              |
| F5  | low      | Open deal titles, which may hold customer words, sat in the system message                            | Moved to the quoted user message; engine test                                                                                                                                          |
| F6  | low      | A failed insert left no trace for an operator                                                         | The SQLSTATE goes on the event (`code`, never shown); lock and statement timeouts retry the job                                                                                        |

## Open notes

- A lone separator before three digits means thousands, so `149.985` from an HTTP answer reads as R$ 149.985,00 (criterion 8's rule).
- No test of its own: the cap of 3 shared by the flow and the AI tool in one run (one counter, `insertBotDeal`), a group run through `groupOnInbound` (the engine test covers it), an exhausted budget on a fill, and undoing a builder apply whose agent only a deal step uses.
- A `bot.ai` fill BullMQ gives up as stalled is ended by the idle timer.

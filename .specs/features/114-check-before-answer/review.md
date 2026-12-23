# Review of 114-check-before-answer

## Code (fresh reviewer, 2026-12-23)

| #   | Severity | Finding                                                                                         | Outcome                                                                  |
| --- | -------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 1   | high     | "The answer above is right" and the marker after other words went to the customer as the answer | fixed, tested                                                            |
| 2   | high     | Prices without a currency, number words and days of the week were not checked                   | fixed: any number of two digits, weekdays, today; tested                 |
| 3   | high     | A question that only closes the sentence switched the check off                                 | fixed, tested                                                            |
| 4   | high     | A customer could write a line in the business's name in what the reader gets                    | fixed: every message, result and answer is one quoted line; tested       |
| 5   | medium   | A corrected text kept the route's old values                                                    | fixed: the reader sees them, the notice asks for the route again; tested |
| 6   | low      | A pattern took 0.7 s on a runaway answer                                                        | fixed, tested                                                            |
| 7   | low      | Calls refused by the turn's own limits were invisible to the check                              | fixed                                                                    |
| 8   | low      | A write refused in the correction was listed as used                                            | fixed, tested                                                            |
| 9   | low      | A stale turn left the reader's tokens out of the job's result                                   | fixed                                                                    |
| 10  | low      | New web with the old api: saving an agent is refused for the minutes of a deploy                | accepted, as for every new field                                         |
| 11  | low      | STATE row without its last columns, this file missing                                           | fixed                                                                    |

A route with no text is not checked: there is no answer to correct (criterion 1).

## Screens (fresh reviewer, 26 screenshots, both sizes and themes)

First round: easy to use and organized passed, clear did not. Changed after it:

- The outcome is in strong text and has its colour: checked, with a doubt or not corrected, not checked.
- The first answer says that it was not sent, sits on its own background, and its link says hide when open.
- Every line starts with the outcome, in fewer words. The switch says which answers are read again.
- The line is closer to its answer, the link has a larger press area on the phone, and a light line separates the switch from the numbers.

Second round, by another fresh reviewer (32 screenshots): one medium finding, the link to the first answer was loose text and small to tap. It is a button now. Also taken in: the reason comes last in each line, the
switch says that the AI corrects, and the first answer has its label on a line of its own.

Third round, by another fresh reviewer (12 screenshots): passed on the three questions. After it, the Trace tab of a flow's test (AD-135) landed on main and shows the check inside the AI's entry, with secrets hidden as in
the rest of the trace; a fresh reviewer looked at it too.

## Measurement with a real model (dev, 2026-12-23)

`apps/worker/test/reply-check.eval.ts` in the dev worker, model `chatgpt/gpt-6.1-sol`, one run: 20 right and 10 wrong risky answers of a made-up store, written by the feature's author.

| What                                     | Target     | Result   |
| ---------------------------------------- | ---------- | -------- |
| Right answers flagged                    | at most 2  | 0 of 20  |
| Wrong answers caught and changed         | at least 8 | 10 of 10 |
| Median added time, answer left as it was | none       | 1.6 s    |
| Median added time, answer corrected      | none       | 4.8 s    |
| Longest                                  | 40 s       | 6.5 s    |
| Median tokens of the check               | none       | 3,400    |

The prompt stays as it is. The wrong answers were clear ones (a price, a date, a thing not done), so real conversations with long instructions may do worse. In one correction the agent took a flow route with no text, as it may in any turn: the route's next step speaks to the customer.

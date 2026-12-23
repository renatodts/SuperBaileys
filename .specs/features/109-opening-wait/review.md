# Review of 109-opening-wait

Fresh sub-agent, 2026-12-23, on the staged change. No blocking finding.

- Medium, fixed: a queue's bot that got the conversation from another bot waited too, in the middle
  of the talk. It now starts at once.
- Low, fixed: wording of the side effects; this file was missing.
- Low, accepted: a first message planned during a long worker stop expires (plan, Side effects).
- Tests: six test files of the flow engine set the wait to 0, because they check each step at once.
  The real wait is tested in `packages/db/test/bot-say.test.ts`; deals, calls and handoffs behind a
  planned message were already tested with the simulation, on the same path.
- Found by the plan attack and fixed: the order in the chat (criterion 6).

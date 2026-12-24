# Review: departments

**Verdict: pass.** Two fresh readers of the code (the first on a rehearsal, the second on the final base with 122 and 123), and two of the screens (the last: 52 real screenshots, 1280 and phone, light and dark).

## Findings of the code

1. **Medium. A turn of the bot builder in Redis and the draft kept in the browser tab had the new names**, so v0.1.0 could not read them after going back. Fixed: both are written in the old names, with tests.
2. Low. The fields `saved` and `layout` of a flow, which are free text and positions, were walked by the mapping. Fixed.
3. Low. A `Date` went through the mapping as if it were a plain object. Fixed.
4. Low. A wrong article in the Portuguese prompt of the builder. Fixed.
5. Low. No test opened Settings by the old tab name. Fixed.
6. Low. A comment said "Return to the department" for "Return to Waiting". Fixed.

## Findings of the screens

1. Devices showed a department with the icon of a list, which still says queue. It is the icon of people now.
2. The delete question said "send customers here". It says "to it" now.
3. Optional, accepted: on a phone the header of a chat may break the line between "Department" and its name, as before.

## Gates

Typecheck, lint, unit, database, api and worker tests, `docs:check`, and the browser suite (102 passed). `compat:check`: 2,214 tests of v0.1.0, 16 failed, the 16 expected.

## Open

- What is stored keeps the old names until S7 of 118, which needs Renato's own go.
- A real phone was not used.

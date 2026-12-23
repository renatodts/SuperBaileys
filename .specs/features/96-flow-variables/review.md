# 96-flow-variables - review

One fresh reviewer and one fix pass on 2026-12-23. Eight findings, none high, all fixed.

1. (medium) Picking a variable in a JSON body could delete what followed the cursor up to the JSON's own braces. Fixed: only the rest of a name is taken.
2. (medium) A condition on a variable called as the contact's name was refused, though a question may save it. Fixed: a condition looks only at what the run saves.
3. (low) Near the size limit the browser wrote half a variable. Fixed: nothing is written when it does not fit.
4. (low) The value a condition compares with looked like a variable that works. Fixed: no mark on the board, and a line under the field.
5. (low) A line break inside the braces escaped the rule. Fixed: read as the engine reads it.
6. (low) Who may only read was told to click. Fixed.
7. (low) Slow with dozens of steps that save many variables. Fixed: names are looked up in a map.
8. (low) This file and two lines of the plan were missing. Fixed.

Not checked on a real phone: the on-screen keyboard and typing with suggestions; Safari and Firefox.

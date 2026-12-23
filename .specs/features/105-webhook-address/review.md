# Review: 105-webhook-address

**Break the plan and PO proxy (fresh sub-agent):** no blocker. Taken in: keeping the address runs in a savepoint and never loses a call; the text for an address that can't be shown puts the next call first and the new address second; AD-123 says what a leak of the database with `APP_SECRET` reveals; reading writes no audit row. Approved with conditions, all met.

**Visual gate (fresh sub-agent, real pictures at 1280x800 and 390x844, light and dark):** pass. Fixed: no step about pasting an address while there is none; a neutral sample value; the question says what to do after; the title names the webhook; tighter box. Before the gate, the three-dot menu went beside the webhook's name, because it wrapped alone on a phone.

**Fresh reviewer:** no leak, no access hole, no lock defect. Fixed in one pass: an error of "Generate new address" shows in the dialog; closing the dialog reloads "Latest calls"; the dialog reads the address again when the window gets the focus back; sealing runs inside the savepoint; AD-070 and the schema comment point to the change; tests for a stale address, a master and the audit.

**Not fixed:** no test forces the savepoint to fail; the two "Copy" buttons and the signature step have no test of their own.

**Checks:** format, lint, typecheck, docs, db, web, the api and worker files of webhooks, the browser test at 1280x800 (its pictures also at 390x844). The db suite ran whole before the reviewer's fixes, and its webhook file again after them.

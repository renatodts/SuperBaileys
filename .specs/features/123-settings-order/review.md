verified_sha: aefdd41e279629e09f348b2bd71e68242335a944
fix_pass_sha: the commit after it

# Review: Settings in a clearer order

**Verdict: changes needed**, all made in the fix pass, but where it says so. Two fresh readers: the code against the plan, and 50 real screenshots (1280x800 and 390x844, light and dark).

## Findings of the code

1. **High. A Redis that is down held `GET /me` of a super-admin.** ioredis queues commands instead of refusing them, so the `catch` never ran. Fixed: 500 ms at most (`main-address.ts`), with a test.
2. **Medium. Some saves were still silent** (criterion 7): the order of pipelines and deal fields, a new pipeline, a new field. Fixed.
3. Low. A workspace admin can register the main address before it is known, and the notice then does not find it. No power is gained. Accepted; the self-hosting guide says what to do.
4. Low. The comment of `registeredHost` said too much; two AGENTS.md and the table of the guide were behind; `safeNext` and the → key had no test. Fixed.
5. Low. The notice itself has no test in the repository. Accepted: it was opened in a browser on a workspace's domain, with and without the address.

## Findings of the screens

1. "Brand of: Default brand", also over the domain. Now "Set up".
2. Where the default brand appears did not part before from after signing in. Rewritten.
3. The notice without an address did not say that the main address is the authorized one. Rewritten.
4. With seven tabs, the main action of Platform fell to a line of its own. It goes on the title's line.
5. The theme icons passed the end of the lines of the menu. Aligned.

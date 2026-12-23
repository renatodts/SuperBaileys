verified_sha: c4465eceeee665378185a44d43c12a19f84c6bf5

# Review: 107-version-notice

**Verdict:** the lookup, the notice and the links do what the request asks. No blocker. Two promises of the plan break in failure cases, both minor; fix them or amend the criteria.

Checked: the request and the answers against the code; every `Must never` row, by reading; the running app at 1280x800 (light, pt; one dark state, en) and 390x844 (light, pt); `updates.test.ts` (21 pass). No horizontal overflow and no page error in any state opened.

## Findings

1. **Minor. After a failed lookup, the latest version already known is hidden (criterion 11).** Criterion 11 shows the latest published version "when known"; criterion 12 only _adds_ "Could not check". `VersionLine` (`apps/web/app/settings/version.tsx`) shows the latest only when `v.checked`.
   Probe: Redis key with `ok:false`, releases `[v1.0.9]`, installed v1.1.0. `GET /admin/version` returned `latest: v1.0.9, checked: false`; the page said "Version v1.1.0 · Could not check for new versions", without v1.0.9. With `ok:true` it said "Latest published version: v1.0.9". By the same condition a `dev-…` build loses the only thing it is told.
2. **Minor. When Redis answers reads but refuses writes, GitHub is asked on every opening (criteria 4 and 5, "at most once an hour" in AD-126 and the self-hosting guide).** `look()` in `apps/api/src/updates.ts` ignores a failed `set` and nothing is kept in the process. It can happen with a Redis out of memory or read-only.
   Probe: `createUpdates` with `get` returning null, `set` rejecting and GitHub answering 403; three openings in sequence made 3 calls to GitHub, expected 1.

## Notes

- The link "How to update" points to `docs/self-hosting.md#update`, a heading this branch does not have: merge after the other thread's guide, as the plan says.
- By reading: a request whose Redis read started before a lookup was saved, and ended after it finished, asks GitHub a second time; narrow window.
- By reading: the api can take just under 5 s (Redis 1 + GitHub 3 + Redis 1), the page's own limit; at that edge the page shows only the installed version.
- By reading: a value in the Redis key that is valid JSON without `releases` would answer 500; only our own code writes it, and the page survives it.
- Answer Q6 has "Read before updating:"; the visual gate changed it to "Breaking changes, read before updating:", as the plan records.
- Not seen: the phone in dark, the phone in English, a `dev-…` build in the browser, a real anonymous answer of GitHub (the proxy signs requests).

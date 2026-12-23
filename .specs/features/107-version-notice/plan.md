# 107-version-notice

The super-admin sees in Settings when a newer version of SuperBaileys was published, what it changed and how to update.

**Approved**: 2026-12-23 - by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with changes, all
taken: a dot on Platform in the settings menu, the notice replaces the version line, shorter words, merge after the update guide is on `main`.

**Settled mid-build:** the visual gate (fresh agent, 2026-12-23) changed four things: a failed lookup is said in the quiet line instead of
nothing, so silence is not read as "up to date"; the breaking line says what it is; on the phone the button of the settings menu carries the
dot too; in the line of criterion 11 the version itself is the link. The AD number is 126: 124 and 125 are taken by open branches.
**Settled after the review:** Renato, 2026-12-23: the next version is v0.1.0 and the tag v1.0.0 is withdrawn ("Boaa. Manda ver!", to the
coordinator's proposal). A build after that tag, `v1.0.0-200-gabc1234`, counts as older than every 0.x until a real v1.0.0 is published;
plain v1.0.0 does not have this notice. The 1.x versions below are examples.
**Side effects check:** access, screen, copy, logs, docs, decisions - none missing; no table, queue, variable, audit row or dependency.
**Docs check:** user guide, self-hosting guide, architecture, decisions index, STATE, `AGENTS.md` of api and web - all updated; README and
ui-guidelines needed nothing.
**Visual gate:** failed on clarity at first (a silent failure, a warning that did not say why), fixed; the phone's dot and links too.
Passed on the second look, by another fresh agent.
**Review:** sent at 3a9fac0
**Fix pass:** done - both findings: the latest known version stays in the line after a failed lookup; the last lookup is also kept in the process,
so a Redis that refuses writes does not make every opening ask GitHub. Saving it is no longer waited for, which keeps the answer under 5 s.
**Break the plan:** round 1 - critical: 0, high: 5 - a compiled install must know its version (the other thread passes it); a deadline for
Redis and for the page, not only for GitHub; the heading is found with any line ending, 100 releases are read; the lookup lasts 1 hour,
not 6, so the notice rarely names an older version than the one that would be installed, and the guide names the exact version. Kept: after an
emergency rollback in Coolify the version shown is the bad one until the next release, as the self-hosting guide already says.

## Problem

Who runs an installation learns of a new version only by opening GitHub. Settings › Platform says which version is installed and
nothing else, so an installation stays behind without anybody knowing, fixes and security ones included. The request gives no other evidence.

When this ships, the super-admin who opens Settings sees a dot on Platform, and there reads whether a newer version exists, reaches its changelog and the
update guide in one press, and knows before updating whether something breaks.

## Must never

| Must never                                                | Mechanism                                                                                                        | Criterion |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------- |
| Data of the installation reaches GitHub                   | a constant address and constant headers; the request function takes no input                                     | 3         |
| A failed lookup breaks or holds Settings                  | 3 s limit for GitHub, 1 s for Redis, 5 s for the page; every failure is a normal answer, remembered for one hour | 4, 5, 12  |
| The panel says "up to date" without knowing               | said only when the last lookup worked within the hour and the installed version is the newest one                | 7         |
| A release candidate or another tag is offered             | only `vX.Y.Z`, neither draft nor pre-release                                                                     | 2         |
| Text or an address written in a release runs in the panel | only the tag leaves the parser; addresses are built from it                                                      | 2, 9      |
| Somebody but the super-admin reads it                     | `superAdmin` route                                                                                               | 1         |

## External behavior

| Behavior relied on                                                                                                                                                      | Verified by    | Evidence                                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------- |
| `GET /repos/{owner}/{repo}/releases` answers a public repository without a token; drafts are not listed to who cannot push                                              | doc            | https://docs.github.com/en/rest/releases/releases                                            |
| 60 requests an hour per address without a token, then 403 or 429                                                                                                        | doc            | https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api              |
| A private repository answers 404 without a token                                                                                                                        | doc            | same reference; treated like any other failure                                               |
| Each version has one release, tag and name `vX.Y.Z`, never a pre-release, created after its images; a body with the exact line `## Breaking changes` when there are any | vendor support | agreed with the thread "Install from published versions", 2026-12-23, which builds that side |
| The update guide is `docs/self-hosting.md#update` on `main`                                                                                                             | vendor support | same                                                                                         |

## Shape

It reuses the version every process already knows (`VERSION` of `packages/config`), the `superAdmin` guard and the Redis of the api.
The rules (which releases count, which is newer, what is said) run in `apps/api/src/updates.ts`, tested by vitest.

1. the settings page (exists) - Platform asks `GET /admin/version` on the server before it draws, so nothing jumps; the other pages of the
   super-admin ask after they draw, for the dot
2. the api (exists) - super-admin only, calls `updates.ts`
3. its new module, `updates.ts` (new) - reads the last lookup from Redis; when it is older than 1 hour asks GitHub,
   one request at a time per process, and keeps the tags and which of them break something
4. out: the installed version, the newest one, whether to update, and the versions in between that break something

```mermaid
sequenceDiagram
    participant W as settings page
    participant A as api, updates.ts
    participant R as Redis
    participant G as GitHub
    W->>A: 1. GET /admin/version
    A->>R: 2. last lookup
    A->>G: 3. releases (only when old)
    A-->>W: 4. installed, newest, what breaks
```

Data: none - one Redis key, a cache.
States: none - nothing is stored that moves.

**Changes underneath**

| Front       | What changes                                                        |
| ----------- | ------------------------------------------------------------------- |
| shared code | none - the version line of `settings.tsx` is replaced, no other use |

## Surface

| Route                | In  | Out                                                                                                | Status        | Who         |
| -------------------- | --- | -------------------------------------------------------------------------------------------------- | ------------- | ----------- |
| `GET /admin/version` | -   | `current`, `latest`, `breaking[]` (each `tag`, `url`), `update`, `upToDate`, `checked`, `guideUrl` | 200, 401, 403 | super-admin |

## Landing

| One-way door                                | Literal shape                                                                                                          | Alternative rejected                                                     |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| What published installations read, for ever | `https://api.github.com/repos/renatodts/SuperBaileys/releases?per_page=100`, tags `vX.Y.Z`, line `## Breaking changes` | the highest git tag: a tag exists before its images do, and has no notes |

- GitHub redirects the old address when a repository is renamed, and the request follows it

## Criteria

### S1: the api knows the newest version (P1)

1. WHEN somebody who is not the super-admin asks `GET /admin/version` THEN the api SHALL answer 403, and 401 without a session
2. WHEN GitHub lists releases THEN only those with a tag `vX.Y.Z`, not draft and not pre-release, SHALL count, compared by number
   - `v1.10.0` is newer than `v1.9.0`; `v2.0.0-rc.1`, `latest` and a pre-release `v3.0.0` do not count
3. The request to GitHub SHALL be the same for every installation: no version, address, name or token in it
4. IF GitHub fails, answers an error or something unreadable, or takes more than 3 s THEN the api SHALL answer 200 with what it knew
   before (or nothing), and SHALL not ask again for one hour; IF Redis does not answer within 1 s THEN it SHALL answer with no knowledge of versions
5. WHILE the last good lookup is less than 1 hour old THE api SHALL not ask GitHub; two requests at the same time SHALL ask once
6. WHEN a published version is higher than the installed one THEN `update` SHALL be true, with the newest tag and every newer version
   that has the line `## Breaking changes`, whatever its line endings
   - a candidate `v1.2.0-rc.1` is before `v1.2.0`; a build after a version, `v1.1.0-12-gabc1234`, counts as `v1.1.0`
   - `dev-1a2b3c4`, `0.0.0` and no version cannot be compared: `update` is false and `latest` is given
7. `upToDate` SHALL be true only when the installed version is exactly the newest published one and the last lookup worked and is less than 1 hour old

### S2: Settings › Platform says it (P1)

8. WHEN there is an update THEN every tab of Platform SHALL show, over the tabs, that the version is available, which one is installed, a
   link to what changed and a link to how to update, both opening in another tab; it takes the place of the version line at the end
9. WHEN versions in between break something THEN the notice SHALL have "Breaking changes, read before updating:" with those versions, each a link to its own changelog
10. WHEN the installed version is the newest THEN the version line at the end SHALL say so, with a link to its changelog
11. WHEN the installed version cannot be compared, or is higher than the newest published THEN the line SHALL show it and, when known, the
    latest published version with its link, with no explanation
12. WHEN the last lookup failed and no update is known THEN the version line SHALL add "Could not check for new versions", in the same quiet
    style; WHEN it worked and nothing is published THEN only the installed version
13. Every text SHALL be in both languages, and the notice SHALL work at 1280x800 and 390x844, light and dark
14. WHEN there is an update THEN the item Platform SHALL carry one dot, with "Update available" for screen readers, in the side menu and in the
    drawer of the phone, whose button carries it on the other categories; read after the page draws, no dot and no error on failure; nobody but the super-admin asks

## Out of scope

| Excluded                                  | Why                                                                                                                     |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Updating from the panel                   | the panel has no access to Docker; the notice points to the guide                                                       |
| An email or a message                     | the request asks for the settings page                                                                                  |
| A variable to turn the lookup off         | it runs only when the super-admin opens Settings and says nothing of the installation; blocking the address is harmless |
| Showing the changelog inside the panel    | the request asks for a link                                                                                             |
| Publishing changelogs, tags and the guide | the thread "Install from published versions"                                                                            |

## Side effects

| Item              | Applies? | Where                                                                  |
| ----------------- | -------- | ---------------------------------------------------------------------- |
| Access            | yes      | criterion 1, api test                                                  |
| Screen or control | yes      | criteria 8 to 13, browser at both sizes, visual gate                   |
| Copy              | yes      | both catalogs                                                          |
| Logs              | yes      | one line with the status of a failed lookup, nothing else              |
| Docs              | yes      | self-hosting guide (what is asked of GitHub), user guide, architecture |
| Decisions         | yes      | a new AD: the source of versions and what may be sent                  |

## Assumptions

| Assumption        | Chosen default                            | Rationale                                                     | Confirmed? |
| ----------------- | ----------------------------------------- | ------------------------------------------------------------- | ---------- |
| Who sees it       | the super-admin                           | only they can update, and only they see Platform              | y - proxy  |
| How often it asks | once an hour at most, on opening Settings | versions are rare; nothing runs in the background             | y - proxy  |
| A dot on the menu | yes                                       | Settings opens on People, so the notice alone could go unseen | y - proxy  |

**Open questions:** none - all resolved by the product-owner proxy.

## Answers

- Q1 to Q5, by the product-owner proxy: "Yes, super-admin only"; no background job; "One small dot, no number or text" - criteria 1, 5, 14
- Q4, Q5: "One compact notice over the tabs, only when there is an update"; no variable to turn it off - criterion 8, Out of scope
- Q6, the words: "Read before updating: {links}", and the rest in both catalogs - criteria 8 to 11, 14

## Differences from the source

None - no source binds

## Sources

- Renato, 2026-12-23 (translated): "in another thread, reconcile this with some update notice and with a link to the changelog notes on
  GitHub. Make the platform look for new versions, to show it there in the settings page. For each new version on GitHub with tags,
  publish the changelog of the version, with breaking changes and the other changes."

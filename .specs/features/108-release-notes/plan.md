# Install from versions, and the notes of each version

**Approved**: 2026-12-23 - product-owner proxy: "APPROVED WITH CONDITIONS" - Approved by proxy under Renato's standing
authorization of 2026-12-20. It covers no tag, no Release and no change of who can see the images
**Break the plan:** round 1 - high: 5, medium: 9, all taken - H1 a tag that failed stays the highest: the person picks a version
from the changelog or Releases, and the notes are checked before the tag; H2 `git tag --contains` also names candidates:
`git merge-base --is-ancestor` with the exact version; H3 a late Release became the latest: `make_latest: legacy`; H4 a
candidate's notes are still "Unreleased": `update` reads both titles, and stops when a version has none; H5 no
backup for a compiled install: commands in the guide, run on 2026-12-23 with the real Postgres, Redis and SeaweedFS. M1, M3
images and shown version start at v1.1.0, said in the guide; M2 `health.ts` takes an empty value as none; M4 generator;
M5 build context; M6 the draft is checked as if released; M7 notes also in the run's summary; M8 notes of a version that
never came out go to the next; M9 the guide sends to the changelog first. Cut: the heading "Security", any generator
**Settled mid-build:** the next version is v0.1.0 and not v1.1.0 (Renato, 2026-12-23: "what if we delete the current versions and go
to 0.something?", translated). The tag v1.0.0 goes away first, or the gate and the channels take v0.1.0 for an older version; no
script changes for it. Below, "v1.1.0" is this next version;
Renato made the images public on 2026-12-23, so the guides ask for no sign-in and lose the steps to give access;
a Y version may have breaking changes while in beta (the change of default tools in v1.1.0 is one)
**Review:** sent at a852ae1 - 5 medium, 4 low, see [review.md](review.md)
**Fix pass:** done - all nine

**Side effects check:** env var, deploy, docs, decisions - gap found: a changed rule of the store contract was not in the changelog
**Docs check:** self-hosting, install guide, architecture, docs-maintenance, decisions, README, AGENTS, CONTRIBUTING - all updated

## Problem

Renato, 2026-12-23 (translated): "adjust the installation and Docker to use the tags, and not the last commit of main
(unstable)", and "for each new version on GitHub with tags, publish the changelog of the version, with breaking changes and
the other changes". Today the guide says `docker compose up -d --build` in whatever was cloned, which is `main`. The Release
of a version gets GitHub's list of pull requests, which says nothing to who runs an install, and it can exist
before the images of that version do. The repository became public on 2026-12-23 and the images some minutes later.

When this ships, every way to install or update that the guides describe ends on a version, and each version has a
Release that says what changed and what the operator must do.

## Must never

| Must never                                                                   | Mechanism                                                                             | Criterion |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------- |
| Someone who follows a guide runs untagged code                               | the guides name an exact `vX.Y.Z`; no command of theirs builds what was cloned        | 1         |
| An install made from `main` goes to an older version and its database breaks | the update asks `git merge-base --is-ancestor HEAD vX.Y.Z` first                      | 2         |
| A version reaches production without notes                                   | `infra/release/notes.sh` runs before `deploy.sh` and fails without the section        | 4         |
| A Release announces a version that cannot be pulled                          | `release` needs `images`                                                              | 5         |
| An operator updates over a breaking change without seeing it                 | `superbaileys.sh update` shows them and stops, before anything changes, until `--yes` | 7         |

## Shape

1. `CHANGELOG.md` (new, root): `## vX.Y.Z` per version, newest first, with any of `### Breaking changes`, `### Added`,
   `### Changed`, `### Fixed`. The next version is `## Unreleased: vX.Y.Z`; the pull request that prepares
   the version removes `Unreleased: `, so notes that nobody finished cannot go out.
2. `infra/release/notes.sh` (new): prints the body of the Release from that section, headings one level up, and a link that
   compares with the version before. Fails on a missing or empty section and on another heading. `ci.yml` runs it before
   the deploy and in `release`, which sends it in place of `generate_release_notes`.
3. Who writes: the pull request template asks for release notes and breaking changes. Features do not touch
   `CHANGELOG.md`: many run at once and would conflict. Whoever prepares the version collects them.
4. Images: `CHANGELOG.md` travels at `/install`; `update` reads the breaking changes of the versions after the current one.
   It replaces the section "Versions that need something from you" of the guide.
5. Compiled installs: build argument `APP_VERSION`, last in each stage of the `Dockerfile` (no cached layer depends on it,
   AD-085), filled with `git describe --tags`. Coolify still sets it at run time.
6. Contract with the notice of new versions in the panel, another thread: one Release per `vX.Y.Z`, never draft or
   prerelease; candidates get none; the exact line `## Breaking changes` only when there are some; how to update is
   `docs/self-hosting.md#update`.

## Criteria

1. `docs/self-hosting.md` has two ways, published images and compiling a version; both end on an exact `vX.Y.Z`. `main` is
   named as development code.
2. `docs/self-hosting.md#update` covers both ways, with a backup before, and says what an install made from `main` does.
3. A compiled version shows `vX.Y.Z` in Settings and `/health`; without the argument it is as before.
4. A version tag without its own section in `CHANGELOG.md` deploys nothing.
5. The Release has the notes of the section and exists only after the images are published. A rerun changes nothing.
6. Every section of `CHANGELOG.md` passes `notes.sh` in `pnpm ci:check`.
7. `update` over breaking changes prints them and stops with nothing changed; with `--yes` it goes on; without breaking
   changes nothing is asked.
8. `CHANGELOG.md` has the draft of v0.1.0, from the pull requests merged since v1.0.0.

## Side effects

| Item      | Applies? | Where                                                                           |
| --------- | -------- | ------------------------------------------------------------------------------- |
| Env var   | yes      | `APP_VERSION` as a build argument; root compose, generated compose unchanged; 3 |
| Deploy    | yes      | job order of a version; `main` deploys as before; 4, 5                          |
| Docs      | yes      | self-hosting, install guide, architecture, CONTRIBUTING, AGENTS, README; 1, 2   |
| Decisions | yes      | new AD, amends AD-085 and AD-103                                                |
| Others    | no       | no route, table, queue, screen, contact data or WhatsApp change                 |

## Out of scope

Tagging or publishing v1.1.0, which waits for the owner; the notice in the panel and the beta notice of the README, in other threads; a Release for v1.0.0. Whether the
token of `release` may create a Release (403 in v1.0.0) is still proven only by the next tag.

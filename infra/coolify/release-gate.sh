#!/usr/bin/env bash
# Decides whether a version tag may go to production (AD-085), before deploy.sh queues anything.
# Passes only for a stable `vX.Y.Z` whose commit is on main and that is the highest version: rerunning
# an old version would put old code on a newer database schema.
# Env: TAG (v1.2.3), EXPECTED_SHA (the commit the run tested). Needs the full history of main.
set -euo pipefail

fail() { echo "::error::$1, so nothing was deployed"; exit 1; }

version='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
[[ "${TAG:-}" =~ $version ]] || fail "'${TAG:-}' is not a version like v1.2.3"
[[ "${EXPECTED_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || fail "EXPECTED_SHA is not a commit sha"

git fetch -q origin +refs/heads/main:refs/remotes/origin/main || fail "cannot read main from origin"
git merge-base --is-ancestor "$EXPECTED_SHA" refs/remotes/origin/main ||
  fail "$TAG is not on main: merge it through a pull request first"

refs=$(git ls-remote --tags --refs origin) || fail "cannot read the tags from origin"
highest=$(awk '{sub("refs/tags/", "", $2); print $2}' <<<"$refs" | grep -E "$version" | sort -V | tail -n 1 || true)
[ "$highest" = "$TAG" ] || fail "$TAG is not the highest version (${highest:-none found}); publish a new version instead"
echo "$TAG may go to production"

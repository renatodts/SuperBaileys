#!/usr/bin/env bash
# Prints the channels that VERSION moves, one per line (AD-099). Reads every tag name of the repository from
# stdin, and the versions the channels hold now, whose tags may be gone. `stable` follows the highest version; `next` the highest of versions and release candidates, where
# v1.3.0-rc.2 comes before v1.3.0. A rerun of an older version moves nothing, so a channel never goes back.
set -euo pipefail
: "${VERSION:?}"
n='(0|[1-9][0-9]*)'
# A version sorts after its own candidates once it ends in something greater than "rc".
names=$(grep -E "^v$n\.$n\.$n(-rc\.$n)?$" | sed -E 's/^([^-]+)$/\1-z/' | sort -V)
mine=$VERSION
[[ "$VERSION" == *-* ]] || mine="$VERSION-z"
grep -qxF -- "$mine" <<< "$names" || { echo "::error::$VERSION is not a version tag of the repository" >&2; exit 1; }
if [ "$(grep -e '-z$' <<< "$names" | tail -n 1)" = "$mine" ]; then echo stable; fi
if [ "$(tail -n 1 <<< "$names")" = "$mine" ]; then echo next; fi

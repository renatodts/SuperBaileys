#!/usr/bin/env bash
# Prints the version that installs update from (AD-147): the highest vX.Y.Z below VERSION whose images are
# published, or the highest of all without VERSION. Reads every tag name of the repository from stdin. A version
# that was tagged and never came out has no images and is passed over; a registry that does not answer is an error.
# Env: PREFIX (as in build.sh), VERSION (v1.2.3 or v1.2.3-rc.1).
set -euo pipefail
: "${PREFIX:?}"
n='(0|[1-9][0-9]*)'
below=${VERSION:-}
below=${below%%-*}
versions=$(grep -E "^v$n\.$n\.$n$" | sort -rV || true)
for version in $versions; do
  # sort -V puts the lower one first
  if [ -n "$below" ] && { [ "$version" = "$below" ] || [ "$(printf '%s\n' "$version" "$below" | sort -V | head -n 1)" != "$version" ]; }; then continue; fi
  there=yes
  for app in worker wa-gateway web api; do
    if ! out=$(docker buildx imagetools inspect "$PREFIX$app:$version" 2>&1); then
      grep -qiE '(: not found|manifest unknown|name unknown)' <<< "$out" ||
        { echo "::error::cannot read $PREFIX$app:$version from the registry: $out" >&2; exit 1; }
      there=no
      break
    fi
  done
  if [ "$there" = yes ]; then echo "$version"; exit 0; fi
  echo "$version has no published images, so nobody updates from it" >&2
done
echo "::error::no published version to update from" >&2
exit 1

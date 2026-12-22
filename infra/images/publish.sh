#!/usr/bin/env bash
# Pushes the images that build.sh made and smoke.sh installed, then moves the channels (AD-103). Docker must
# be signed in to the registry. A version keeps its images for good: an image that is already there is not
# pushed again, and one from another commit is an error. The channels move only when all four are there, the
# api last: an install looks a channel up on the api and then asks for that exact version.
# Env: VERSION (the tag), PREFIX (as in build.sh), SHA (the commit this run tested).
set -euo pipefail
: "${VERSION:?}" "${PREFIX:?}" "${SHA:?}"
here=$(cd "$(dirname "$0")" && pwd)
fail() { echo "::error::$1"; exit 1; }

git fetch -q origin +refs/heads/main:refs/remotes/origin/main || fail "cannot read main from origin, so nothing was published"
git merge-base --is-ancestor "$SHA" refs/remotes/origin/main ||
  fail "$VERSION is not on main, so nothing was published: merge it through a pull request first"
refs=$(git ls-remote --tags origin) || fail "cannot read the tags from origin, so nothing was published"
# an annotated tag has its own object: `^{}` is the commit it points to
commit=$(awk -v r="refs/tags/$VERSION" '$2 == r "^{}" {c = $1} $2 == r {h = $1} END {print (c != "" ? c : h)}' <<< "$refs")
[ "$commit" = "$SHA" ] || fail "the tag $VERSION points at ${commit:-nothing}, not at the tested $SHA, so nothing was published"

# Prints a label of an image, or nothing when the registry says that there is no such image. Any other answer
# is an error: taken for "not there", it would let a published version be overwritten.
label() {
  local out
  if out=$(docker buildx imagetools inspect "$1" --format "{{index .Image.Config.Labels \"org.opencontainers.image.$2\"}}" 2>&1); then
    echo "${out:-unknown}"
  elif ! grep -qiE '(: not found|manifest unknown|name unknown)' <<< "$out"; then
    echo "::error::cannot read $1 from the registry: $out" >&2
    return 1
  fi
}

held=""
for channel in stable next; do
  held+=$(label "${PREFIX}api:$channel" version)$'\n'
done
names=$(awk '{sub("refs/tags/", "", $2); print $2}' <<< "$refs")
channels=$(VERSION=$VERSION "$here/channels.sh" <<< "$names"$'\n'"$held")

apps=(worker wa-gateway web api)
missing=()
for app in "${apps[@]}"; do
  there=$(label "$PREFIX$app:$VERSION" revision)
  [ -n "$there" ] || { missing+=("$app"); continue; }
  [ "$there" = "$SHA" ] || fail "$PREFIX$app:$VERSION exists already, from the commit $there: publish a new version instead"
  echo "$PREFIX$app:$VERSION is there already"
done
for app in "${missing[@]}"; do docker push -q "$PREFIX$app:$VERSION"; done
for channel in $channels; do
  for app in "${apps[@]}"; do
    docker buildx imagetools create --progress quiet -t "$PREFIX$app:$channel" "$PREFIX$app:$VERSION"
  done
  echo "$channel is $VERSION now"
done

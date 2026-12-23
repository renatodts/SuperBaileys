#!/usr/bin/env bash
# Prints the text of the GitHub Release of a version, from its section of CHANGELOG.md (AD-129):
#   infra/release/notes.sh v1.2.3 [file]
# Fails when the version has no section of its own, or one that is empty or has an unknown heading. A section still
# called "Unreleased: v1.2.3" does not count. Installs look for the line "## Breaking changes" in the text:
# never change it. Env, optional: SOURCE (address of the repository, for the link that compares versions).
set -euo pipefail
version=${1:?name a version, like v1.2.3}
file=${2:-$(dirname "$0")/../../CHANGELOG.md}
fail() { echo "::error::$1" >&2; exit 1; }

[[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "'$version' is not a version like v1.2.3"
[ -f "$file" ] || fail "there is no $file"
[ "$(grep -cxF "## $version" "$file")" = 1 ] || fail "CHANGELOG.md needs one section \"## $version\""

section=$(awk -v title="## $version" '/^## / { on = ($0 == title); next } on' "$file")
# Each heading must be a known one, once, with a list under it; nothing stands before the first heading but text.
problem=$(awk '
  function close_heading() { if (heading != "" && !items) print "\"" heading "\" has nothing under it" }
  /^#/ {
    close_heading()
    heading = $0; items = 0
    if ($0 !~ /^### (Breaking changes|Added|Changed|Fixed)$/) print "unknown heading \"" $0 "\""
    if (seen[$0]++) print "\"" $0 "\" is there twice"
    next
  }
  /^- / { items++; all++ }
  END { close_heading(); if (!all) print "it lists no change" }' <<< "$section" | head -n 1)
[ -z "$problem" ] || fail "the section $version of CHANGELOG.md: $problem"

# The headings go up one level, and the blank lines around the section go away.
sed 's/^### /## /' <<< "$section" | awk 'NF { for (; blank > 0; blank--) print ""; print; started = 1; next } started { blank++ }'
before=$(awk -v title="## $version" 'found && /^## v[0-9]/ { print $2; exit } $0 == title { found = 1 }' "$file")
if [ -n "${SOURCE:-}" ] && [ -n "$before" ]; then
  printf '\n[Every change since %s](%s/compare/%s...%s)\n' "$before" "$SOURCE" "$before" "$version"
fi

#!/usr/bin/env bash
# Deploy on Coolify (AD-030), run by the ci workflow after verify and e2e pass: a push to main goes
# to the dev apps, a version tag to the production apps (AD-085). The caller chooses the apps.
# 1. api first: it applies the migrations, and the other apps expect the new schema.
# 2. then web, worker and wa-gateway together.
# Each Coolify application does its own rolling update (new container healthy before the old one
# stops); the worker stops first instead, so its inbox jobs never run twice in parallel (AD-013).
# The infra stack (Postgres, Redis, S3) is never deployed from here.
# Env: DEVOPS_URL, DEVOPS_TOKEN (Coolify API token: read, deploy, and write to pin the commit),
# API_APP (uuid), OTHER_APPS (comma-separated uuids), EXPECTED_SHA (optional, the commit the CI run
# tested; AD-040), EXPECTED_REF (the ref that must still hold it, default refs/heads/main),
# APP_VERSION (optional, the version the apps show).
#
# A version (EXPECTED_REF is a tag, AD-085) is strict: nothing but the tested commit may reach
# production, and a run that did not deploy all four apps never ends green. So the pin is required
# (no fallback), and a moved tag, a skipped deployment or an unreadable one is an error. Only a
# complete deploy writes `deployed=true` to GITHUB_OUTPUT.
#
# Commit pinning (AD-049): Coolify builds an app's `git_commit_sha`, or the head of its branch when
# that is HEAD. With EXPECTED_SHA set, the script sets `git_commit_sha` to it on the api right before
# queueing the api, and on the other apps only after the api deployment finished at that commit, so
# every app builds exactly the tested commit. The apps stay pinned: a Redeploy in Coolify rebuilds
# the last tested commit. Without the token's write ability it falls back to the AD-040 path while
# every app is still on HEAD, and fails when an app is pinned (a deploy would rebuild the old pin).
# Logs carry only uuids, HTTP codes and commits, never a response body or the token (AD-006).
set -euo pipefail

base="${DEVOPS_URL%/}/api/v1"
auth=(-H "Authorization: Bearer $DEVOPS_TOKEN")
ref="${EXPECTED_REF:-refs/heads/main}"
strict=no
case "$ref" in refs/tags/*) strict=yes ;; esac
mode=plain # plain: EXPECTED_SHA unset; pinned: commit pinned; fallback: AD-040 checks only
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# Queues the deploy of the given comma-separated uuids; prints one deployment uuid per line.
# Fails unless every uuid got a deployment.
queue() {
  local out ids want
  out=$(curl --fail-with-body -sS -X POST "$base/deploy" "${auth[@]}" \
    -H 'Content-Type: application/json' \
    -d "{\"uuid\":\"$1\",\"force\":false,\"cancel_previous\":\"queued\"}")
  ids=$(jq -r '.deployments[] | (.deployment_uuid // empty)' <<<"$out")
  want=$(tr ',' '\n' <<<"$1" | grep -c .)
  if [ "$(grep -c . <<<"$ids" || true)" != "$want" ]; then
    echo "::error::Coolify did not queue every app: $(jq -c '[.deployments[] | {resource_uuid, message}]' <<<"$out")" >&2
    return 1
  fi
  echo "$ids"
}

# Sets the app's git_commit_sha to EXPECTED_SHA. Prints the HTTP code (000 on a network error).
pin() {
  local code
  code=$(curl -sS -o "$tmp/pin-$1.json" -w '%{http_code}' -X PATCH "$base/applications/$1" "${auth[@]}" \
    -H 'Content-Type: application/json' \
    -d "{\"git_commit_sha\":\"$EXPECTED_SHA\"}" 2>/dev/null || true)
  echo "${code:-000}"
}

# Sets the version each given app shows (`/health`, Admin). Runtime only: a build variable would
# invalidate every image layer. `bulk` creates the variable when it is missing. Never fatal.
set_version() {
  [ -n "${APP_VERSION:-}" ] || return 0
  if ! [[ "$APP_VERSION" =~ ^[A-Za-z0-9.-]+$ ]]; then
    echo "::warning::APP_VERSION has unexpected characters, so the version the apps show may be stale"
    return 0
  fi
  local uuid code
  for uuid in $(tr ',' ' ' <<<"$1"); do
    code=$(curl -sS -o "$tmp/env-$uuid.json" -w '%{http_code}' -X PATCH "$base/applications/$uuid/envs/bulk" "${auth[@]}" \
      -H 'Content-Type: application/json' \
      -d "{\"data\":[{\"key\":\"APP_VERSION\",\"value\":\"$APP_VERSION\",\"is_literal\":true,\"is_runtime\":true,\"is_buildtime\":false}]}" 2>/dev/null || true)
    case "$code" in
      2??) ;;
      *) echo "::warning::setting APP_VERSION on $uuid answered HTTP ${code:-000}, so the version it shows may be stale" ;;
    esac
  done
}

# Prints the app's git_commit_sha; fails when it cannot be read.
pinned_commit() {
  local code
  code=$(curl -sS -o "$tmp/app-$1.json" -w '%{http_code}' "$base/applications/$1" "${auth[@]}" 2>/dev/null || true)
  [ "${code:-000}" = 200 ] || { echo "HTTP ${code:-000}"; return 1; }
  jq -r '.git_commit_sha // ""' "$tmp/app-$1.json" 2>/dev/null || { echo "unreadable answer"; return 1; }
}

# Waits for one deployment. Returns 0 finished, 1 failed or timed out, 2 when the token cannot read.
# Pinned mode: a finished deployment whose commit is not EXPECTED_SHA counts as failed.
wait_for() {
  local id=$1 status code commit
  local file="$tmp/deployment-$id.json"
  for _ in $(seq 1 180); do
    rm -f "$file"
    code=$(curl -sS -o "$file" -w '%{http_code}' "$base/deployments/$id" "${auth[@]}" || echo 000)
    case "$code" in
      401 | 403) return 2 ;;
      404) echo "::error::deployment $id not found"; return 1 ;;
      200) status=$(jq -r '.status // empty' "$file" 2>/dev/null || true) ;;
      *) status="" ;; # network error or 5xx: ask again
    esac
    case "$status" in
      finished)
        if [ "$mode" = pinned ]; then
          commit=$(jq -r '.commit // empty' "$file" 2>/dev/null || true)
          if [ "$commit" != "$EXPECTED_SHA" ]; then
            echo "::error::deployment $id built ${commit:-an unknown commit}, not $EXPECTED_SHA"
            return 1
          fi
        fi
        echo "deployment $id finished"
        return 0
        ;;
      skipped)
        if [ "$strict" = yes ]; then
          echo "::error::deployment $id was skipped, so this version is not fully deployed"
          return 1
        fi
        echo "::notice::deployment $id was skipped (a newer one replaces it)"
        return 0
        ;;
      failed | cancelled*) echo "::error::deployment $id ended as $status"; return 1 ;;
    esac
    sleep 10
  done
  echo "::error::deployment $id still running after 30 minutes"
  return 1
}

# A tag is read the same way, and one that moved or vanished is an error (AD-085).
# Coolify builds whatever `main` points at when it clones, unless the app is pinned. With
# EXPECTED_SHA set, deploy only while `main` is still the commit this run tested: when it has moved
# on, stop (the newer run deploys its own commit, gated on its own tests); when the check itself
# fails, fail without queueing anything (AD-040). Exits the script itself.
still_tested_commit() {
  [ -n "${EXPECTED_SHA:-}" ] || return 0
  local out err head name=main
  [ "$strict" = no ] || name="tag ${ref#refs/tags/}"
  err=$(mktemp)
  # stdout only: git may print warnings (a renamed repository's redirect) on stderr on success.
  if ! out=$(git ls-remote origin "$ref" "$ref^{}" 2>"$err"); then
    echo "::error::cannot read $name from origin, so nothing was deployed: $(cat "$err")"
    rm -f "$err"
    exit 1
  fi
  rm -f "$err"
  # an annotated tag has its own object: `^{}` is the commit it points to
  head=$(awk -v r="$ref" '$2 == r "^{}" {c = $1} $2 == r {h = $1} END {print (c != "" ? c : h)}' <<<"$out")
  if [ -z "$head" ]; then
    echo "::error::origin has no $([ "$strict" = yes ] && echo "$name" || echo 'main branch'), so nothing was deployed"
    exit 1
  fi
  if ! [[ "$head" =~ ^[0-9a-f]{40}$ ]]; then
    echo "::error::origin answered no commit for $name, so nothing was deployed"
    exit 1
  fi
  if [ "$head" != "$EXPECTED_SHA" ]; then
    if [ "$strict" = yes ]; then
      echo "::error::$name points at $head, not at the tested $EXPECTED_SHA, so nothing was deployed"
      exit 1
    fi
    echo "::notice::main moved past $EXPECTED_SHA (now $head); the newer run deploys it"
    exit 0
  fi
}

# Pins the api, or chooses the fallback when the token cannot write (AD-049). Sets `mode`.
pin_api() {
  if ! [[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]]; then
    echo "::error::EXPECTED_SHA is not a commit sha, so nothing was deployed"
    exit 1
  fi
  local code uuid value
  code=$(pin "$API_APP")
  case "$code" in
    2??) mode=pinned; echo "pinned $API_APP to $EXPECTED_SHA" ;;
    401 | 403)
      if [ "$strict" = yes ]; then
        echo "::error::DEVOPS_TOKEN cannot write apps, so a version cannot be pinned and nothing was deployed; give the token the write permission"
        exit 1
      fi
      for uuid in $API_APP $(tr ',' ' ' <<<"$OTHER_APPS"); do
        if ! value=$(pinned_commit "$uuid"); then
          echo "::error::cannot read the Git Commit SHA of $uuid ($value) and DEVOPS_TOKEN cannot write apps, so nothing was deployed"
          exit 1
        fi
        if [ -n "$value" ] && [ "$value" != HEAD ]; then
          echo "::error::$uuid is pinned to $value but DEVOPS_TOKEN cannot write apps, so a deploy would rebuild it; give the token the write permission or set Git Commit SHA back to HEAD"
          exit 1
        fi
      done
      mode=fallback
      echo "::warning::DEVOPS_TOKEN cannot write apps, so Coolify builds the head of main; give the token the write permission"
      ;;
    *)
      echo "::error::pinning $API_APP answered HTTP $code, so nothing was deployed"
      exit 1
      ;;
  esac
}

# Pins web, worker and wa-gateway after the api finished at EXPECTED_SHA; any failure stops the run
# before they are queued (an app pinned before the failure holds the commit the api already runs).
pin_others() {
  local uuid code
  for uuid in $(tr ',' ' ' <<<"$OTHER_APPS"); do
    code=$(pin "$uuid")
    case "$code" in
      2??) echo "pinned $uuid to $EXPECTED_SHA" ;;
      *)
        echo "::error::pinning $uuid answered HTTP $code, so web, worker and wa-gateway were not deployed"
        exit 1
        ;;
    esac
  done
}

if [ "$strict" = yes ] && [ -z "${EXPECTED_SHA:-}" ]; then
  echo "::error::a version deploy needs EXPECTED_SHA, so nothing was deployed"
  exit 1
fi
still_tested_commit
[ -z "${EXPECTED_SHA:-}" ] || pin_api
set_version "$API_APP"
api_ids=$(queue "$API_APP")
for id in $api_ids; do
  rc=0
  wait_for "$id" || rc=$?
  if [ "$rc" = 2 ]; then
    if [ "$mode" = pinned ]; then
      echo "::error::DEVOPS_TOKEN cannot read deployments, so the api's commit cannot be checked and the other apps were not pinned or deployed. Give the token the read permission."
      exit 1
    fi
    echo "::warning::DEVOPS_TOKEN cannot read deployments, so the other apps deploy without waiting for the api. Give the token the read permission."
    break
  fi
  [ "$rc" = 0 ] || exit 1
done

if [ "$mode" = pinned ]; then
  pin_others # no second look at main: the other apps build the api's commit (AD-049)
else
  still_tested_commit
fi
set_version "$OTHER_APPS"
other_ids=$(queue "$OTHER_APPS")
failed=0
for id in $other_ids; do
  rc=0
  wait_for "$id" || rc=$?
  if [ "$rc" = 2 ]; then
    if [ "$strict" = yes ]; then
      echo "::error::DEVOPS_TOKEN cannot read deployments, so this version cannot be confirmed"
      failed=1
      break
    fi
    echo "::notice::deployments queued; follow them in Coolify"
    break
  fi
  [ "$rc" = 0 ] || failed=1
done
if [ "$failed" = 0 ] && [ "$strict" = yes ] && [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "deployed=true" >> "$GITHUB_OUTPUT"
fi
exit "$failed"

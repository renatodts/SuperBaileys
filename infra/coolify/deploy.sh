#!/usr/bin/env bash
# Production deploy on Coolify (AD-030), run by the ci workflow after verify passes on main.
# 1. api first: it applies the migrations, and the other apps expect the new schema.
# 2. then web, worker and wa-gateway together.
# Each Coolify application does its own rolling update (new container healthy before the old one
# stops); the worker stops first instead, so its inbox jobs never run twice in parallel (AD-013).
# The infra stack (Postgres, Redis, S3) is never deployed from here.
# Env: DEVOPS_URL, DEVOPS_TOKEN (Coolify API token: deploy, plus read to follow the deployments),
# API_APP (uuid), OTHER_APPS (comma-separated uuids), EXPECTED_SHA (optional, the commit the CI run
# tested; AD-040).
set -euo pipefail

base="${DEVOPS_URL%/}/api/v1"
auth=(-H "Authorization: Bearer $DEVOPS_TOKEN")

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

# Waits for one deployment. Returns 0 finished, 1 failed or timed out, 2 when the token cannot read.
wait_for() {
  local id=$1 status code
  local file="/tmp/deployment-$id.json"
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
      finished) echo "deployment $id finished"; return 0 ;;
      skipped) echo "::notice::deployment $id was skipped (a newer one replaces it)"; return 0 ;;
      failed | cancelled*) echo "::error::deployment $id ended as $status"; return 1 ;;
    esac
    sleep 10
  done
  echo "::error::deployment $id still running after 30 minutes"
  return 1
}

# Coolify builds whatever `main` points at when it clones, not a given commit. With EXPECTED_SHA
# set, deploy only while `main` is still the commit this run tested: when it has moved on, stop
# (the newer run deploys its own commit, gated on its own tests); when the check itself fails,
# fail without queueing anything (AD-040). Exits the script itself.
still_tested_commit() {
  [ -n "${EXPECTED_SHA:-}" ] || return 0
  local out err head
  err=$(mktemp)
  # stdout only: git may print warnings (a renamed repository's redirect) on stderr on success.
  if ! out=$(git ls-remote origin refs/heads/main 2>"$err"); then
    echo "::error::cannot read main from origin, so nothing was deployed: $(cat "$err")"
    rm -f "$err"
    exit 1
  fi
  rm -f "$err"
  head=$(awk '$2 == "refs/heads/main" {print $1; exit}' <<<"$out")
  if [ -z "$head" ]; then
    echo "::error::origin has no main branch, so nothing was deployed"
    exit 1
  fi
  if ! [[ "$head" =~ ^[0-9a-f]{40}$ ]]; then
    echo "::error::origin answered no commit for main, so nothing was deployed"
    exit 1
  fi
  if [ "$head" != "$EXPECTED_SHA" ]; then
    echo "::notice::main moved past $EXPECTED_SHA (now $head); the newer run deploys it"
    exit 0
  fi
}

still_tested_commit
api_ids=$(queue "$API_APP")
for id in $api_ids; do
  rc=0
  wait_for "$id" || rc=$?
  if [ "$rc" = 2 ]; then
    echo "::warning::DEVOPS_TOKEN cannot read deployments, so the other apps deploy without waiting for the api. Give the token the read permission."
    break
  fi
  [ "$rc" = 0 ] || exit 1
done

still_tested_commit
other_ids=$(queue "$OTHER_APPS")
failed=0
for id in $other_ids; do
  rc=0
  wait_for "$id" || rc=$?
  if [ "$rc" = 2 ]; then echo "::notice::deployments queued; follow them in Coolify"; break; fi
  [ "$rc" = 0 ] || failed=1
done
exit "$failed"

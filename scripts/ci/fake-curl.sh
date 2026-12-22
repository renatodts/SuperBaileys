#!/usr/bin/env bash
# A fake Coolify for the deploy.sh tests (scripts/ci/ci.test.ts), installed as `curl` on the PATH.
# Records each call in $CALLS and keeps the apps' git_commit_sha under $STATE/pin-<uuid>.
#   POST   .../deploy                 one deployment `d-<uuid>` per uuid; ON_DEPLOY runs after the first
#   PATCH  .../applications/<uuid>    answers PATCH_CODE_<uuid> or PATCH_CODE (default 200); on 2xx stores the pin
#   PATCH  .../applications/<uuid>/envs/bulk  answers ENV_CODE_<uuid> or ENV_CODE (default 201); stores version-<uuid>
#   GET    .../applications/<uuid>    git_commit_sha: the stored pin, else INITIAL_PIN_<uuid>, else HEAD
#   GET    .../deployments/d-<uuid>   DEPLOYMENT_READ_CODE (default 200), status DEPLOY_STATUS_<uuid> or
#                                     finished, commit DEPLOYED_COMMIT_<uuid>, else the pin, else MAIN_HEAD
echo "$*" >> "$CALLS"
out=""; body=""; method=GET; url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift ;;
    -d) body="$2"; method=${method/GET/POST}; shift ;;
    -X) method="$2"; shift ;;
    -H | -w) shift ;;
    -*) ;;
    *) url="$1" ;;
  esac
  shift
done
var() { local name="$1_$2"; printf '%s' "${!name:-${3:-}}"; }
pin_of() {
  if [ -f "$STATE/pin-$1" ]; then cat "$STATE/pin-$1"; else var INITIAL_PIN "$1" HEAD; fi
}

case "$method $url" in
  "POST "*/deploy)
    uuids=$(sed -E 's/.*"uuid":"([^"]*)".*/\1/' <<<"$body")
    printf '{"deployments":['
    first=1
    for u in $(tr ',' ' ' <<<"$uuids"); do
      [ $first = 1 ] || printf ','
      first=0
      printf '{"deployment_uuid":"d-%s","resource_uuid":"%s"}' "$u" "$u"
    done
    printf ']}'
    if [ -n "${ON_DEPLOY:-}" ] && [ ! -f "$CALLS.hooked" ]; then touch "$CALLS.hooked"; bash -c "$ON_DEPLOY"; fi
    exit 0
    ;;
  "PATCH "*/applications/*/envs/bulk)
    u=${url%/envs/bulk}
    u=${u##*/}
    code=$(var ENV_CODE "$u" "${ENV_CODE:-201}")
    if [[ "$code" == 2?? ]]; then
      sed -E 's/.*"value":"([^"]*)".*/\1/' <<<"$body" > "$STATE/version-$u"
    fi
    echo '[]' > "$out"
    printf '%s' "$code"
    ;;
  "PATCH "*/applications/*)
    u=${url##*/}
    code=$(var PATCH_CODE "$u" "${PATCH_CODE:-200}")
    if [[ "$code" == 2?? ]]; then
      sed -E 's/.*"git_commit_sha":"([^"]*)".*/\1/' <<<"$body" > "$STATE/pin-$u"
    fi
    echo '{}' > "$out"
    printf '%s' "$code"
    ;;
  "GET "*/applications/*)
    u=${url##*/}
    printf '{"uuid":"%s","git_commit_sha":"%s"}' "$u" "$(pin_of "$u")" > "$out"
    printf 200
    ;;
  "GET "*/deployments/*)
    d=${url##*/}
    u=${d#d-}
    code=${DEPLOYMENT_READ_CODE:-200}
    pin=$(pin_of "$u")
    [ "$pin" != HEAD ] || pin=${MAIN_HEAD:-}
    commit=$(var DEPLOYED_COMMIT "$u" "$pin")
    printf '{"status":"%s","commit":"%s"}' "$(var DEPLOY_STATUS "$u" finished)" "$commit" > "$out"
    printf '%s' "$code"
    ;;
  *)
    echo "fake curl: unexpected $method $url" >&2
    exit 7
    ;;
esac

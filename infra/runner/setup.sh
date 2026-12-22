#!/usr/bin/env bash
# Creates or repairs the runners of this repository on a Linux PC and connects them to GitHub. Runs on a
# computer with a `gh` login that administers the repository and SSH access to the PC, whose sudo password
# it asks for. A job that is running fails. See docs/self-hosted-runner.md.
# usage: setup.sh [ssh host]
set -euo pipefail
host=${1:-home-server}
repo=renatodts/SuperBaileys
here=$(cd "$(dirname "$0")" && pwd)
[ "$(gh api "repos/$repo" --jq .private)" = true ] ||
  { echo "$repo is not private: a pull request of anyone would run on $host. Nothing was done." >&2; exit 1; }

dir=$(ssh "$host" 'mktemp -d')
trap 'ssh "$host" "rm -rf $dir"' EXIT
scp -q "$here"/{host.sh,compose.yaml,Dockerfile,docker.Dockerfile,clean-docker.sh,deploy-guard.sh} "$host:$dir/"
# The registration token lasts one hour. It goes through stdin into a private file, is never printed, and
# the folder is deleted at the end.
gh api -X POST "repos/$repo/actions/runners/registration-token" --jq .token |
  ssh "$host" "umask 077; cat > $dir/token"
ssh -t "$host" "sudo bash $dir/host.sh $repo"

for name in sb-ci sb-ci-2 sb-ci-3 sb-deploy; do
  for _ in $(seq 60); do
    status=$(gh api "repos/$repo/actions/runners" --jq ".runners[] | select(.name == \"$name\") | .status")
    [ "$status" = online ] && break
    sleep 1
  done
  [ "$status" = online ] || { echo "$name is registered but not online" >&2; exit 1; }
  echo "$name online"
done

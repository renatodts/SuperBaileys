#!/usr/bin/env bash
# Runs on the Mac, once, with a `gh` login that administers the repository: registers both machines for
# this repository only, starts them as services and makes OrbStack open at login.
# The registration token lasts one hour and is never printed. See docs/self-hosted-runner.md.
set -euo pipefail
repo=${1:-renatodts/SuperBaileys}
token=$(gh api -X POST "repos/$repo/actions/runners/registration-token" --jq .token)
for role in ci deploy; do
  machine=sb-$role
  # The token goes through stdin, so it is not in the process list of the Mac.
  printf '%s\n' "$token" | orb -m "$machine" -u runner bash -c '
    set -euo pipefail
    read -r token
    cd ~/actions-runner
    [ -f .runner ] || ./config.sh --unattended --replace --url "https://github.com/$1" --token "$token" \
      --name "$2" --labels "$2" --work _work' _ "$repo" "$machine"
  orb -m "$machine" -u root bash -c '
    cd /home/runner/actions-runner
    [ -f .service ] || ./svc.sh install runner
    ./svc.sh start' > /dev/null
  echo "$machine registered and running"
done
orb config set app.start_at_login true
echo "done"

#!/usr/bin/env bash
# Runs on the Mac, once, with a `gh` login that administers the repository: registers both machines for
# this repository only, starts them as services and makes OrbStack open at login.
# The registration token lasts one hour and is never printed. See docs/self-hosted-runner.md.
set -euo pipefail
repo=${1:-renatodts/SuperBaileys}
token=$(gh api -X POST "repos/$repo/actions/runners/registration-token" --jq .token)
for role in ci deploy; do
  machine=sb-$role
  # GitHub forgets a runner that was offline for 14 days: clear the old registration, or it never connects.
  known=$(gh api "repos/$repo/actions/runners" --jq ".runners[] | select(.name == \"$machine\") | .name")
  if [ -z "$known" ]; then
    orb -m "$machine" -u root bash -c '
      cd /home/runner/actions-runner
      [ ! -f .service ] || { ./svc.sh stop; ./svc.sh uninstall; }
      rm -f .runner .credentials .credentials_rsaparams' > /dev/null
  fi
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
    # Out of memory kills one process of a job, not the runner; a runner that stops comes back.
    unit=$(cat .service)
    mkdir -p "/etc/systemd/system/$unit.d"
    printf "[Service]\nOOMPolicy=continue\nRestart=always\nRestartSec=5\n" > "/etc/systemd/system/$unit.d/10-stay-up.conf"
    systemctl daemon-reload
    ./svc.sh stop
    ./svc.sh start' > /dev/null
  for _ in $(seq 30); do
    status=$(gh api "repos/$repo/actions/runners" --jq ".runners[] | select(.name == \"$machine\") | .status")
    [ "$status" = online ] && break
    sleep 1
  done
  [ "$status" = online ] || { echo "$machine is registered but not online" >&2; exit 1; }
  echo "$machine registered and online"
done
orb config set app.start_at_login true
echo "done"

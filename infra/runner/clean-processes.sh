#!/usr/bin/env bash
# At the start of a job on the self-hosted runner: ends what an earlier job left running. GitHub's runner
# only finds the processes that still have its variable RUNNER_TRACKING_ID, and a cancelled job can leave
# others, which hold the memory of every job after it. Everything of this job descends from the same child
# of the container's first process as this script; any other child of it is a leftover, or gets there when
# its parent ends. Only inside the runner's container: elsewhere those are the owner's programs.
set -euo pipefail
[ "$(cat /proc/1/comm)" = docker-init ] || { echo "not in the runner's container: nothing to clean"; exit 0; }

parent() { awk '/^PPid:/ { print $2 }' "/proc/$1/status" 2> /dev/null || true; }
mine=$$
while up=$(parent "$mine"); [ "$up" != 1 ]; do
  [ "${up:-0}" != 0 ] || { echo "not started by a job: nothing was ended" >&2; exit 1; }
  mine=$up
done

for _ in 1 2 3 4 5; do
  found=
  for dir in /proc/[0-9]*; do
    pid=${dir#/proc/}
    [ "$pid" != "$mine" ] && [ "$(parent "$pid")" = 1 ] || continue
    [ "$(awk '/^State:/ { print $2 }' "$dir/status" 2> /dev/null)" != Z ] || continue
    memory=$(awk '/^VmRSS:/ { print int($2 / 1024) }' "$dir/status" 2> /dev/null || true)
    name=$(cat "$dir/comm" 2> /dev/null || true)
    kill -KILL "$pid" 2> /dev/null || continue
    found=1
    # Not the arguments: they can hold a secret.
    echo "ended $name ($pid, ${memory:-0} MB), left by an earlier job"
  done
  [ -n "$found" ] || break
  sleep 0.5
done

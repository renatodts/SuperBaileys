#!/usr/bin/env bash
# Before each job. A GitHub machine is new for each job, this one is kept: a container left by a cancelled
# job holds its name and port, a volume its data. Tagged images and a week of build cache stay, for speed.
[ -n "${DOCKER_HOST:-}" ] || exit 0
docker ps -aq | xargs -r docker rm -fv > /dev/null
docker image prune -f > /dev/null
docker network prune -f > /dev/null
docker volume prune -af > /dev/null
docker builder prune -af --filter until=168h > /dev/null
[ "$(df --output=pcent ~ | tr -dc 0-9)" -lt 70 ] || docker system prune -af > /dev/null
exit 0

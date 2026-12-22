#!/usr/bin/env bash
# Runs as root on the PC, sent by setup.sh: builds, registers and starts the runners of compose.yaml with
# the PC's Docker, behind network rules of their own. Safe to run again. See docs/self-hosted-runner.md.
# usage: host.sh owner/repo
set -euo pipefail
repo=${1:?usage: host.sh owner/repo}
here=$(cd "$(dirname "$0")" && pwd)
dir=/opt/superbaileys-runners

docker compose version > /dev/null || { echo "Docker with Compose is missing" >&2; exit 1; }
command -v nft > /dev/null || DEBIAN_FRONTEND=noninteractive apt-get install -yq --no-remove nftables
# From here on nothing of an earlier installation runs. Its disk goes too: a job could have changed the
# runner's own files, which would then read the new registration token. This costs only caches.
systemctl stop superbaileys-runners 2> /dev/null || true
docker compose --file "$here/compose.yaml" down --volumes
install -d -m 755 "$dir" "$dir/disk"
! mountpoint -q "$dir/disk" || umount "$dir/disk"
# One file of a fixed size: a job that writes without end fills it, not the disk of the PC.
rm -f "$dir/disk.img"
truncate -s 60G "$dir/disk.img"
mkfs.ext4 -q "$dir/disk.img"
mount -o loop "$dir/disk.img" "$dir/disk"
mkdir "$dir"/disk/{ci-docker,ci-home,deploy-home}
install -m 644 "$here"/{compose.yaml,Dockerfile,docker.Dockerfile,clean-docker.sh,deploy-guard.sh} "$dir/"

# The runners reach the internet, not the PC, its networks (VPN too) or each other. The rules are outside
# the containers, where a job cannot change them, and in a table apart from Docker's.
cat > "$dir/network.nft" <<'RULES'
table inet superbaileys_runners
delete table inet superbaileys_runners
table inet superbaileys_runners {
  chain input {
    type filter hook input priority -10; policy accept;
    iifname != { "sb-ci", "sb-deploy" } accept
    ct state established,related accept
    reject
  }
  chain forward {
    type filter hook forward priority -10; policy accept;
    iifname != { "sb-ci", "sb-deploy" } accept
    ct state established,related accept
    ip daddr { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/3 } reject
    meta nfproto ipv6 reject
  }
}
RULES
cat > /etc/systemd/system/superbaileys-runners-network.service <<UNIT
[Unit]
Description=Network rules of the SuperBaileys runners
Before=docker.service
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$(command -v nft) -f $dir/network.nft
[Install]
WantedBy=multi-user.target
UNIT
# This unit starts the runners, not Docker: never without the rules above, and all of them again when one
# stops, because `ci` loses its network when `ci-docker` restarts alone.
cat > /etc/systemd/system/superbaileys-runners.service <<UNIT
[Unit]
Description=SuperBaileys runners
Requires=docker.service superbaileys-runners-network.service
After=docker.service superbaileys-runners-network.service
[Service]
WorkingDirectory=$dir
ExecStartPre=/bin/sh -c 'mountpoint -q $dir/disk || mount -o loop $dir/disk.img $dir/disk'
ExecStart=$(command -v docker) compose up --abort-on-container-exit
Restart=always
RestartSec=10
ExecStop=$(command -v docker) compose stop
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable -q superbaileys-runners-network superbaileys-runners
systemctl restart superbaileys-runners-network

cd "$dir"
docker compose build --pull ci ci-docker
# `ci` lives in the network of this one, so it comes first.
docker compose up --detach ci-docker
for service in ci deploy; do
  # Through stdin and the environment, so the token is not in a process list.
  docker compose run --rm -T --no-deps --entrypoint bash "$service" -c '
    set -euo pipefail
    read -r ACTIONS_RUNNER_INPUT_TOKEN
    export ACTIONS_RUNNER_INPUT_TOKEN
    ./config.sh --unattended --replace --url "https://github.com/$1" --name "$2" --labels "$2"
  ' _ "$repo" "sb-$service" < "$here/token"
done
docker compose down
systemctl start superbaileys-runners

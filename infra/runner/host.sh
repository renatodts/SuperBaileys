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
[ "$(nproc)" -ge 16 ] || { echo "compose.yaml gives the runners processors 0 to 15, this PC has fewer" >&2; exit 1; }
# From here on nothing of an earlier installation runs. Its disk goes too: a job could have changed the
# runner's own files, which would then read the new registration token. This costs only caches.
# The units by name too: stopping the target alone does not wait for them.
systemctl stop superbaileys-runners.target 'superbaileys-runner@*' 2> /dev/null || true
# The one unit of the first version, which had a single test runner.
systemctl disable --now superbaileys-runners.service 2> /dev/null || true
rm -f /etc/systemd/system/superbaileys-runners.service
systemctl reset-failed superbaileys-runners.service 2> /dev/null || true
docker compose --file "$here/compose.yaml" down --volumes
install -d -m 755 "$dir" "$dir/disk"
! mountpoint -q "$dir/disk" || umount "$dir/disk"
# One file of a fixed size: a job that writes without end fills it, not the disk of the PC.
rm -f "$dir/disk.img"
truncate -s 60G "$dir/disk.img"
mkfs.ext4 -q "$dir/disk.img"
mount -o loop "$dir/disk.img" "$dir/disk"
mkdir "$dir"/disk/{ci,ci-2,ci-3}-{docker,home} "$dir/disk/deploy-home"
install -m 644 "$here"/{compose.yaml,Dockerfile,docker.Dockerfile,clean-docker.sh,deploy-guard.sh} "$dir/"

# The runners reach the internet, not the PC, its networks (VPN too) or each other. The rules are outside
# the containers, where a job cannot change them, and in a table apart from Docker's.
cat > "$dir/network.nft" <<'RULES'
table inet superbaileys_runners
delete table inet superbaileys_runners
table inet superbaileys_runners {
  chain input {
    type filter hook input priority -10; policy accept;
    iifname != "sb-*" accept
    ct state established,related accept
    reject
  }
  chain forward {
    type filter hook forward priority -10; policy accept;
    iifname != "sb-*" accept
    ct state established,related accept
    ip daddr { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/3 } reject
    meta nfproto ipv6 reject
  }
}
RULES
cat > /etc/systemd/system/superbaileys-runners-network.service <<UNIT
[Unit]
Description=Network rules and disk of the SuperBaileys runners
RequiresMountsFor=$dir
Before=docker.service
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$(command -v nft) -f $dir/network.nft
ExecStart=/bin/sh -c 'mountpoint -q $dir/disk || mount -o loop $dir/disk.img $dir/disk'
[Install]
WantedBy=multi-user.target
UNIT
# One unit for each runner and its Docker, so a crash of one leaves the others and a deploy alone. It starts
# them, not Docker: never without the rules above, and both again when one stops, because a `ci` loses its
# network when its Docker restarts alone.
cat > /etc/systemd/system/superbaileys-runner@.service <<UNIT
[Unit]
Description=SuperBaileys runner %i
Requires=docker.service superbaileys-runners-network.service
After=docker.service superbaileys-runners-network.service
PartOf=superbaileys-runners.target
[Service]
WorkingDirectory=$dir
ExecStart=/bin/sh -c 'case %i in deploy) s=deploy ;; *) s="%i-docker %i" ;; esac; exec $(command -v docker) compose up --abort-on-container-exit \$\$s'
ExecStop=/bin/sh -c 'case %i in deploy) s=deploy ;; *) s="%i %i-docker" ;; esac; exec $(command -v docker) compose stop \$\$s'
Restart=always
RestartSec=10
UNIT
cat > /etc/systemd/system/superbaileys-runners.target <<UNIT
[Unit]
Description=SuperBaileys runners
Wants=superbaileys-runner@ci.service superbaileys-runner@ci-2.service superbaileys-runner@ci-3.service superbaileys-runner@deploy.service
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable -q superbaileys-runners-network superbaileys-runners.target
systemctl restart superbaileys-runners-network

cd "$dir"
docker compose build --pull ci ci-docker
# Each `ci` lives in the network of its Docker, so these come first.
docker compose up --detach ci-docker ci-2-docker ci-3-docker
for service in ci ci-2 ci-3 deploy; do
  label=sb-ci
  [ "$service" != deploy ] || label=sb-deploy
  # Through stdin and the environment, so the token is not in a process list.
  docker compose run --rm -T --no-deps --entrypoint bash "$service" -c '
    set -euo pipefail
    read -r ACTIONS_RUNNER_INPUT_TOKEN
    export ACTIONS_RUNNER_INPUT_TOKEN
    ./config.sh --unattended --replace --url "https://github.com/$1" --name "$2" --labels "$3"
  ' _ "$repo" "sb-$service" "$label" < "$here/token"
done
docker compose down
# Made once here, so the units do not make shared things at the same time.
docker compose up --no-start
systemctl start superbaileys-runners.target

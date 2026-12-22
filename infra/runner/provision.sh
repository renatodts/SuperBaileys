#!/usr/bin/env bash
# Runs as root inside an isolated OrbStack machine (Ubuntu 24.04) and prepares it as a GitHub Actions
# runner. Safe to run again. Registration is a separate step: register.sh. See docs/self-hosted-runner.md.
# usage: provision.sh ci|deploy
set -euo pipefail
role=${1:?usage: provision.sh ci|deploy}
version=2.339.1
case "$(uname -m)" in
  aarch64) arch=arm64 sha=e281e58381a03c67a5f4387b0323ac57c879e24872a46e14570b1ef0690f49d0 ;;
  *) echo "add the checksum of the $(uname -m) runner first" >&2; exit 1 ;;
esac
# The machine gets an IPv6 route that leads nowhere when the Mac's network has none, and Node waits on it
# (the Playwright browser download times out). IPv4 only; loopback keeps IPv6.
echo "net.ipv6.conf.eth0.disable_ipv6 = 1" > /etc/sysctl.d/90-runner-ipv4.conf
sysctl -q -p /etc/sysctl.d/90-runner-ipv4.conf
export DEBIAN_FRONTEND=noninteractive
packages=(ca-certificates curl git jq gh unzip xz-utils)
# The deploy machine only calls the Coolify API and `gh`: no Docker, no build tools.
[ "$role" = ci ] && packages+=(build-essential python3 docker.io docker-buildx docker-compose-v2 ffmpeg)
apt-get update -q
apt-get install -yq --no-install-recommends "${packages[@]}"

home=/home/runner/actions-runner
if [ ! -x "$home/config.sh" ]; then
  tarball=$(mktemp)
  curl -fsSL -o "$tarball" \
    "https://github.com/actions/runner/releases/download/v$version/actions-runner-linux-$arch-$version.tar.gz"
  echo "$sha  $tarball" | sha256sum -c -
  install -d -o runner -g runner "$home"
  tar -xzf "$tarball" -C "$home" --no-same-owner
  chown -R runner:runner "$home"
  rm -f "$tarball"
fi
"$home/bin/installdependencies.sh" > /dev/null

if [ "$role" = ci ]; then
  usermod -aG docker runner
  systemctl enable --now docker
  # The runner keeps its disk between jobs, unlike a hosted one: a cancelled job can leave containers
  # behind, and the next job needs their names and ports.
  cat > /usr/local/bin/runner-job-started.sh <<'HOOK'
#!/usr/bin/env bash
set -uo pipefail
ids=$(docker ps -aq)
[ -z "$ids" ] || docker rm -fv $ids > /dev/null
docker network prune -f > /dev/null
docker volume prune -af > /dev/null
docker image prune -f > /dev/null
exit 0
HOOK
  chmod 755 /usr/local/bin/runner-job-started.sh
  echo "ACTIONS_RUNNER_HOOK_JOB_STARTED=/usr/local/bin/runner-job-started.sh" > "$home/.env"
  chown runner:runner "$home/.env"
else
  # No root for deploy jobs: they hold the Coolify token.
  rm -f /etc/sudoers.d/*
  gpasswd -d runner sudo > /dev/null 2>&1 || true
fi
echo "$role machine ready"

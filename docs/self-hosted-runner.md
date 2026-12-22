# Self-hosted CI runner

Run the GitHub Actions jobs on the owner's Mac instead of GitHub's paid machines (AD-091).

| Section                                                   | What                                    |
| --------------------------------------------------------- | --------------------------------------- |
| [How it works](#how-it-works)                             | Two Linux machines and two variables    |
| [Set it up](#set-it-up)                                   | Create, provision and register          |
| [Turn it off or move it](#turn-it-off-or-move-it)         | Back to GitHub's machines, remove it    |
| [When the Mac is off](#when-the-mac-is-off)               | Sleep, restart, queued jobs             |
| [Security](#security)                                     | What a branch can and cannot reach      |
| [When a job fails here only](#when-a-job-fails-here-only) | Known differences from a hosted machine |

## How it works

| OrbStack machine | Repository variable that names it | Jobs                                         | Has                                    |
| ---------------- | --------------------------------- | -------------------------------------------- | -------------------------------------- |
| `sb-ci`          | `CI_RUNNER`                       | `pr-checks`, `verify`, `e2e`                 | Docker, FFmpeg, passwordless root      |
| `sb-deploy`      | `DEPLOY_RUNNER`                   | `deploy-dev`, `deploy-production`, `release` | `curl`, `jq`, `gh`; no root, no Docker |

- Both are Ubuntu 24.04 on ARM64. Each runs one job at a time; the others wait in the queue.
- An unset variable sends those jobs to `ubuntu-latest`.
- The runner is a systemd service in each machine and updates itself.
- Before each job `sb-ci` removes every container and volume an earlier job left behind.

## Set it up

On a Mac with OrbStack and a `gh` login that administers the repository:

```sh
for role in ci deploy; do
  orb create --isolated --isolate-network -u runner ubuntu:24.04 "sb-$role"
  orb -m "sb-$role" -u root bash -s "$role" < infra/runner/provision.sh
done
infra/runner/register.sh
gh variable set CI_RUNNER --body sb-ci
gh variable set DEPLOY_RUNNER --body sb-deploy
```

`register.sh` also makes OrbStack open at login. It never prints the registration token.

## Turn it off or move it

- Back to GitHub's machines: `gh variable delete CI_RUNNER` and `gh variable delete DEPLOY_RUNNER`.
  Queued jobs keep the old choice: cancel and run them again.
- Remove it for good: delete both runners in the repository settings (Actions, Runners), then
  `orb delete sb-ci sb-deploy`.

## When the Mac is off

- Jobs wait in the queue, for at most 24 hours, and start when the machine is back.
- Sleep pauses the machines. A job that was running may fail as "lost communication": run it again.
- After a restart nothing runs until someone logs in, because OrbStack opens at login and FileVault
  asks for the password first.

## Security

- The machines are isolated: no Mac files, keychain, SSH agent or `mac` command. They share a kernel
  with OrbStack's other machines, so this holds back mistakes and ordinary code, not a kernel exploit.
- They reach the internet and the local network of the Mac.
- Anyone who can push a branch can run code on them, and `sb-ci` keeps its disk between jobs. Keep the
  repository private while the variables are set: a fork's pull request would run here too.
- The rules of the environments `development` and `production` still decide which ref gets a Coolify
  token ([setup](self-hosting.md#continuous-deployment-coolify)).

## When a job fails here only

- ARM64: a Docker image or a binary may exist for x64 only.
- Leftover state: caches and tools in the runner's home stay between jobs.
- Memory: OrbStack's limit (`orb config get memory_mib`) is shared by both machines.
- Ports: OrbStack forwards ports of the machines to the Mac's `localhost`, so 5432, 6379 and 8333 are
  taken there during `verify`. `orb config set machines.forward_ports false` stops it for all machines.

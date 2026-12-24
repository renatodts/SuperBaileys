# Self-hosted CI runner

Run the GitHub Actions jobs of a **private** copy on the owner's Linux PC instead of GitHub's paid machines (AD-091).

> This repository is public and uses GitHub's machines, free for public repositories. Never connect one of
> these runners to a public repository: a pull request brings its own workflow file, so a stranger's can
> name the runner, whatever the variables and the workflows on `main` say. `setup.sh` refuses to run there.
> Before a private copy becomes public, delete the two variables and remove its runners.

| Section                                                   | What                                    |
| --------------------------------------------------------- | --------------------------------------- |
| [How it works](#how-it-works)                             | Containers and two variables            |
| [Set it up](#set-it-up)                                   | One command, also to repair or move     |
| [Turn it off or move it](#turn-it-off-or-move-it)         | Back to GitHub's machines, remove it    |
| [When the PC is off](#when-the-pc-is-off)                 | Restart, sleep, queued jobs             |
| [Security](#security)                                     | What a branch can and cannot reach      |
| [When a job fails here only](#when-a-job-fails-here-only) | Known differences from a hosted machine |

## How it works

| Container                                 | Repository variable that names it | Jobs                                             | Has                                                   | Limit                                    |
| ----------------------------------------- | --------------------------------- | ------------------------------------------------ | ----------------------------------------------------- | ---------------------------------------- |
| `ci`, `ci-2`, `ci-3` (`sb-ci`)            | `CI_RUNNER`                       | `pr-checks`, `verify`, `e2e`, `update`, `images` | Docker, FFmpeg, the browser's libraries               | 3 GiB each; 6, 6 and 4 processors        |
| `ci-docker`, `ci-2-docker`, `ci-3-docker` | none                              | the containers of those jobs                     | a Docker of its own for each runner, run without root | 1 GiB each; the processors of its runner |
| `deploy` (`sb-deploy`)                    | `DEPLOY_RUNNER`                   | `deploy-dev`, `deploy-production`, `release`     | `curl`, `jq`; no Docker, only `main` and version tags | 1 processor, 512 MiB                     |

- They run in the PC's Docker, from `infra/runner/compose.yaml`. Each runner takes one job at a time: up to
  three test jobs and one deploy run together, the others wait in the queue.
- The three test runners are alike and share the label `sb-ci`; GitHub gives a job to any free one. Each has
  its own home, Docker and network, so jobs never meet at a port or a container name.
- An unset variable sends those jobs to `ubuntu-latest`. With both set, a version reaches production
  without GitHub's machines or their billing; while the PC is off, it waits.
- The runner updates itself. Before each job, a test runner removes the containers and volumes an earlier job left.
- There is no root and no `sudo` in a job. A system package goes into `infra/runner/Dockerfile`, and so do
  the browser's libraries of a new `@playwright/test` version: change it there too and run `setup.sh`.

## Set it up

The PC needs a Linux with systemd, 16 processors, 16 GB of memory, Docker with Compose, and SSH. From a computer with a `gh` login that
administers the repository, with the name of your private copy in `repo=` of `infra/runner/setup.sh`:

```sh
infra/runner/setup.sh home-server
gh variable set CI_RUNNER --body sb-ci
gh variable set DEPLOY_RUNNER --body sb-deploy
```

`setup.sh` asks for the sudo password of the PC and never prints the registration token. Run it again,
while no job is running, to repair the runners or to apply a change in `infra/runner/`: it starts them
with an empty disk.

## Turn it off or move it

- Back to GitHub's machines: `gh variable delete CI_RUNNER` and `gh variable delete DEPLOY_RUNNER`.
  Queued jobs keep the old choice: cancel and run them again.
- Pause on the PC: `sudo systemctl stop superbaileys-runners.target`, and `start` to go on. For one
  runner: `superbaileys-runner@ci-3`.
- Move to another PC: remove it from the old one, then run `setup.sh` with the new one.
- Remove it for good: delete the four runners in the repository settings (Actions, Runners), then on the PC
  (no `docker system prune`: it would also clean the other projects of that Docker):

```sh
sudo systemctl disable superbaileys-runners.target superbaileys-runners-network
sudo systemctl stop superbaileys-runners.target 'superbaileys-runner@*' superbaileys-runners-network
cd /opt/superbaileys-runners && sudo docker compose down --volumes --rmi all
sudo umount /opt/superbaileys-runners/disk
sudo nft delete table inet superbaileys_runners
sudo rm -r /opt/superbaileys-runners /etc/systemd/system/superbaileys-runner{s.target,s-network.service,@.service}
sudo systemctl daemon-reload
```

## When the PC is off

- Jobs wait in the queue, for at most 24 hours, and start when the PC is back.
- The runners start with the system, before anyone logs in. An encrypted disk asks for its password
  first: after a restart or a power cut, nothing runs until someone types it.
- Sleep pauses the runners. A job that was running may fail as "lost communication": run it again.
- GitHub forgets a runner that is offline for 14 days: run `setup.sh` again.

## Security

- No container is privileged, mounts a folder of the PC or reaches the PC's Docker, whose socket would give
  a job the whole PC. A job runs as a user who is nobody on the PC. The containers share its kernel, so this
  holds back mistakes and ordinary code, not a kernel exploit.
- The Docker of each runner runs without the seccomp and AppArmor profiles, because a Docker without root needs that.
- They reach the internet, but not the PC, its local network, its VPN or each other: the rules are in
  `infra/runner/host.sh`, outside the containers, and the runners do not start without them. The public
  address of the home's router stays reachable, like for anyone on the internet.
- Anyone who can push a branch can run code on the test runners, which keep their home between jobs. Keep the
  repository private while a runner is registered, even with the variables unset: a fork's pull request could
  name the runner.
- `sb-deploy` receives the tokens of dev and production, each limited to its own four apps, and keeps its
  home between jobs. `infra/runner/deploy-guard.sh` fails a job that is not of `main` or of a version tag
  before its first step; only steps marked `always()` or `failure()` still run. It stops mistakes, not
  someone determined with write access: give that access only to people you would trust with production.
  The environment rules still decide which ref reads which token ([setup](self-hosting.md#continuous-deployment-coolify)).

## When a job fails here only

- `sudo: command not found`: the job wants a system package. Add it to `infra/runner/Dockerfile`.
- Leftover state: caches and tools in the runner's home stay between jobs. The packages (`~/.cache/pnpm-store`)
  and the browser (`~/.cache/ms-playwright`) are kept there on purpose, instead of GitHub's cache (AD-114).
  If they look broken, run `setup.sh`: it starts the runners with an empty disk.
- Leftover processes: a job that starts a program with an environment of its own must pass it
  `RUNNER_TRACKING_ID`, as `e2e/run.mjs` does. GitHub's runner ends what a cancelled job leaves running only when
  it finds that variable. The rest is ended at the start of the next job by `infra/runner/clean-processes.sh`,
  whose step in the job's log lists what it found.
- Memory: over its limit a process of the job is killed (`sudo journalctl -k` on the PC says `oom-kill`).
  The PC may hold runners of other projects: together they can ask for more memory than it has. Then the
  jobs die first, not the owner's programs.
  `pnpm typecheck` runs one package at a time for this reason: each app takes about 1 GB, and two at once were killed.
- The 1 GiB of a job's Docker is too little to compile the panel in an image build. `infra/images/build.sh`
  compiles in the job and only packages in Docker (AD-103).
- Disk: the runners share one file of 60 GiB. When it is full, `setup.sh` empties it.
- Network: an address inside the local network or the VPN is blocked on purpose.

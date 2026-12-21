// 20-e2e-ci (AD-040): `infra/coolify/deploy.sh` deploys only the commit the CI run tested, and
// `e2e/ci-summary.mjs` names the browser tests that passed only on their retry.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { flakyTitles } from '../../e2e/ci-summary.mjs';

const root = resolve(import.meta.dirname, '../..');
const script = join(root, 'infra/coolify/deploy.sh');
const realGit = spawnSync('bash', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();

function git(cwd: string, ...args: string[]) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// A fake `curl` on the PATH: records each call, answers a queue with one deployment per uuid and
// every deployment read with `finished`. ON_DEPLOY runs after the first queue call (a push to main
// while the api deploys).
const fakeCurl = `#!/usr/bin/env bash
echo "$*" >> "$CALLS"
out=""; body=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift ;;
    -d) body="$2"; shift ;;
  esac
  shift
done
if [ -n "$body" ]; then
  uuids=$(sed -E 's/.*"uuid":"([^"]*)".*/\\1/' <<<"$body")
  printf '{"deployments":['
  first=1
  for u in $(tr ',' ' ' <<<"$uuids"); do
    [ $first = 1 ] || printf ','
    first=0
    printf '{"deployment_uuid":"d-%s","resource_uuid":"%s"}' "$u" "$u"
  done
  printf ']}'
  if [ -n "\${ON_DEPLOY:-}" ] && [ ! -f "$CALLS.hooked" ]; then touch "$CALLS.hooked"; bash -c "$ON_DEPLOY"; fi
  exit 0
fi
echo '{"status":"finished"}' > "$out"
printf 200
`;

describe('deploy.sh deploys only the tested commit (criteria 3a, 3b)', () => {
  let dir: string;
  let remote: string;
  let work: string;
  let tested: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'deploy-gate-'));
    remote = join(dir, 'remote.git');
    work = join(dir, 'work');
    git(dir, 'init', '-q', '--bare', '-b', 'main', remote);
    git(dir, 'clone', '-q', remote, work);
    git(
      work,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'a',
    );
    git(work, 'push', '-q', 'origin', 'HEAD:main');
    tested = git(work, 'rev-parse', 'HEAD');
    writeFileSync(join(dir, 'curl'), fakeCurl);
    chmodSync(join(dir, 'curl'), 0o755);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  // A second commit on main, pushed from another clone: what a newer push of another thread does.
  const pushNewer = () =>
    `cd '${work}' && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m b && git push -q origin HEAD:main`;

  function run(env: Record<string, string>) {
    const r = spawnSync('bash', [script], {
      cwd: work,
      encoding: 'utf8',
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        HOME: process.env.HOME ?? dir,
        CALLS: join(dir, 'calls'),
        DEVOPS_URL: 'https://devops.example.test',
        DEVOPS_TOKEN: 'token',
        API_APP: 'api1',
        OTHER_APPS: 'web1,worker1,gw1',
        ...env,
      },
    });
    const calls = existsSync(join(dir, 'calls'))
      ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n')
      : [];
    const queued = calls.filter((c) => c.includes('/deploy ')).length;
    return { code: r.status, out: r.stdout + r.stderr, calls, queued };
  }

  it('main is still the tested commit: queues the api, then the other apps', () => {
    const r = run({ EXPECTED_SHA: tested });
    expect(r.code).toBe(0);
    expect(r.queued).toBe(2);
    expect(r.calls.find((c) => c.includes('/deploy '))).toContain('"uuid":"api1"');
  });

  it('main moved before the api: queues nothing and exits 0 with a notice', () => {
    spawnSync('bash', ['-c', pushNewer()]);
    const r = run({ EXPECTED_SHA: tested });
    expect(r.code).toBe(0);
    expect(r.calls).toEqual([]);
    expect(r.out).toContain(`::notice::main moved past ${tested}`);
    expect(r.out).toContain('the newer run deploys it');
  });

  it('main moves while the api deploys: the other apps are not queued', () => {
    const r = run({ EXPECTED_SHA: tested, ON_DEPLOY: pushNewer() });
    expect(r.code).toBe(0);
    expect(r.queued).toBe(1);
    expect(r.out).toContain('::notice::main moved past');
  });

  it('origin cannot be read: queues nothing and exits 1 with an error', () => {
    git(work, 'remote', 'set-url', 'origin', join(dir, 'missing.git'));
    const r = run({ EXPECTED_SHA: tested });
    expect(r.code).toBe(1);
    expect(r.calls).toEqual([]);
    expect(r.out).toContain('::error::cannot read main from origin');
  });

  it('origin has no main: queues nothing and exits 1 with an error', () => {
    git(remote, 'update-ref', '-d', 'refs/heads/main');
    const r = run({ EXPECTED_SHA: tested });
    expect(r.code).toBe(1);
    expect(r.calls).toEqual([]);
    expect(r.out).toContain('::error::origin has no main branch');
  });

  it('git warns on stderr but answers (a renamed repository): deploys as usual', () => {
    // review finding 1: a warning line was read as the head of main, so the deploy was skipped
    writeFileSync(
      join(dir, 'git'),
      `#!/usr/bin/env bash\necho 'warning: redirecting to https://example.test/new.git/' >&2\nexec ${realGit} "$@"\n`,
    );
    chmodSync(join(dir, 'git'), 0o755);
    const r = run({ EXPECTED_SHA: tested });
    expect(r.code).toBe(0);
    expect(r.queued).toBe(2);
    expect(r.out).not.toContain('moved past');
  });

  it('EXPECTED_SHA unset (the script run by hand): no check', () => {
    spawnSync('bash', ['-c', pushNewer()]);
    const r = run({});
    expect(r.code).toBe(0);
    expect(r.queued).toBe(2);
  });
});

describe('ci-summary names the flaky browser tests (criterion 5)', () => {
  const report = {
    suites: [
      {
        title: 'chat.spec.ts',
        specs: [
          { title: 'sends', tests: [{ projectName: 'desktop', status: 'expected' }] },
          { title: 'records', tests: [{ projectName: 'phone', status: 'flaky' }] },
        ],
        suites: [
          {
            title: 'S2: deals',
            specs: [
              {
                title: 'moves',
                tests: [
                  { projectName: 'desktop', status: 'flaky' },
                  { projectName: 'phone', status: 'unexpected' },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  it('lists only the tests that passed on the retry', () => {
    expect(flakyTitles(report)).toEqual([
      '[phone] chat.spec.ts › records',
      '[desktop] chat.spec.ts › S2: deals › moves',
    ]);
  });

  it('writes the warning and the summary, and never fails the job', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ci-summary-'));
    try {
      const file = join(dir, 'report.json');
      const summary = join(dir, 'summary.md');
      writeFileSync(file, JSON.stringify(report));
      const r = spawnSync('node', [join(root, 'e2e/ci-summary.mjs'), file], {
        encoding: 'utf8',
        env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
      });
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('::warning::Flaky browser tests: 2');
      expect(readFileSync(summary, 'utf8')).toContain('- [phone] chat.spec.ts › records');

      writeFileSync(file, JSON.stringify({ suites: [] }));
      const clean = spawnSync('node', [join(root, 'e2e/ci-summary.mjs'), file], {
        encoding: 'utf8',
      });
      expect(clean.status).toBe(0);
      expect(clean.stdout).not.toContain('::warning::');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

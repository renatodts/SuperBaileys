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

// A fake Coolify installed as `curl` on the PATH (scripts/ci/fake-curl.sh): records each call,
// answers queues, pins, app reads and deployment reads. ON_DEPLOY runs after the first queue call
// (a push to main while the api deploys).
const fakeCurl = readFileSync(join(root, 'scripts/ci/fake-curl.sh'), 'utf8');

describe('deploy.sh deploys only the tested commit (20-e2e-ci criteria 3a, 3b; 30-deploy-sha)', () => {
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
        STATE: dir,
        MAIN_HEAD: git(work, 'rev-parse', 'origin/main'),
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
    const queues = calls
      .filter((c) => c.includes('/deploy '))
      .map((c) => c.replace(/.*"uuid":"([^"]*)".*/, '$1'));
    const pins = calls
      .filter((c) => c.includes('-X PATCH'))
      .map((c) => c.replace(/.*\/applications\/(\S+).*/, '$1'));
    const order = calls
      .filter((c) => c.includes('/deploy ') || c.includes('-X PATCH'))
      .map((c) =>
        c.includes('-X PATCH')
          ? `pin ${c.replace(/.*\/applications\/(\S+).*/, '$1')}`
          : `queue ${c.replace(/.*"uuid":"([^"]*)".*/, '$1')}`,
      );
    const pinOf = (u: string) =>
      existsSync(join(dir, `pin-${u}`))
        ? readFileSync(join(dir, `pin-${u}`), 'utf8').trim()
        : 'HEAD';
    return { code: r.status, out: r.stdout + r.stderr, calls, queued, queues, pins, order, pinOf };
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

  it('token without write, main moves while the api deploys: the other apps are not queued (AD-040 fallback)', () => {
    const r = run({ EXPECTED_SHA: tested, ON_DEPLOY: pushNewer(), PATCH_CODE: '403' });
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
    expect(r.pins).toEqual([]);
  });

  // 30-deploy-sha (AD-049): every app builds the tested commit.
  it('pins the api before queueing it, and the other apps only after the api finished (criterion 1)', () => {
    const r = run({ EXPECTED_SHA: tested });
    expect(r.code).toBe(0);
    expect(r.order).toEqual([
      'pin api1',
      'queue api1',
      'pin web1',
      'pin worker1',
      'pin gw1',
      'queue web1,worker1,gw1',
    ]);
    for (const u of ['api1', 'web1', 'worker1', 'gw1']) expect(r.pinOf(u)).toBe(tested);
    expect(r.calls.find((c) => c.includes('-X PATCH'))).toContain(`{"git_commit_sha":"${tested}"}`);
    expect(r.out).not.toContain('token');
  });

  it('pinned: a push while the api deploys still deploys the other three at the tested commit (criterion 2)', () => {
    const r = run({ EXPECTED_SHA: tested, ON_DEPLOY: pushNewer() });
    expect(r.code).toBe(0);
    expect(r.queues).toEqual(['api1', 'web1,worker1,gw1']);
    expect(r.pinOf('gw1')).toBe(tested);
    expect(r.out).not.toContain('moved past');
  });

  it('pinned: the api deployment fails, so the other apps are neither pinned nor queued (criterion 1)', () => {
    const r = run({ EXPECTED_SHA: tested, DEPLOY_STATUS_api1: 'failed' });
    expect(r.code).toBe(1);
    expect(r.order).toEqual(['pin api1', 'queue api1']);
    expect(r.pinOf('web1')).toBe('HEAD');
  });

  it('pinned: the deployments cannot be read, so the other apps are neither pinned nor queued (criterion 1)', () => {
    const r = run({ EXPECTED_SHA: tested, DEPLOYMENT_READ_CODE: '403' });
    expect(r.code).toBe(1);
    expect(r.order).toEqual(['pin api1', 'queue api1']);
    expect(r.out).toContain('::error::DEVOPS_TOKEN cannot read deployments');
  });

  it('a deployment built another commit: error and exit 1 after the others finish (criterion 3)', () => {
    const other = 'f'.repeat(40);
    const r = run({ EXPECTED_SHA: tested, DEPLOYED_COMMIT_worker1: other });
    expect(r.code).toBe(1);
    expect(r.queued).toBe(2);
    expect(r.out).toContain(`::error::deployment d-worker1 built ${other}, not ${tested}`);
    expect(r.out).toContain('deployment d-gw1 finished');
  });

  it('the api deployment built another commit: the other apps are not deployed (criterion 3)', () => {
    const r = run({ EXPECTED_SHA: tested, DEPLOYED_COMMIT_api1: 'e'.repeat(40) });
    expect(r.code).toBe(1);
    expect(r.queues).toEqual(['api1']);
  });

  it('main moved before the run: pins nothing (criterion 4)', () => {
    spawnSync('bash', ['-c', pushNewer()]);
    const r = run({ EXPECTED_SHA: tested });
    expect(r.code).toBe(0);
    expect(r.pins).toEqual([]);
  });

  it('the api pin answers 500: queues nothing and exits 1 (criterion 5)', () => {
    const r = run({ EXPECTED_SHA: tested, PATCH_CODE: '500' });
    expect(r.code).toBe(1);
    expect(r.queued).toBe(0);
    expect(r.out).toContain('::error::pinning api1 answered HTTP 500');
  });

  it('a pin of the other apps fails part-way: none of the three is queued (criterion 5)', () => {
    const r = run({ EXPECTED_SHA: tested, PATCH_CODE_worker1: '422' });
    expect(r.code).toBe(1);
    expect(r.queues).toEqual(['api1']);
    expect(r.pinOf('web1')).toBe(tested);
    expect(r.out).toContain('::error::pinning worker1 answered HTTP 422');
  });

  it('a pin of the other apps answers 403: none of the three is queued (criterion 5)', () => {
    const r = run({ EXPECTED_SHA: tested, PATCH_CODE_web1: '403' });
    expect(r.code).toBe(1);
    expect(r.queues).toEqual(['api1']);
  });

  it('the api pin answers 000 (network error): queues nothing and exits 1 (criterion 5)', () => {
    const r = run({ EXPECTED_SHA: tested, PATCH_CODE: '000' });
    expect(r.code).toBe(1);
    expect(r.queued).toBe(0);
  });

  it('token without write and every app on HEAD: warns and deploys as AD-040 (criterion 6)', () => {
    const r = run({ EXPECTED_SHA: tested, PATCH_CODE: '403' });
    expect(r.code).toBe(0);
    expect(r.queues).toEqual(['api1', 'web1,worker1,gw1']);
    expect(r.out).toContain(
      '::warning::DEVOPS_TOKEN cannot write apps, so Coolify builds the head of main; give the token the write permission',
    );
  });

  it('token without write but an app still pinned: fails red and queues nothing (criterion 6)', () => {
    const old = 'a'.repeat(40);
    const r = run({ EXPECTED_SHA: tested, PATCH_CODE: '401', INITIAL_PIN_gw1: old });
    expect(r.code).toBe(1);
    expect(r.queued).toBe(0);
    expect(r.out).toContain(
      `::error::gw1 is pinned to ${old} but DEVOPS_TOKEN cannot write apps, so a deploy would rebuild it; give the token the write permission or set Git Commit SHA back to HEAD`,
    );
  });

  it('EXPECTED_SHA is not a sha: pins and queues nothing', () => {
    const r = run({ EXPECTED_SHA: 'main' });
    expect(r.calls).toEqual([]);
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

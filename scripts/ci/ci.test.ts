// 20-e2e-ci (AD-040): `infra/coolify/deploy.sh` deploys only the commit the CI run tested, and
// 66-releases (AD-085): production only by version tag, main to the dev environment.
// `e2e/ci-summary.mjs` names the browser tests that passed only on their retry.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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

// 66-releases (AD-085): only a version tag reaches production, and only at its tested commit.
describe('version deploys (66-releases)', () => {
  let dir: string;
  let work: string;
  let tested: string;
  const as = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
  const commit = (m: string) => {
    git(work, ...as, 'commit', '-q', '--allow-empty', '-m', m);
    return git(work, 'rev-parse', 'HEAD');
  };
  const tag = (name: string, ...args: string[]) => {
    git(work, ...as, 'tag', name, ...args);
    git(work, 'push', '-q', '-f', 'origin', name);
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'release-'));
    work = join(dir, 'work');
    git(dir, 'init', '-q', '--bare', '-b', 'main', join(dir, 'remote.git'));
    git(dir, 'clone', '-q', join(dir, 'remote.git'), work);
    tested = commit('a');
    git(work, 'push', '-q', 'origin', 'HEAD:main');
    tag('v1.2.0');
    writeFileSync(join(dir, 'curl'), fakeCurl);
    chmodSync(join(dir, 'curl'), 0o755);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function sh(file: string, env: Record<string, string>) {
    const r = spawnSync('bash', [join(root, 'infra/coolify', file)], {
      cwd: work,
      encoding: 'utf8',
      env: { PATH: `${dir}:${process.env.PATH}`, HOME: dir, ...env },
    });
    return { code: r.status, out: r.stdout + r.stderr };
  }
  const read = (f: string) =>
    existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8').trim() : '';
  const gate = (TAG: string, sha = tested) => sh('release-gate.sh', { TAG, EXPECTED_SHA: sha });
  function deploy(env: Record<string, string> = {}) {
    const r = sh('deploy.sh', {
      CALLS: join(dir, 'calls'),
      STATE: dir,
      GITHUB_OUTPUT: join(dir, 'output'),
      DEVOPS_URL: 'https://devops.example.test',
      DEVOPS_TOKEN: 'token',
      API_APP: 'api1',
      OTHER_APPS: 'web1,worker1,gw1',
      EXPECTED_SHA: tested,
      EXPECTED_REF: 'refs/tags/v1.2.0',
      APP_VERSION: 'v1.2.0',
      ...env,
    });
    const queued = read('calls')
      .split('\n')
      .filter((c) => c.includes('/deploy ')).length;
    return { ...r, queued, deployed: read('output') };
  }

  it('the gate passes the highest version on main, also when main has moved on (criterion 3)', () => {
    tag('v1.1.9');
    tag('v1.3.0-rc.1');
    commit('b');
    git(work, 'push', '-q', 'origin', 'HEAD:main');
    expect(gate('v1.2.0')).toMatchObject({ code: 0 });
  });

  it.each(['v1.2.0-rc.1', 'v1.2', 'v01.2.0', '1.2.0', 'main', ''])(
    'the gate refuses %j, which is not a version (criterion 3)',
    (name) => {
      const r = gate(name);
      expect(r.code).toBe(1);
      expect(r.out).toContain('is not a version like v1.2.3');
    },
  );

  it('the gate refuses a commit that is not on main (criterion 3)', () => {
    const side = commit('side');
    tag('v1.3.0');
    const r = gate('v1.3.0', side);
    expect(r.code).toBe(1);
    expect(r.out).toContain('v1.3.0 is not on main');
  });

  it('the gate refuses an old version, comparing numbers and not text (criterion 3)', () => {
    tag('v1.10.0');
    const r = gate('v1.2.0');
    expect(r.code).toBe(1);
    expect(r.out).toContain('not the highest version (v1.10.0)');
  });

  it('the gate refuses when origin cannot be read (criterion 3)', () => {
    git(work, 'remote', 'set-url', 'origin', join(dir, 'missing.git'));
    expect(gate('v1.2.0').code).toBe(1);
  });

  it('deploys the four apps at the tag, sets the version and reports it deployed (criteria 3, 5)', () => {
    commit('b');
    git(work, 'push', '-q', 'origin', 'HEAD:main');
    const r = deploy();
    expect(r).toMatchObject({ code: 0, queued: 2, deployed: 'deployed=true' });
    for (const u of ['api1', 'web1', 'worker1', 'gw1']) {
      expect(read(`pin-${u}`)).toBe(tested);
      expect(read(`version-${u}`)).toBe('v1.2.0');
    }
    expect(read('calls')).toContain('"is_buildtime":false');
  });

  it('reads an annotated tag through to its commit (criterion 3)', () => {
    tag('v1.4.0', '-m', 'notes');
    expect(deploy({ EXPECTED_REF: 'refs/tags/v1.4.0' })).toMatchObject({ code: 0, queued: 2 });
  });

  it('a tag that moved or was deleted: error, nothing queued (criterion 3)', () => {
    commit('b');
    tag('v1.2.0', '-f');
    expect(deploy()).toMatchObject({ code: 1, queued: 0, deployed: '' });
    git(work, 'push', '-q', 'origin', ':refs/tags/v1.2.0');
    const r = deploy();
    expect(r).toMatchObject({ code: 1, queued: 0, deployed: '' });
    expect(r.out).toContain('origin has no tag v1.2.0');
  });

  it('a refused pin never falls back to the head of main (criterion 3)', () => {
    const r = deploy({ PATCH_CODE: '403' });
    expect(r).toMatchObject({ code: 1, queued: 0, deployed: '' });
    expect(r.out).toContain('a version cannot be pinned');
  });

  it('without EXPECTED_SHA: error, nothing queued (criterion 3)', () => {
    expect(deploy({ EXPECTED_SHA: '' })).toMatchObject({ code: 1, queued: 0, deployed: '' });
  });

  it.each([
    [{ DEPLOY_STATUS_api1: 'skipped' }, 1],
    [{ DEPLOY_STATUS_gw1: 'skipped' }, 2],
    [{ DEPLOY_STATUS_web1: 'failed' }, 2],
    [{ DEPLOYMENT_READ_CODE: '403' }, 1],
  ])('an incomplete deploy %j is red and not reported as deployed (criterion 4)', (env, queued) => {
    expect(deploy(env as Record<string, string>)).toMatchObject({ code: 1, queued, deployed: '' });
  });

  it('a refused version write warns and the deploy goes on (criterion 5)', () => {
    const r = deploy({ ENV_CODE: '403' });
    expect(r).toMatchObject({ code: 0, queued: 2, deployed: 'deployed=true' });
    expect(r.out).toContain('the version it shows may be stale');
  });

  it('a dev deploy never reports a version as deployed', () => {
    const r = deploy({ EXPECTED_REF: '', APP_VERSION: 'dev-abc1234' });
    expect(r).toMatchObject({ code: 0, deployed: '' });
    expect(read('version-web1')).toBe('dev-abc1234');
  });
});

describe('which run deploys where (66-releases criteria 1, 2, 7)', () => {
  const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
  /** The text of one job, without comment lines. */
  const job = (name: string) =>
    (ci.split(new RegExp(`^  ${name}:$`, 'm'))[1] ?? '')
      .split(/^ {2}[\w-]+:$/m)[0]
      ?.replace(/^\s*#.*$/gm, '') ?? '';
  const uuids = (text: string) =>
    [...text.matchAll(/(?:API_APP|OTHER_APPS): (\S+)/g)].flatMap((m) => (m[1] ?? '').split(','));

  it('main deploys the dev apps with the token of the dev environment', () => {
    const dev = job('deploy-dev');
    expect(dev).toContain("if: github.ref == 'refs/heads/main'");
    expect(dev).toContain('needs: [verify, e2e]');
    expect(dev).toContain('environment: development');
    expect(dev).toContain('secrets.DEVOPS_TOKEN');
  });

  it('production deploys only on the push of a version tag', () => {
    const prod = job('deploy-production');
    expect(prod).toContain(
      "if: github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v') && !contains(github.ref_name, '-')\n",
    );
    // the second makes images of a release candidate and deploys nothing (AD-103)
    expect(ci).toContain('tags: ["v[0-9]+.[0-9]+.[0-9]+", "v[0-9]+.[0-9]+.[0-9]+-rc.[0-9]+"]');
    // without `always()` or the like, a needed job that failed or was skipped stops it
    expect(prod).toContain('needs: [verify, e2e, update]');
    expect(prod).not.toMatch(/always\(\)|cancelled\(\)|failure\(\)/);
    expect(prod).toContain('environment: production');
    expect(prod).toMatch(/EXPECTED_REF: \$\{\{ github\.ref \}\}/);
    expect(prod.indexOf('release-gate.sh')).toBeLessThan(prod.indexOf('deploy.sh'));
    // 108-release-notes criterion 4
    expect(prod.indexOf('notes.sh "$TAG"')).toBeGreaterThan(0);
    expect(prod.indexOf('notes.sh "$TAG"')).toBeLessThan(prod.indexOf('deploy.sh'));
    expect(ci.match(/secrets\.DEVOPS_TOKEN/g)).toHaveLength(2);
  });

  it('a version is updated from the one before, and only a version (126-update-test criteria 1 to 3)', () => {
    expect(job('update')).toContain(
      "if: github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')\n",
    );
    // `!cancelled()` turns off the rule that every needed job passed, so the result is named. Only a
    // manual run, which publishes nothing, goes on without it.
    const images = job('images');
    expect(images).toContain('needs: [verify, e2e, update, deploy-production]');
    expect(images).toContain(
      "(needs.update.result == 'success' || github.event_name == 'workflow_dispatch') &&\n",
    );
    const flow = readFileSync(join(root, '.github/workflows/update-test.yml'), 'utf8');
    expect(/^on:\n([\s\S]*?)^\S/m.exec(flow)?.[1]?.match(/^ {2}\w+:/gm)).toEqual([
      '  workflow_call:',
      '  workflow_dispatch:',
    ]);
    expect(flow).not.toMatch(/secrets\.|environment:|: write|continue-on-error/);
  });

  it('a version needs no GitHub machine, and the runner of its token takes only main and versions (AD-091)', () => {
    for (const name of ['deploy-dev', 'deploy-production', 'release'])
      expect(job(name)).toContain("runs-on: ${{ vars.DEPLOY_RUNNER || 'ubuntu-latest' }}");
    // the image has no gh
    expect(job('release')).not.toMatch(/^\s*gh /m);
    // with it GitHub may refuse the token (83-versioned-images criterion 11)
    expect(job('release').replace(/#.*$/gm, '')).not.toContain('target_commitish');
    const guard = (GITHUB_REF: string) =>
      spawnSync('bash', ['-e', join(root, 'infra/runner/deploy-guard.sh')], {
        env: { PATH: process.env.PATH ?? '', GITHUB_REF },
      }).status;
    for (const ref of ['refs/heads/main', 'refs/tags/v1.0.0']) expect(guard(ref)).toBe(0);
    for (const ref of ['', 'refs/heads/x', 'refs/heads/main2', 'refs/pull/1/merge', 'refs/tags/x'])
      expect(guard(ref)).toBe(1);
  });

  it('a newer push to main stops only the tests of the older one (94-fast-ci criterion 4)', () => {
    for (const name of ['verify', 'e2e']) {
      expect(job(name)).toContain(
        `group: ci-${name}-\${{ github.event_name == 'push' && github.ref == 'refs/heads/main' && github.run_attempt == 1 && 'main' || github.run_id }}`,
      );
      expect(job(name)).toContain('cancel-in-progress: true');
    }
    for (const name of ['deploy-dev', 'deploy-production', 'images', 'release'])
      expect(job(name)).not.toContain('cancel-in-progress: true');
    // a group for the whole run would stop deploys too
    expect(ci.split(/^jobs:$/m)[0]).not.toContain('concurrency:');
  });

  it('a cancelled job leaves no process for the next one of its runner (AD-091)', () => {
    const setup = readFileSync(join(root, '.github/actions/setup/action.yml'), 'utf8');
    expect(setup).toMatch(
      /if: runner\.environment == 'self-hosted'\n\s+shell: bash\n\s+run: infra\/runner\/clean-processes\.sh/,
    );
    // GitHub's runner finds the processes to end by this variable, and the stacks get no other environment
    expect(readFileSync(join(root, 'e2e/run.mjs'), 'utf8')).toContain(
      'base.RUNNER_TRACKING_ID = process.env.RUNNER_TRACKING_ID',
    );
  });

  it('the two environments share no app', () => {
    const dev = uuids(job('deploy-dev'));
    const prod = uuids(job('deploy-production'));
    expect(new Set(dev).size).toBe(4);
    expect(prod).toEqual([
      'zm8n6umblcrh2fwc63kovgsy',
      'z3qlfy72byg0qoa6q5xhrlei',
      'igbi1jm7jbemui1w0cod9gcz',
      '55imqmqvimbkmdw4t7jrqccq',
    ]);
    expect(dev.filter((u) => prod.includes(u))).toEqual([]);
  });

  it('the dev web image shares no Traefik name with production and answers only dev hosts', () => {
    const docker = readFileSync(join(root, 'Dockerfile'), 'utf8');
    const stage = (name: string) =>
      (docker.split(`FROM web AS ${name}\n`)[1] ?? '').split(/^FROM /m)[0] ?? '';
    const names = (text: string) =>
      new Set([...text.matchAll(/traefik\.http\.(\w+\.[\w-]+)\./g)].map((m) => m[1]));
    const dev = names(stage('web-coolify-dev'));
    const prod = names(stage('web-coolify'));
    expect(dev.size).toBe(prod.size);
    expect([...dev].filter((n) => prod.has(n))).toEqual([]);
    const rules = [...stage('web-coolify-dev').matchAll(/\.rule="([^"]*)"/g)].map((m) => m[1]);
    expect(rules).toHaveLength(2);
    // without the build variable the extra host is a name that nobody can have
    expect(stage('web-coolify-dev')).toMatch(/^ARG DEV_EXTRA_HOST=panel-dev\.invalid$/m);
    for (const rule of rules) {
      // exact dev hosts only: this route outranks production's
      const [hosts = '', path] = (rule ?? '').split(' && ');
      expect(hosts).toMatch(
        /^\(Host\(`[a-z]+-dev\.[a-z.]+`\)( \|\| Host\(`([a-z]+-dev\.[a-z.]+|\$\{DEV_EXTRA_HOST\})`\))*\)$/,
      );
      expect(path).toMatch(/^PathRegexp\(/);
    }
  });

  it('the TLS edge gets unknown hosts even beside HTTPS routes that name no host', () => {
    const edge = readFileSync(join(root, 'infra/coolify/edge.yml'), 'utf8');
    const rule = /^\s*- traefik\.tcp\.routers\.superbaileys-edge\.rule=(.*)$/m.exec(edge)?.[1];
    // Traefik ranks HostSNI(`*`) below those routes; a regular expression does not count as one
    expect(rule).toBe('HostSNIRegexp(`.+`)');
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
      // one report for each Playwright project, beside the folder of its traces
      const [desktop, phone] = [join(dir, 'desktop.json'), join(dir, 'phone.json')];
      mkdirSync(join(dir, 'desktop'));
      const summary = join(dir, 'summary.md');
      writeFileSync(desktop, JSON.stringify({ suites: [] }));
      writeFileSync(phone, JSON.stringify(report));
      const r = spawnSync('node', [join(root, 'e2e/ci-summary.mjs'), dir], {
        encoding: 'utf8',
        env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
      });
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('::warning::Flaky browser tests: 2');
      expect(readFileSync(summary, 'utf8')).toContain('- [phone] chat.spec.ts › records');

      writeFileSync(phone, JSON.stringify({ suites: [] }));
      const clean = spawnSync('node', [join(root, 'e2e/ci-summary.mjs'), dir], {
        encoding: 'utf8',
      });
      expect(clean.status).toBe(0);
      expect(clean.stdout).not.toContain('::warning::');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

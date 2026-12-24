// 83-versioned-images (AD-103): what is published for a version, which channels move, and the script that runs
// an install. `docker` is a fake on the PATH; the job `images` runs the real thing (infra/images/smoke.sh).
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { installCompose } from '../../infra/install/generate.mjs';

const root = resolve(import.meta.dirname, '../..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const APPS = ['api', 'worker', 'wa-gateway', 'web'];

function git(cwd: string, ...args: string[]) {
  const as = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
  const r = spawnSync('git', [...as, ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/**
 * Images are files `<app>:<tag>` in $REGISTRY that hold "<revision> <version>". BROKEN is the answer of a
 * registry that fails. A volume exists when its name is in $VOLUMES.
 */
const fakeDocker = `#!/usr/bin/env bash
echo "$*" >> "$CALLS"
file() { echo "$REGISTRY/\${1##*superbaileys-}"; }
case "$1 $2" in
  'buildx imagetools')
    if [ "$3" = inspect ]; then
      [ -z "\${BROKEN:-}" ] || { echo "ERROR: $BROKEN" >&2; exit 1; }
      [ -f "$(file "$4")" ] || { echo "ERROR: $4: not found" >&2; exit 1; }
      read -r revision version < "$(file "$4")"
      case "$*" in *image.version*) echo "$version" ;; *) echo "$revision" ;; esac
    else
      cp "$(file "\${@: -1}")" "$(file "$7")"
    fi ;;
  'push -q') echo "$SHA $VERSION" > "$(file "$3")" ;;
  'pull -q') [ -f "$(file "$3")" ] ;;
  'image inspect') read -r _ version < "$(file "$5")"; echo "$version" ;;
  'run --rm') [ -z "\${FILES:-}" ] || tar -c -C "$FILES" . ;;
  'compose --project-directory') [ -z "\${NO_INFRA:-}" ] ;;
  'volume inspect') [[ " \${VOLUMES:-} " == *" $3 "* ]] ;;
esac
`;

describe('which channels a version moves (criterion 6)', () => {
  const channels = (VERSION: string, tags: string[]) => {
    const r = spawnSync('bash', [join(root, 'infra/images/channels.sh')], {
      encoding: 'utf8',
      input: `${tags.join('\n')}\n`,
      env: { PATH: process.env.PATH ?? '', VERSION },
    });
    return r.status === 0 ? r.stdout.trim().split('\n').filter(Boolean) : r.stderr;
  };
  it.each([
    ['v1.10.0', ['v1.9.0', 'v1.10.0'], ['stable', 'next']],
    ['v1.3.0-rc.1', ['v1.2.0', 'v1.3.0-rc.1'], ['next']],
    ['v1.3.0-rc.10', ['v1.3.0-rc.10', 'v1.3.0-rc.9'], ['next']],
    ['v1.2.1', ['v1.2.0', 'v1.2.1', 'v1.3.0-rc.1'], ['stable']],
    ['v1.3.0', ['v1.3.0-rc.10', 'v1.3.0'], ['stable', 'next']],
    ['v1.3.0-rc.2', ['v1.3.0', 'v1.3.0-rc.2'], []],
    ['v1.2.0', ['v1.2.0', 'v1.2.1'], []],
    ['v1.0.0', ['v1.0.0', 'v2', 'v9.9', 'nightly', 'v9.0.0-beta.1'], ['stable', 'next']],
  ])('%s among %j moves %j', (version, tags, moved) => {
    expect(channels(version, tags)).toEqual(moved);
  });
  it('refuses a version that is no tag', () => {
    expect(channels('v1.2.3', ['v1.2.2'])).toContain('::error::v1.2.3 is not a version tag');
    expect(channels('test-abc', ['v1.2.2'])).toContain('::error::');
  });
});

describe('with a fake registry', () => {
  let dir: string;
  let work: string;
  let sha: string;
  const image = (name: string) =>
    existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8').trim() : null;
  const calls = () =>
    existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8') : '';
  const env = (extra: Record<string, string> = {}) => ({
    PATH: `${dir}:${process.env.PATH}`,
    HOME: dir,
    CALLS: join(dir, 'calls'),
    REGISTRY: dir,
    ...extra,
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'images-'));
    writeFileSync(join(dir, 'docker'), fakeDocker);
    chmodSync(join(dir, 'docker'), 0o755);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  describe('publish.sh (criteria 5, 6)', () => {
    beforeEach(() => {
      work = join(dir, 'work');
      git(dir, 'init', '-q', '--bare', '-b', 'main', join(dir, 'remote.git'));
      git(dir, 'clone', '-q', join(dir, 'remote.git'), work);
      sha = commit('a');
      git(work, 'push', '-q', 'origin', 'HEAD:main');
      tag('v1.2.0');
    });
    const commit = (m: string) => {
      git(work, 'commit', '-q', '--allow-empty', '-m', m);
      return git(work, 'rev-parse', 'HEAD');
    };
    const tag = (name: string, ...args: string[]) => {
      git(work, 'tag', name, ...args);
      git(work, 'push', '-q', '-f', 'origin', name);
    };
    const publish = (VERSION = 'v1.2.0', extra: Record<string, string> = {}) => {
      const r = spawnSync('bash', [join(root, 'infra/images/publish.sh')], {
        cwd: work,
        encoding: 'utf8',
        env: env({ VERSION, SHA: sha, PREFIX: 'ghcr.io/x/superbaileys-', ...extra }),
      });
      return { code: r.status, out: r.stdout + r.stderr };
    };
    const pushes = () => calls().match(/^push/gm)?.length ?? 0;

    it('pushes the four images, then moves both channels, the api last', () => {
      expect(publish()).toMatchObject({ code: 0 });
      for (const app of APPS)
        for (const t of ['v1.2.0', 'stable', 'next'])
          expect(image(`${app}:${t}`)).toBe(`${sha} v1.2.0`);
      const moves = calls()
        .split('\n')
        .filter((c) => c.includes('create'));
      expect(moves).toHaveLength(8);
      expect(moves[3]).toContain('superbaileys-api:stable');
      expect(moves[7]).toContain('superbaileys-api:next');
    });

    it('a rerun keeps the images that are there and pushes only what is missing', () => {
      publish();
      rmSync(join(dir, 'web:v1.2.0'));
      expect(publish()).toMatchObject({ code: 0 });
      expect(pushes()).toBe(5);
    });

    it('an image of the version from another commit: error, nothing pushed', () => {
      writeFileSync(join(dir, 'web:v1.2.0'), `${'f'.repeat(40)} v1.2.0\n`);
      const r = publish();
      expect(r.code).toBe(1);
      expect(r.out).toContain('exists already, from the commit ffff');
      expect(pushes()).toBe(0);
    });

    it('a registry that fails is not read as "not there yet"', () => {
      publish();
      for (const BROKEN of ['unexpected status: 503 Service Unavailable', 'denied', 'i/o timeout'])
        expect(publish('v1.2.0', { BROKEN })).toMatchObject({ code: 1 });
      expect(pushes()).toBe(4);
    });

    it('a tag that moved, is gone, or is not on main: error, nothing pushed', () => {
      const side = commit('side');
      tag('v1.3.0');
      expect(publish('v1.3.0').out).toContain(`points at ${side}, not at the tested ${sha}`);
      expect(publish('v1.4.0').out).toContain('points at nothing');
      expect(publish('v1.3.0', { SHA: side }).out).toContain('v1.3.0 is not on main');
      expect(pushes()).toBe(0);
    });

    it('reads an annotated tag through to its commit', () => {
      tag('v1.2.1', '-m', 'notes');
      expect(publish('v1.2.1')).toMatchObject({ code: 0 });
    });

    it('a channel does not go back when the tag it came from was deleted', () => {
      tag('v1.3.0');
      publish('v1.3.0');
      git(work, 'push', '-q', 'origin', ':refs/tags/v1.3.0');
      expect(publish('v1.2.0')).toMatchObject({ code: 0 });
      expect(image('api:v1.2.0')).not.toBeNull();
      for (const t of ['stable', 'next']) expect(image(`api:${t}`)).toBe(`${sha} v1.3.0`);
    });

    it('a release candidate moves only `next`', () => {
      tag('v1.3.0-rc.1');
      publish('v1.3.0-rc.1');
      expect(image('api:next')).toBe(`${sha} v1.3.0-rc.1`);
      expect(image('api:stable')).toBeNull();
    });
  });

  describe('superbaileys.sh (criteria 7, 8, 12)', () => {
    let files: string;
    const changelog = (text: string) => writeFileSync(join(files, 'CHANGELOG.md'), text);
    const run = (args: string[], extra: Record<string, string> = {}) => {
      const r = spawnSync('bash', [join(dir, 'superbaileys.sh'), ...args], {
        encoding: 'utf8',
        env: env({ FILES: files, ...extra }),
      });
      return { code: r.status, out: r.stdout + r.stderr };
    };
    const settings = () =>
      Object.fromEntries(
        readFileSync(join(dir, '.env'), 'utf8')
          .split('\n')
          .filter((l) => /^\w+=/.test(l))
          .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
      );
    beforeEach(() => {
      // what an image has at /install
      files = join(dir, 'files');
      cpSync(join(root, 'infra/install'), files, { recursive: true });
      changelog('# Changelog\n\n## v1.3.0\n\n### Added\n\n- x\n\n## v1.2.0\n\n### Added\n\n- y\n');
      for (const f of ['superbaileys.sh', '.env.example'])
        copyFileSync(join(root, 'infra/install', f), join(dir, f));
      for (const app of APPS) {
        writeFileSync(join(dir, `${app}:v1.2.0`), 'c v1.2.0\n');
        writeFileSync(join(dir, `${app}:v1.3.0-rc.1`), 'c v1.3.0-rc.1\n');
      }
      writeFileSync(join(dir, 'api:stable'), 'c v1.2.0\n');
      writeFileSync(join(dir, 'api:next'), 'c v1.3.0-rc.1\n');
    });

    it('init writes the exact version and a different secret for each GENERATE', () => {
      expect(run(['init'])).toMatchObject({ code: 0, out: expect.stringContaining('Made .env') });
      const s = settings();
      expect(s.SUPERBAILEYS_VERSION).toBe('v1.2.0');
      const secrets = Object.values(s).filter((v) => /^[0-9a-f]{64}$/.test(v as string));
      expect(new Set(secrets).size).toBe(6);
      expect(Object.values(s)).not.toContain('GENERATE');
    });

    it('init touches neither an existing .env nor the data of another install', () => {
      writeFileSync(join(dir, '.env'), 'APP_SECRET=mine\n');
      expect(run(['init'])).toMatchObject({ code: 1 });
      expect(settings()).toEqual({ APP_SECRET: 'mine' });
      rmSync(join(dir, '.env'));
      const r = run(['init', 'next'], { VOLUMES: 'superbaileys_pgdata' });
      expect(r.code).toBe(1);
      expect(r.out).toContain('init next superbaileys-test');
      expect(existsSync(join(dir, '.env'))).toBe(false);
      expect(run(['init', 'next', 'sb-test'], { VOLUMES: 'superbaileys_pgdata' }).code).toBe(0);
      expect(settings()).toMatchObject({
        COMPOSE_PROJECT_NAME: 'sb-test',
        SUPERBAILEYS_VERSION: 'v1.3.0-rc.1',
      });
    });

    it('update refuses an older version and a missing image before anything stops', () => {
      run(['init', 'next']);
      const older = run(['update', 'stable']);
      expect(older).toMatchObject({ code: 1 });
      expect(older.out).toContain('v1.2.0 is older than v1.3.0-rc.1');
      writeFileSync(join(dir, 'api:v1.3.0'), 'c v1.3.0\n');
      const missing = run(['update', 'v1.3.0']);
      expect(missing).toMatchObject({ code: 1 });
      expect(missing.out).toContain('Nothing was changed');
      // the four are there, but not the Postgres, Redis or S3 of the new compose (review finding 3)
      for (const app of APPS) writeFileSync(join(dir, `${app}:v1.3.0`), 'c v1.3.0\n');
      expect(run(['update', 'v1.3.0'], { NO_INFRA: 'yes' }).out).toContain('Nothing was changed');
      expect(settings().SUPERBAILEYS_VERSION).toBe('v1.3.0-rc.1');
      expect(calls()).not.toMatch(/^compose (stop|up|down|run)/m);
    });

    it('update shows the breaking changes on the way and stops until --yes (108-release-notes criterion 7)', () => {
      run(['init', 'v1.2.0']);
      const breaks = (n: string) => `### Added\n\n- new\n\n### Breaking changes\n\n- breaks ${n}\n`;
      changelog(
        ['Unreleased: v1.11.0', 'v1.10.0', 'v1.3.0', 'v1.2.0']
          .map((v) => `## ${v}\n\n${breaks(v)}`)
          .join('\n'),
      );
      for (const v of ['v1.10.0', 'v1.11.0-rc.1', 'v1.12.0'])
        writeFileSync(join(dir, `api:${v}`), `c ${v}\n`);
      const r = run(['update', 'v1.10.0']);
      expect(r.code).toBe(1);
      expect(r.out).toContain('breaks v1.10.0');
      expect(r.out).toContain('breaks v1.3.0');
      expect(r.out).not.toMatch(/breaks (v1\.2\.0|Unrel)|- new/);
      expect(r.out).toContain('./superbaileys.sh update v1.10.0 --yes');
      // a candidate brings its section still unreleased; a version without a section is not taken for harmless
      expect(run(['update', 'v1.11.0-rc.1']).out).toContain('breaks Unreleased: v1.11.0');
      expect(run(['update', 'v1.12.0']).out).toContain('The notes of v1.12.0 are not in its files');
      expect(calls()).not.toMatch(/^compose/m);
      expect(settings().SUPERBAILEYS_VERSION).toBe('v1.2.0');
      // past the notes, it stops at the next check: three images of this version are missing
      for (const args of [
        ['v1.10.0', '--yes'],
        ['--yes', 'v1.10.0'],
      ])
        expect(run(['update', ...args]).out).toMatch(/^cannot pull .*web:v1\.10\.0/m);
      expect(run(['update', '--yse']).out).toContain('There is no option --yse');
    });

    it('init takes the files of the version it installs (review finding 4)', () => {
      const compose = join(dir, 'docker-compose.yml');
      writeFileSync(compose, 'of another version\n');
      run(['init', 'v1.2.0']);
      expect(readFileSync(compose, 'utf8')).toBe(read('infra/install/docker-compose.yml'));
    });

    it('a channel in .env becomes the version it has here (review finding 5)', () => {
      run(['init']);
      const file = join(dir, '.env');
      writeFileSync(file, readFileSync(file, 'utf8').replace('=v1.2.0', '=stable'));
      expect(run(['update', 'stable']).out).toContain('v1.2.0 runs already');
      expect(settings().SUPERBAILEYS_VERSION).toBe('v1.2.0');
    });

    it('restore refuses the backup of another install', () => {
      run(['init']);
      const other = join(dir, 'other');
      spawnSync('mkdir', [other]);
      for (const f of ['database.dump', 'files.tar']) writeFileSync(join(other, f), '');
      writeFileSync(join(other, '.env'), 'POSTGRES_PASSWORD=x\n');
      expect(run(['restore', other]).out).toContain('of another install');
      // no .env here, but the server runs an install of that name (review finding 1)
      rmSync(join(dir, '.env'));
      const live = run(['restore', other], { VOLUMES: 'superbaileys_pgdata' });
      expect(live.out).toContain('already has the data of an install named superbaileys');
      expect(existsSync(join(dir, '.env'))).toBe(false);
      expect(run(['restore', 'nowhere']).out).toContain('Name the folder of a backup');
      expect(calls()).not.toMatch(/^compose/m);
    });
  });
});

describe('the files of an install (criterion 9)', () => {
  it('the compose is what the generator makes of the root one', () => {
    // red after a change of docker-compose.yml: run `node infra/install/generate.mjs`
    expect(read('infra/install/docker-compose.yml')).toBe(installCompose());
  });

  it('every setting of .env.example is read by the compose', () => {
    const compose = read('infra/install/docker-compose.yml');
    const names = [...read('infra/install/.env.example').matchAll(/^(\w+)=/gm)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(8);
    for (const name of names.filter((n) => n !== 'COMPOSE_PROJECT_NAME'))
      expect(compose).toContain(`\${${name}:`);
  });
});

describe('the job `images` (criteria 1 to 4)', () => {
  const ci = read('.github/workflows/ci.yml');
  const job = ci.split(/^ {2}images:$/m)[1]?.split(/^ {2}[\w-]+:$/m)[0] ?? '';
  it('publishes a version only after production runs it, and only on the push of a tag', () => {
    expect(job).toContain('needs: [verify, e2e, update, deploy-production]');
    expect(job).toContain("needs.deploy-production.outputs.deployed == 'true'");
    expect(job).toMatch(/- name: Publish\n\s+if: github\.event_name == 'push'/);
    expect(job.indexOf('smoke.sh')).toBeLessThan(job.indexOf('docker login'));
    expect(job.match(/docker login|publish\.sh$/gm)).toHaveLength(2);
    expect(ci.match(/packages: write/g)).toHaveLength(1);
  });
  it('only the Release waits for it (108-release-notes criterion 5)', () => {
    expect(ci.match(/needs: \[.*images.*\]/g)).toEqual(['needs: [deploy-production, images]']);
  });
});

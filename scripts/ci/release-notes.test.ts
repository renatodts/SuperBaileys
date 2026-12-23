// 108-release-notes (AD-127): the text of a GitHub Release comes from CHANGELOG.md. `curl` is a fake on the PATH.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');
const SOURCE = 'https://github.com/x/y';
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'notes-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function notes(version: string, text: string, env: Record<string, string> = { SOURCE }) {
  const file = join(dir, 'CHANGELOG.md');
  writeFileSync(file, text);
  const r = spawnSync('bash', [join(root, 'infra/release/notes.sh'), version, file], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const change = '### Added\n\n- new\n';

describe('notes.sh', () => {
  it('gives the section of that version alone, headings one level up, and the link to the version before', () => {
    const text = `# Changelog\n\n## Unreleased: v1.1.11\n\n${change}\n## v1.1.10\n\nIntro.\n\n### Breaking changes\n\n- **Look.** At\n  this.\n\n### Fixed\n\n- bug\n\n## v1.1.1\n\n${change}`;
    expect(notes('v1.1.10', text)).toEqual({
      code: 0,
      err: '',
      out: `Intro.\n\n## Breaking changes\n\n- **Look.** At\n  this.\n\n## Fixed\n\n- bug\n\n[Every change since v1.1.1](${SOURCE}/compare/v1.1.1...v1.1.10)\n`,
    });
    // the first version has nothing to compare with; no breaking changes, no heading
    expect(notes('v1.1.1', text).out).toBe('## Added\n\n- new\n');
  });

  it.each([
    ['no section', `## v1.0.0\n\n${change}`],
    ['still unreleased', `## Unreleased: v1.1.0\n\n${change}`],
    ['two sections', `## v1.1.0\n\n${change}\n## v1.1.0\n\n${change}`],
    ['an empty section', `## v1.1.0\n\n## v1.0.0\n\n${change}`],
    ['text and no list', '## v1.1.0\n\nSoon.\n'],
    ['an empty heading', `## v1.1.0\n\n### Breaking changes\n\n${change}`],
    ['another heading', '## v1.1.0\n\n### Breaking Changes\n\n- x\n'],
    ['another level', '## v1.1.0\n\n#### Added\n\n- x\n'],
    ['a longer version', `## v1.1.01\n\n${change}`],
  ])('refuses %s', (_, text) => {
    const r = notes('v1.1.0', text);
    expect(r).toMatchObject({ code: 1, out: '' });
    expect(r.err).toContain('::error::');
  });

  it('refuses what is no version', () => {
    expect(notes('v1.1.0-rc.1', `## v1.1.0-rc.1\n\n${change}`).code).toBe(1);
  });
});

describe('CHANGELOG.md (criterion 6)', () => {
  const text = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
  const titles = [...text.matchAll(/^## (.*)$/gm)].map((m) => m[1] ?? '');
  it('has a section that can be published for each version, newest first, and one draft at most, at the top', () => {
    const versions = titles.map((t) => t.replace(/^Unreleased: /, ''));
    expect(titles.slice(1).filter((t) => t.startsWith('Unreleased'))).toEqual([]);
    // the text is also read in a Release and in the folder of an install, where a relative link leads nowhere
    expect(text).not.toMatch(/\]\((?!https:)/);
    for (const v of versions)
      expect(notes(v, text.replace('## Unreleased: ', '## ')), v).toMatchObject({ code: 0 });
    const number = (v: string) =>
      v
        .slice(1)
        .split('.')
        .reduce((sum, n) => sum * 1000 + Number(n), 0);
    expect(versions).toEqual([...versions].sort((a, b) => number(b) - number(a)));
  });
});

describe('the job `release` (criterion 5)', () => {
  const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
  const step = (ci.split(/^ {6}- name: Create the GitHub Release$/m)[1] ?? '').split(
    /^ {8}run: \|$/m,
  )[1];
  const script = (step ?? '').replace(/^ {10}/gm, '');
  const release = (there: string) => {
    writeFileSync(
      join(dir, 'curl'),
      `#!/usr/bin/env bash
if [[ "$*" == *"-X POST"* ]]; then
  while [ $# -gt 0 ]; do case "$1" in -d) echo "$2" > "$SENT" ;; -o) echo '{"html_url":"made"}' > "$2" ;; esac; shift; done
else printf ${there}; fi
`,
    );
    chmodSync(join(dir, 'curl'), 0o755);
    const r = spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        SENT: join(dir, 'sent'),
        GITHUB_STEP_SUMMARY: join(dir, 'summary'),
        GITHUB_API_URL: 'https://api',
        GH_REPO: 'x/y',
        GH_TOKEN: 't',
        TAG: 'v0.1.0',
        SOURCE,
      },
    });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  beforeEach(() => {
    mkdirSync(join(dir, 'infra/release'), { recursive: true });
    copyFileSync(join(root, 'infra/release/notes.sh'), join(dir, 'infra/release/notes.sh'));
    chmodSync(join(dir, 'infra/release/notes.sh'), 0o755);
    writeFileSync(join(dir, 'CHANGELOG.md'), `## v0.1.0\n\n${change}`);
  });

  it('sends the notes of the version, and an older version never becomes the latest', () => {
    expect(release('404')).toMatchObject({ code: 0, out: 'made\n' });
    const sent = JSON.parse(readFileSync(join(dir, 'sent'), 'utf8'));
    expect(sent).toMatchObject({ tag_name: 'v0.1.0', name: 'v0.1.0', make_latest: 'legacy' });
    expect(sent.body).toBe('## Added\n\n- new');
    expect(readFileSync(join(dir, 'summary'), 'utf8')).toContain('## Added');
  });

  it('a rerun leaves the Release that is there', () => {
    expect(release('200').out).toContain('already exists');
    expect(() => readFileSync(join(dir, 'sent'))).toThrow();
  });
});

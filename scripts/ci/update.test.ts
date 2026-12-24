// 126-update-test (AD-147): which version an update is tested from, and what makes that test fail. The job itself
// runs infra/images/update.mjs with the real services.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { compareRows, compareSeen, parseAccepted } from '../../infra/images/update-data.mjs';

const root = resolve(import.meta.dirname, '../..');

describe('the version before (criterion 4)', () => {
  /** `published` are the image names that the registry has; `broken` is the answer of one that fails. */
  function previous(tags: string[], published: string[], VERSION = '', broken = '') {
    const dir = mkdtempSync(join(tmpdir(), 'previous-'));
    writeFileSync(
      join(dir, 'docker'),
      `#!/usr/bin/env bash
[ -z "$BROKEN" ] || { echo "ERROR: $BROKEN" >&2; exit 1; }
[[ " $PUBLISHED " == *" \${4#x/} "* ]] || { echo "ERROR: $4: not found" >&2; exit 1; }
`,
    );
    chmodSync(join(dir, 'docker'), 0o755);
    const r = spawnSync('bash', [join(root, 'infra/images/previous.sh')], {
      encoding: 'utf8',
      input: `${tags.join('\n')}\n`,
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        PREFIX: 'x/',
        VERSION,
        BROKEN: broken,
        PUBLISHED: published.join(' '),
      },
    });
    rmSync(dir, { recursive: true, force: true });
    return r.status === 0 ? r.stdout.trim() : r.stderr;
  }
  const all = (...versions: string[]) =>
    versions.flatMap((v) => ['api', 'worker', 'wa-gateway', 'web'].map((app) => `${app}:${v}`));
  const tags = ['v0.9.0', 'v0.10.0', 'v0.11.0-rc.1', 'v0.11.0', 'nightly'];

  it.each([
    ['v0.10.0', 'v0.9.0'],
    ['v0.11.0', 'v0.10.0'],
    ['v0.11.0-rc.1', 'v0.10.0'],
    // by hand
    ['', 'v0.11.0'],
  ])('%j is updated from %s', (version, from) => {
    expect(previous(tags, all('v0.9.0', 'v0.10.0', 'v0.11.0'), version)).toBe(from);
  });
  it('passes over a version that has not all its images', () => {
    expect(previous(tags, [...all('v0.9.0'), 'worker:v0.10.0'], 'v0.11.0')).toBe('v0.9.0');
  });
  it('fails when no version is published or the registry does not answer', () => {
    expect(previous(tags, [], 'v0.11.0')).toContain('::error::no published version');
    expect(previous(tags, all('v0.9.0'), 'v0.9.0')).toContain('::error::no published version');
    expect(previous(tags, all('v0.10.0'), 'v0.11.0', 'timeout')).toContain('::error::cannot read');
  });
});

describe('what an update may change (criterion 9)', () => {
  const table = (rows: Record<string, unknown>[], columns = ['id', 'name', 'seen']) => ({
    key: ['id'],
    columns,
    rows,
  });
  const before = {
    people: table([
      { id: 'a', name: 'Ana', seen: 1 },
      { id: 'b', name: 'Bia', seen: 1 },
    ]),
  };
  const compare = (after: object, lines = '', ignore: string[] = []): string[] =>
    compareRows(before, after, { accepted: parseAccepted(lines), from: 'v0.1.0', ignore }).problems;
  const lost = { people: table([{ id: 'a', name: 'Ana', seen: 1 }]) };
  const changed = {
    people: table([
      { id: 'a', name: 'Ana', seen: 1 },
      { id: 'b', name: null, seen: 1 },
    ]),
  };

  it('accepts the same rows with new ones and new columns', () => {
    const more = table([...before.people.rows, { id: 'c' }], ['id', 'name', 'seen', 'new']);
    expect(compare({ people: more, other: table([]) })).toEqual([]);
  });
  it('names a lost row, a changed column, a gone table and a gone column', () => {
    expect(compare(lost)).toEqual(['people: 1 of 2 rows are gone, as ["b"]']);
    expect(compare(changed)).toEqual([
      'people.name: 1 of 2 rows have another value, as ["b"]: "Bia" is now null',
    ]);
    expect(compare({})[0]).toContain('people: the version before cannot read it');
    expect(compare({ people: table(before.people.rows, ['id', 'name']) })).toEqual([
      'people.seen: the version before cannot read it any more',
    ]);
  });
  it('accepts only the exact line of the version it updates from', () => {
    expect(compare(changed, 'v0.1.0 changed people.name why')).toEqual([]);
    expect(compare(changed, 'written people.name why')).toEqual([]);
    expect(compare(changed, 'v0.0.9 changed people.name why')).toHaveLength(1);
    expect(compare(changed, 'written people.seen why')).toHaveLength(1);
    // a column that may change does not hide a lost row
    expect(compare(lost, 'written people.name why')).toHaveLength(1);
    expect(compare(lost, 'v0.1.0 removed people why')).toEqual([]);
  });
  it('refuses a line that nothing needs, but not of what the services write', () => {
    expect(compare(before, 'v0.1.0 changed people.name why')[0]).toContain('nothing needs');
    expect(compare(before, 'written people.name why')).toEqual([]);
  });
  it('ignores the values of a row that the test changed, never its loss', () => {
    expect(compare(changed, '', ['b'])).toEqual([]);
    expect(compare(lost, '', ['b'])).toHaveLength(1);
  });
  it('fails with nothing to compare', () => {
    const { problems } = compareRows({ people: table([]) }, { people: table([]) }, {});
    expect(problems).toEqual(['there was no row to compare']);
  });
  it('reads the accepted list of the repository, and refuses a line without a reason', () => {
    const text = readFileSync(join(root, 'infra/images/update-accepted.txt'), 'utf8');
    const lines = parseAccepted(text);
    expect(lines.length).toBeGreaterThan(0);
    // numbers that the update switches off must never pass
    expect(lines.map((l: { column: string }) => l.column)).not.toContain('desired_state');
    for (const line of ['written people.name', 'v0.1.0 changed people why', 'written * why'])
      expect(() => parseAccepted(line)).toThrow('cannot read');
  });
});

describe('what each person sees (criterion 7)', () => {
  const lists = {
    workspaces: ['w admin'],
    conversations: ['c'],
    messages: ['m'],
    contacts: ['p'],
    numbers: ['n'],
    flows: ['f'],
    deals: ['d'],
  };
  const seen = (more: object) =>
    compareSeen({ ana: lists }, { ana: { ...lists, ...more } }).problems;

  it('is the same, and only messages may be new', () => {
    expect(seen({ messages: ['m', 'm2'] })).toEqual([]);
    expect(seen({ conversations: [] })).toEqual(['ana lost 1 of 1 conversations, as "c"']);
    expect(seen({ workspaces: ['w agent'] })[0]).toBe('ana lost 1 of 1 workspaces, as "w admin"');
    expect(seen({ conversations: ['c', 'x'] })).toEqual(['ana sees 1 conversations more, as "x"']);
  });
  it('fails when nobody saw something before', () => {
    const none = { ana: { ...lists, deals: [] } };
    expect(compareSeen(none, none).problems[0]).toContain('nobody saw any deals');
  });
});

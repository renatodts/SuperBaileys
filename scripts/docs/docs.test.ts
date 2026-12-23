import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  anchors,
  checkAgentsCoverage,
  checkArchitecture,
  checkDecisionIndex,
  checkDocTable,
  checkLinks,
  checkRootAgents,
  queueNames,
  type Repo,
  slug,
  stripFences,
} from './checks';
import { checkCode, checkCss, checkHash, checkMarkdown, portuguese } from './english';

// 19-agent-docs (AD-039): the rules on samples first, then the same rules on the repository.

function fakeRepo(files: Record<string, string>, dirs: string[] = []): Repo {
  return {
    read: (p) => files[p],
    exists: (p) => p in files || dirs.includes(p),
  };
}

describe('slug and anchors', () => {
  it('follows GitHub: lower case, punctuation dropped, spaces to dashes, duplicates numbered', () => {
    expect(slug('Tenant isolation')).toBe('tenant-isolation');
    expect(slug('WhatsApp numbers (Baileys gateway)')).toBe('whatsapp-numbers-baileys-gateway');
    expect(slug('Shape - the path')).toBe('shape---the-path');
    expect(slug('`pnpm e2e` runs')).toBe('pnpm-e2e-runs');
    expect(slug('Automações de IA')).toBe('automações-de-ia');
    const a = anchors('# T\n## Notes\n```\n## not a heading\n```\n## Notes\n');
    expect([...a]).toEqual(['t', 'notes', 'notes-1']);
  });
});

describe('checkLinks (criteria 6, 7)', () => {
  const repo = fakeRepo(
    {
      'README.md': '# R\n## Tenant isolation\n',
      '.specs/STATE.md': '# S\n## Decisions\n',
      'docs/a.md': '',
    },
    ['docs', 'apps/api'],
  );
  it('passes existing files, parent paths, anchors and other sites', () => {
    const md =
      '[r](../README.md) [t](../README.md#tenant-isolation) [s](../.specs/STATE.md#decisions) [w](https://example.com) [d](../apps/api)';
    expect(checkLinks('docs/a.md', md, repo)).toEqual([]);
  });
  it('fails a missing file and a missing anchor, naming both', () => {
    const errors = checkLinks('AGENTS.md', '[x](docs/nope.md)\n[y](README.md#tenant)', repo);
    expect(errors).toEqual([
      'AGENTS.md:1: link to missing file docs/nope.md',
      'AGENTS.md:2: README.md has no heading for #tenant',
    ]);
  });
  it('ignores links inside code', () => {
    expect(checkLinks('AGENTS.md', '`[x](nope.md)`\n```\n[y](nope.md)\n```', repo)).toEqual([]);
  });
});

describe('checkDecisionIndex (criterion 5)', () => {
  const state = '| ID | D |\n| --- | --- |\n| AD-001 | a |\n| AD-039 | b |\n';
  it('passes when every id is listed once', () => {
    expect(checkDecisionIndex(state, '- AD-001 a\n- AD-039 b')).toEqual([]);
  });
  it('fails an id missing from the index, an extra id and a duplicate', () => {
    expect(checkDecisionIndex(state, '- AD-001\n- AD-040')).toEqual([
      'AD-039 missing from docs/decisions.md',
      'AD-040 is in docs/decisions.md but not in .specs/STATE.md',
    ]);
    expect(checkDecisionIndex(state, '- AD-001\n- AD-039\n- AD-039')).toEqual([
      'AD-039 is listed 2 times in docs/decisions.md',
    ]);
  });
});

describe('checkAgentsCoverage (criterion 8)', () => {
  it('names a unit with package.json and no AGENTS.md', () => {
    const repo = fakeRepo({ 'apps/api/AGENTS.md': '' });
    expect(checkAgentsCoverage(['apps/api', 'packages/db'], repo)).toEqual([
      'packages/db has a package.json and no AGENTS.md',
    ]);
  });
});

describe('checkRootAgents (criteria 1, 11, 26)', () => {
  const repo = fakeRepo({ 'docs/a.md': '# A\n## Shape\n' }, ['apps/api']);
  const glob = (p: string) => (p === 'apps/*/AGENTS.md' ? ['apps/api/AGENTS.md'] : []);
  const good =
    '# P\n\nSummary.\n\n## Read this first\n\n| Task | Read |\n| --- | --- |\n| any | `docs/a.md`, `apps/*/AGENTS.md`, `pnpm verify` |\n';
  it('passes a first section table whose paths exist', () => {
    expect(checkRootAgents(good, repo, glob)).toEqual([]);
  });
  it('fails a missing path, a glob with no match, another first section and length', () => {
    const bad =
      '# P\n## Rules\n## Read this first\n| T | R |\n| a | `docs/b.md`, `packages/*/AGENTS.md`, `docs/a.md#shape`, `docs/a.md#gone` |\n';
    expect(checkRootAgents(bad, repo, glob)).toEqual([
      'AGENTS.md: the first section must be "## Read this first"',
      'AGENTS.md "Read this first": docs/b.md does not exist',
      'AGENTS.md "Read this first": packages/*/AGENTS.md does not exist',
      'AGENTS.md "Read this first": docs/a.md has no heading for #gone',
    ]);
    expect(checkRootAgents(`${good}${'x\n'.repeat(150)}`, repo, glob)[0]).toMatch(/at most 150/);
  });
});

describe('checkDocTable (criterion 27)', () => {
  it('passes a purpose line and a table linking every section', () => {
    const md =
      '# T\n\nWhy.\n\n| Section | What |\n| --- | --- |\n| [Shape](#shape) | x |\n\n## Shape\n';
    expect(checkDocTable('docs/t.md', md)).toEqual([]);
  });
  it('fails no table, a dead anchor and an unlinked section', () => {
    expect(checkDocTable('docs/t.md', '# T\n\nWhy.\n\n## Shape\n')).toEqual([
      'docs/t.md: no "| Section |" table under the title',
    ]);
    const md = '# T\nWhy.\n| Section |\n| --- |\n| [G](#gone) |\n## Shape\n';
    expect(checkDocTable('docs/t.md', md)).toEqual([
      'docs/t.md: section table links #gone, which is not a heading',
      'docs/t.md: section table does not link "## Shape"',
    ]);
  });
});

describe('queueNames and checkArchitecture (criterion 28)', () => {
  const src = [
    "export const BOT_QUEUE = 'bot-events';\nexport const WA_QUEUES = {\n  inbound: 'wa-inbound',\n} as const;",
    'export const waSendQueueName = (numberId: string) => `wa-send-${numberId}`;',
  ];
  it('reads constants, QUEUES objects and per-number families', () => {
    expect(queueNames(src)).toEqual(['bot-events', 'wa-inbound', 'wa-send-<numberId>']);
  });
  it('names a queue or unit the drawing lacks', () => {
    const arch = 'apps/api reads `bot-events` and `wa-send-<numberId>`';
    expect(checkArchitecture(arch, queueNames(src), ['apps/api', 'packages/db'])).toEqual([
      'docs/architecture.md does not name queue wa-inbound',
      'docs/architecture.md does not name packages/db',
    ]);
  });
  it('does not take a longer name or a file name for a queue (review F1)', () => {
    const arch =
      '`wa-send-expiry`, `wa-media-expiry`, apps/worker/src/bot-ai.ts, `bot-ai-<runId>-<turn>`, packages/aix';
    const qs = ['bot-ai', 'wa-media-<numberId>', 'wa-send-<numberId>'];
    expect(checkArchitecture(arch, qs, ['packages/ai'])).toEqual([
      'docs/architecture.md does not name queue bot-ai',
      'docs/architecture.md does not name queue wa-media-<numberId>',
      'docs/architecture.md does not name queue wa-send-<numberId>',
      'docs/architecture.md does not name packages/ai',
    ]);
  });
});

describe('Portuguese in the repository (95-english-terms 13)', () => {
  it('knows accents and common words, and leaves out names, addresses and tokens', () => {
    expect(portuguese('/** "Salvar" sends the opções. */')).toEqual(['Salvar', 'opções']);
    expect(
      portuguese('In São Paulo `{{nome}}` and `venda` of loja.example.com, https://x.test/pedido'),
    ).toEqual([]);
  });
  it('reads comments and test names of code, never its strings', () => {
    const code = [
      "const label = 'Salvar'; // Salvar",
      'const x = <p>// Enviar {y} // Enviar</p>;',
      '/*',
      ' * Enviar */',
      "it.each([1])('mostra a mensagem', () => { say('mensagem'); /* fila */ });",
      'it(`envia ${x} sem mensagem`, f);',
      "test.each(all)('a ' + 'pedido', f);",
    ].join('\n');
    expect(checkCode('a.tsx', code)).toEqual([
      'a.tsx:1: Salvar',
      'a.tsx:4: Enviar',
      'a.tsx:5: mensagem',
      'a.tsx:5: fila',
      'a.tsx:6: mensagem',
      'a.tsx:7: pedido',
    ]);
  });
  it('reads the comments of CSS and of files with #, and markdown', () => {
    expect(checkCss('a.css', 'a[data-label="Ações"] {}\n/* a\n fila */')).toEqual([
      'a.css:3: fila',
    ]);
    expect(checkHash('a.yml', "run: echo 'fila'#x\n  y: 1 # fila")).toEqual(['a.yml:2: fila']);
    expect(checkMarkdown('a.md', stripFences('```\nfila\n```\nthe fila, `a\nfila`'))).toEqual([
      'a.md:4: fila',
    ]);
  });
});

// ---- the repository ----

const root = join(import.meta.dirname, '..', '..');
const SKIP = new Set(['node_modules', '.git', '.next', 'dist', '.turbo', 'coverage']);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(join(root, dir))) {
    if (SKIP.has(name)) continue;
    const rel = dir ? `${dir}/${name}` : name;
    if (statSync(join(root, rel)).isDirectory()) walk(rel, out);
    else out.push(rel);
  }
  return out;
}

const repo: Repo = {
  read: (p) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : undefined),
  exists: (p) => existsSync(join(root, p)),
};
const units = ['apps', 'packages']
  .flatMap((top) => readdirSync(join(root, top)).map((d) => `${top}/${d}`))
  .concat('e2e')
  .filter((u) => existsSync(join(root, u, 'package.json')))
  .sort();
const all = walk('');
const globRe = (p: string) =>
  new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]+')}$`);
const glob = (p: string) => all.filter((f) => globRe(p).test(f));
const docFiles = all.filter((f) => f.startsWith('docs/') && f.endsWith('.md'));
const agentFiles = all.filter((f) => f === 'AGENTS.md' || f.endsWith('/AGENTS.md'));
/** What git would commit: a file of the machine, like a local note, is nobody's to translate. */
const tracked = () =>
  execFileSync('git', ['ls-files', '-zco', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
const read = (p: string) => repo.read(p) ?? '';

describe('the repository docs', () => {
  it('has an AGENTS.md for every app and package (criterion 8)', () => {
    expect(checkAgentsCoverage(units, repo)).toEqual([]);
  });
  it('root AGENTS.md routes first, within 150 lines, to paths that exist (criteria 1, 11, 26)', () => {
    expect(checkRootAgents(read('AGENTS.md'), repo, glob)).toEqual([]);
  });
  it('every relative link and anchor resolves (criteria 6, 7)', () => {
    const errors = [...agentFiles, ...docFiles].flatMap((f) => checkLinks(f, read(f), repo));
    expect(errors).toEqual([]);
  });
  it('docs/decisions.md lists every AD of STATE.md once (criterion 5)', () => {
    expect(checkDecisionIndex(read('.specs/STATE.md'), read('docs/decisions.md'))).toEqual([]);
  });
  it('every docs/ file opens with a purpose line and a section table (criterion 27)', () => {
    expect(docFiles.length).toBeGreaterThan(0);
    expect(docFiles.flatMap((f) => checkDocTable(f, read(f)))).toEqual([]);
  });
  it('docs/architecture.md names every queue and unit (criterion 28)', () => {
    const shared = readdirSync(join(root, 'packages/shared/src'))
      .filter((f) => f.endsWith('.ts'))
      .map((f) => read(relative(root, join(root, 'packages/shared/src', f))));
    const queues = queueNames(shared);
    expect(queues.length).toBeGreaterThan(5);
    expect(checkArchitecture(read('docs/architecture.md'), queues, units)).toEqual([]);
  });
  it('is in English: comments, test names and markdown (AD-041, 95-english-terms 13)', () => {
    // `.specs/` is history, translated apart; an applied migration never changes; the map of the
    // tools' old names is made of them
    const skip = /^\.specs\/|\/migrations\/|\/tool-names(\.test)?\.ts$|^scripts\/docs\/|\.d\.ts$/;
    const errors = tracked()
      .filter((f) => !skip.test(f))
      .flatMap((f) => {
        if (/\.(ts|tsx|mjs|js)$/.test(f)) return checkCode(f, read(f));
        if (f.endsWith('.md')) return checkMarkdown(f, stripFences(read(f)));
        if (f.endsWith('.css')) return checkCss(f, read(f));
        return /\.(ya?ml|sh|example)$|Dockerfile/.test(f) ? checkHash(f, read(f)) : [];
      });
    expect(errors).toEqual([]);
  }, 60_000);
});

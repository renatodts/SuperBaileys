/**
 * Doc checks for agents (19-agent-docs, AD-039). Pure functions over file contents, so the rules
 * are tested on samples (`docs.test.ts`) and run on the real repository by the same suite.
 */

/** Markdown with fenced code blocks blanked out (line numbers kept). */
export function stripFences(md: string): string {
  let inFence = false;
  return md
    .split('\n')
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        return '';
      }
      return inFence ? '' : line;
    })
    .join('\n');
}

/** GitHub's anchor for a heading text: lower case, punctuation dropped, spaces to `-`. */
export function slug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/`/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

/** Every anchor a markdown file offers (duplicates get `-1`, `-2` like GitHub). */
export function anchors(md: string): Set<string> {
  const out = new Set<string>();
  const seen = new Map<string, number>();
  for (const line of stripFences(md).split('\n')) {
    const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (!m?.[1]) continue;
    const base = slug(m[1]);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n === 0 ? base : `${base}-${n}`);
  }
  return out;
}

export interface Link {
  target: string;
  line: number;
}

/** Markdown links `[text](target)` outside fences and inline code. */
export function links(md: string): Link[] {
  const out: Link[] = [];
  stripFences(md)
    .split('\n')
    .forEach((raw, i) => {
      const line = raw.replace(/`[^`]*`/g, '');
      for (const m of line.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
        if (m[1]) out.push({ target: m[1], line: i + 1 });
      }
    });
  return out;
}

/** Normalise `a/b/../c` style paths (posix, repository-relative). */
export function joinPath(fromFile: string, target: string): string {
  const parts = fromFile.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

export interface Repo {
  /** Repository-relative file path -> content, for the markdown files read. */
  read(path: string): string | undefined;
  /** True when the path is an existing file or directory. */
  exists(path: string): boolean;
}

/** Broken relative links and anchors of one markdown file (criteria 6, 7). */
export function checkLinks(file: string, md: string, repo: Repo): string[] {
  const errors: string[] = [];
  for (const { target, line } of links(md)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue; // https:, mailto:, ...
    const [pathPart = '', anchor] = target.split('#');
    const dest = pathPart === '' ? file : joinPath(file, decodeURI(pathPart));
    if (!repo.exists(dest)) {
      errors.push(`${file}:${line}: link to missing file ${target}`);
      continue;
    }
    if (anchor && dest.endsWith('.md')) {
      const content = repo.read(dest);
      if (content !== undefined && !anchors(content).has(anchor.toLowerCase())) {
        errors.push(`${file}:${line}: ${dest} has no heading for #${anchor}`);
      }
    }
  }
  return errors;
}

/** AD ids of the Decisions table of STATE.md. */
export function stateDecisionIds(state: string): string[] {
  return [...state.matchAll(/^\|\s*(AD-\d{3})\s*\|/gm)].map((m) => m[1] as string);
}

/** Both directions of the AD index (criterion 5). */
export function checkDecisionIndex(state: string, index: string): string[] {
  const inState = new Set(stateDecisionIds(state));
  const counts = new Map<string, number>();
  for (const m of stripFences(index).matchAll(/\bAD-\d{3}\b/g)) {
    counts.set(m[0], (counts.get(m[0]) ?? 0) + 1);
  }
  const errors: string[] = [];
  for (const id of inState) {
    if (!counts.has(id)) errors.push(`${id} missing from docs/decisions.md`);
  }
  for (const [id, n] of counts) {
    if (!inState.has(id)) errors.push(`${id} is in docs/decisions.md but not in .specs/STATE.md`);
    else if (n > 1) errors.push(`${id} is listed ${n} times in docs/decisions.md`);
  }
  return errors;
}

/** Units (dirs with package.json) lacking an AGENTS.md (criterion 8). */
export function checkAgentsCoverage(units: string[], repo: Repo): string[] {
  return units
    .filter((u) => !repo.exists(`${u}/AGENTS.md`))
    .map((u) => `${u} has a package.json and no AGENTS.md`);
}

/** The section of a markdown file under `## <name>`, up to the next `##`. */
export function section(md: string, name: string): string {
  const lines = stripFences(md).split('\n');
  const start = lines.findIndex((l) => l.trim() === `## ${name}`);
  if (start < 0) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^##\s/.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n');
}

/**
 * Root AGENTS.md (criteria 1, 11, 26): `## Read this first` is the first `##` section, and every
 * backticked path in its table exists (a `*` glob needs one match).
 */
export function checkRootAgents(
  md: string,
  repo: Repo,
  glob: (pattern: string) => string[],
  maxLines = 150,
): string[] {
  const errors: string[] = [];
  const lines = md.replace(/\n$/, '').split('\n');
  if (lines.length > maxLines) {
    errors.push(`AGENTS.md has ${lines.length} lines (at most ${maxLines})`);
  }
  const firstH2 = stripFences(md)
    .split('\n')
    .find((l) => /^##\s/.test(l));
  if (firstH2?.trim() !== '## Read this first') {
    errors.push('AGENTS.md: the first section must be "## Read this first"');
  }
  const table = section(md, 'Read this first');
  if (!/^\|/m.test(table)) errors.push('AGENTS.md: "## Read this first" has no table');
  for (const row of table.split('\n').filter((l) => l.startsWith('|'))) {
    for (const m of row.matchAll(/`([^`\s]+)`/g)) {
      const [raw = '', anchor] = (m[1] as string).split('#');
      const p = raw.replace(/\/$/, '');
      if (!/[/.]/.test(p) || p.startsWith('pnpm')) continue; // not a path
      const ok = p.includes('*') ? glob(p).length > 0 : repo.exists(p);
      if (!ok) {
        errors.push(`AGENTS.md "Read this first": ${p} does not exist`);
        continue;
      }
      const content = anchor && p.endsWith('.md') ? repo.read(p) : undefined;
      if (anchor && content !== undefined && !anchors(content).has(anchor.toLowerCase())) {
        errors.push(`AGENTS.md "Read this first": ${p} has no heading for #${anchor}`);
      }
    }
  }
  return errors;
}

/**
 * A docs/ file opens with a purpose line and a section table right under its title, and the table
 * links every `##` heading by an anchor the file has (criterion 27).
 */
export function checkDocTable(file: string, md: string): string[] {
  const lines = stripFences(md).split('\n');
  const title = lines.findIndex((l) => /^#\s/.test(l));
  const firstH2 = lines.findIndex((l) => /^##\s/.test(l));
  const head = lines.slice(title + 1, firstH2 < 0 ? undefined : firstH2);
  const errors: string[] = [];
  if (title < 0) return [`${file}: no "# " title`];
  const purpose = head.find((l) => l.trim() !== '' && !l.startsWith('|'));
  if (!purpose) errors.push(`${file}: no purpose line under the title`);
  const tableLines = head.filter((l) => l.startsWith('|'));
  if (!/^\|\s*Section\s*\|/i.test(tableLines[0] ?? '')) {
    errors.push(`${file}: no "| Section |" table under the title`);
    return errors;
  }
  const own = anchors(md);
  const linked = new Set<string>();
  for (const l of tableLines) {
    for (const m of l.matchAll(/\]\(#([^)]+)\)/g)) {
      const a = (m[1] as string).toLowerCase();
      linked.add(a);
      if (!own.has(a)) errors.push(`${file}: section table links #${a}, which is not a heading`);
    }
  }
  for (const l of lines.slice(firstH2 < 0 ? lines.length : firstH2)) {
    const m = /^##\s+(.+?)\s*$/.exec(l);
    if (m?.[1] && !linked.has(slug(m[1]))) {
      errors.push(`${file}: section table does not link "## ${m[1]}"`);
    }
  }
  return errors;
}

/** Queue names and `<prefix>-<numberId>` families declared in packages/shared (criterion 28). */
export function queueNames(sources: string[]): string[] {
  const out = new Set<string>();
  for (const src of sources) {
    for (const m of src.matchAll(/_QUEUE\s*=\s*'([a-z0-9-]+)'/g)) out.add(m[1] as string);
    for (const block of src.matchAll(/QUEUES\s*=\s*\{([^}]*)\}/g)) {
      for (const m of (block[1] as string).matchAll(/:\s*'([a-z0-9-]+)'/g)) out.add(m[1] as string);
    }
    for (const m of src.matchAll(/QueueName\s*=\s*\([^)]*\)\s*=>\s*`([a-z0-9-]+-)\$\{/g)) {
      out.add(`${m[1]}<numberId>`);
    }
  }
  return [...out].sort();
}

/** Queues and unit directories that docs/architecture.md does not name (criterion 28). */
export function checkArchitecture(arch: string, queues: string[], units: string[]): string[] {
  const errors: string[] = [];
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A queue counts only as a whole code span (`wa-send-<numberId>`), so `wa-send-expiry` or a
  // file name `bot-ai.ts` does not stand in for it (review F1).
  for (const q of queues) {
    if (!arch.includes(`\`${q}\``)) errors.push(`docs/architecture.md does not name queue ${q}`);
  }
  for (const u of units) {
    if (!new RegExp(`(?<![\\w/-])${esc(u)}(?![\\w-])`).test(arch)) {
      errors.push(`docs/architecture.md does not name ${u}`);
    }
  }
  return errors;
}

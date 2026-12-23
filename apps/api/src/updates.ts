import { VERSION } from '@superbaileys/config';
import type { Redis } from 'ioredis';
import { z } from 'zod';

// New versions of SuperBaileys (107-version-notice, AD-126). An installation learns of them from the
// GitHub Releases of the repository, without a token. The request is the same for every installation:
// nothing about this one leaves it. Installed versions keep reading this address, the tags `vX.Y.Z` and
// the line `## Breaking changes`, so none of the three can change.

const REPOSITORY = 'renatodts/SuperBaileys';
const RELEASES_URL = `https://api.github.com/repos/${REPOSITORY}/releases?per_page=100`;
const GUIDE_URL = `https://github.com/${REPOSITORY}/blob/main/docs/self-hosting.md#update`;
const HEADERS = { accept: 'application/vnd.github+json', 'user-agent': 'SuperBaileys' };

export const LOOKUP_KEY = 'updates:releases';
/** How long an answer, or a failure, is good for. */
const FRESH_MS = 60 * 60_000;
const KEEP_S = 30 * 86_400;
const GITHUB_TIMEOUT_MS = 3000;
const REDIS_TIMEOUT_MS = 1000;

export interface Release {
  tag: string;
  breaking: boolean;
}

/** The last lookup. After a failure `releases` is what was known before. */
interface Lookup {
  at: number;
  ok: boolean;
  releases: Release[];
}

export interface VersionLink {
  tag: string;
  url: string;
}

export interface VersionInfo {
  /** The installed version, as the build named it; null when it has none. */
  current: string | null;
  latest: VersionLink | null;
  /** `latest` is newer than the installed one. */
  update: boolean;
  /** The installed one is `latest`, said only by a lookup that worked within the hour. */
  upToDate: boolean;
  /** The last lookup worked. */
  checked: boolean;
  /** The versions after the installed one that break something, newest first. */
  breaking: VersionLink[];
  guideUrl: string;
}

const listSchema = z.array(
  z.object({
    tag_name: z.string(),
    draft: z.boolean(),
    prerelease: z.boolean(),
    body: z.string().nullish(),
  }),
);

type Numbers = [number, number, number];
const STABLE = /^v(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/;
/** A candidate (`v1.2.0-rc.1`), or a build some commits after a tag (`v1.1.0-12-gabc1234`). */
const INSTALLED = /^(v\d{1,9}\.\d{1,9}\.\d{1,9})(-rc\.\d+)?(-\d+-g[0-9a-f]+)?(-dirty)?$/;

/**
 * The first tag, withdrawn when the numbering went back to 0.x: a build of `main` of those days
 * (`v1.0.0-200-gabc1234`) is older than any published version, until a real v1.0.0 is published.
 */
const WITHDRAWN = 'v1.0.0';

const numbers = (tag: string): Numbers | null => {
  const m = STABLE.exec(tag);
  return m && [Number(m[1]), Number(m[2]), Number(m[3])];
};
const compare = (a: Numbers, b: Numbers) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const byNewest = (a: Release, b: Release) =>
  compare(numbers(b.tag) as Numbers, numbers(a.tag) as Numbers);

/** The published versions of GitHub's answer, newest first (criterion 2). Throws on another shape. */
export function readReleases(answer: unknown): Release[] {
  return listSchema
    .parse(answer)
    .filter((r) => !r.draft && !r.prerelease && numbers(r.tag_name))
    .map((r) => ({
      tag: r.tag_name,
      breaking: /^## Breaking changes[ \t]*\r?$/m.test(r.body ?? ''),
    }))
    .sort(byNewest);
}

const link = ({ tag }: { tag: string }): VersionLink => ({
  tag,
  url: `https://github.com/${REPOSITORY}/releases/tag/${tag}`,
});

/** What is said of the installed version (criteria 6, 7). `checked`: the list is of this hour. */
export function versionInfo(installed: string, releases: Release[], checked: boolean): VersionInfo {
  const current = installed && installed !== '0.0.0' ? installed : null;
  const newest = releases[0];
  const m = INSTALLED.exec(installed);
  const candidate = !!m?.[2];
  const withdrawn =
    m?.[1] === WITHDRAWN && !candidate && !!m[3] && !releases.some((r) => r.tag === WITHDRAWN);
  const base = withdrawn ? ([0, 0, 0] as Numbers) : m?.[1] ? numbers(m[1]) : null;
  const newer = base
    ? releases.filter((r) => {
        const c = compare(numbers(r.tag) as Numbers, base);
        return c > 0 || (c === 0 && candidate);
      })
    : [];
  return {
    current,
    latest: newest ? link(newest) : null,
    update: newer.length > 0,
    upToDate: checked && newest?.tag === installed,
    checked,
    breaking: newer.filter((r) => r.breaking).map(link),
    guideUrl: GUIDE_URL,
  };
}

export interface UpdatesOptions {
  redis: Pick<Redis, 'get' | 'set'>;
  /** Tests only. */
  version?: string;
  fetch?: typeof fetch;
  redisTimeoutMs?: number;
  onFailure?: (reason: string) => void;
}

/** Looks for new versions, at most once an hour, only when asked (criteria 3 to 5). */
export function createUpdates(o: UpdatesOptions): () => Promise<VersionInfo> {
  const version = o.version ?? VERSION;
  const request = o.fetch ?? fetch;
  let running: Promise<Lookup> | null = null;
  /** Also kept here, for a Redis that does not take it. */
  let last: Lookup | null = null;

  /** Redis queues commands while it is down, so it gets a limit of its own. */
  const soon = async <T>(p: Promise<T>): Promise<T> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), o.redisTimeoutMs ?? REDIS_TIMEOUT_MS);
    });
    try {
      return await Promise.race([p, late]);
    } finally {
      clearTimeout(timer);
    }
  };

  async function look(before: Lookup | null): Promise<Lookup> {
    let next: Lookup;
    try {
      const res = await request(RELEASES_URL, {
        headers: HEADERS,
        signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      next = { at: Date.now(), ok: true, releases: readReleases(await res.json()) };
    } catch (err) {
      const e = err as Error;
      o.onFailure?.(e.message.startsWith('HTTP ') ? e.message : e.name);
      next = { at: Date.now(), ok: false, releases: before?.releases ?? [] };
    }
    last = next;
    // not waited for: the answer does not depend on it
    void o.redis.set(LOOKUP_KEY, JSON.stringify(next), 'EX', KEEP_S).catch(() => undefined);
    return next;
  }

  return async () => {
    let known: Lookup | null;
    try {
      const raw = await soon(o.redis.get(LOOKUP_KEY));
      known = raw ? (JSON.parse(raw) as Lookup) : null;
    } catch {
      // without Redis every process would ask GitHub on its own: only what this one knows is said
      return versionInfo(version, last?.releases ?? [], false);
    }
    if (last && (!known || last.at > known.at)) known = last;
    const age = known ? Date.now() - known.at : Number.POSITIVE_INFINITY;
    if (!known || age < 0 || age >= FRESH_MS) {
      running ??= look(known).finally(() => {
        running = null;
      });
      known = await running;
    }
    return versionInfo(version, known.releases, known.ok);
  };
}

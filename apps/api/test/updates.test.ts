import { describe, expect, it, vi } from 'vitest';
import { createUpdates, LOOKUP_KEY, readReleases, versionInfo } from '../src/updates.js';

// 107-version-notice: which releases count, what is said of the installed version, and how often and
// with what GitHub is asked.

const release = (tag_name: string, extra = {}) => ({
  tag_name,
  draft: false,
  prerelease: false,
  body: '## Fixed\n\n- x',
  ...extra,
});
const known = (...tags: string[]) => readReleases(tags.map((t) => release(t)));

describe('readReleases', () => {
  it('counts only vX.Y.Z, neither draft nor pre-release, by number (criterion 2)', () => {
    const list = readReleases([
      release('v1.9.0'),
      release('v1.10.0'),
      release('v2.0.0-rc.1'),
      release('latest'),
      release('v3.0.0', { prerelease: true }),
      release('v4.0.0', { draft: true }),
    ]);
    expect(list.map((r) => r.tag)).toEqual(['v1.10.0', 'v1.9.0']);
  });

  it('finds the breaking changes by the exact line, with any line ending (criterion 6)', () => {
    const breaking = (body: string | null) =>
      readReleases([release('v1.0.0', { body })])[0]?.breaking;
    expect(breaking('Hi\n\n## Breaking changes\n\n- x')).toBe(true);
    expect(breaking('Hi\r\n\r\n## Breaking changes\r\n\r\n- x')).toBe(true);
    expect(breaking('No ## Breaking changes here')).toBe(false);
    expect(breaking('### Breaking changes')).toBe(false);
    expect(breaking(null)).toBe(false);
  });
});

describe('versionInfo', () => {
  it.each([
    ['v1.0.0', true],
    ['v1.1.0', false],
    ['v1.2.0', false],
    ['v1.1.0-rc.1', true],
    ['v1.2.0-rc.1', false],
    ['v1.1.0-12-gabc1234', false],
    ['v1.0.0-12-gabc1234-dirty', true],
    ['dev-1a2b3c4', false],
    ['0.0.0', false],
    ['', false],
  ])('%s with v1.1.0 published: update %s (criterion 6)', (installed, update) => {
    const info = versionInfo(installed, known('v1.0.0', 'v1.1.0'), true);
    expect(info.update).toBe(update);
    expect(info.latest).toEqual({
      tag: 'v1.1.0',
      url: 'https://github.com/renatodts/SuperBaileys/releases/tag/v1.1.0',
    });
    expect(info.upToDate).toBe(installed === 'v1.1.0');
  });

  it('orders 0.x versions, and puts builds of the withdrawn v1.0.0 before them', () => {
    const list = known('v0.1.0', 'v0.2.0', 'v0.10.0');
    const update = (installed: string, of = list) => versionInfo(installed, of, true).update;
    expect(versionInfo('v0.2.0', list, true).latest?.tag).toBe('v0.10.0');
    expect(update('v0.2.0')).toBe(true);
    expect(update('v0.10.0')).toBe(false);
    expect(update('v1.0.0-200-gabc1234')).toBe(true);
    // a real v1.0.0, not in the list yet, is never offered an older one
    expect(update('v1.0.0')).toBe(false);
    expect(update('v1.0.0-rc.1')).toBe(false);
    expect(update('v1.0.0-3-gabc1234', known('v0.10.0', 'v1.0.0'))).toBe(false);
  });

  it('names every newer version that breaks something, not the installed one', () => {
    const body = '## Breaking changes\n\n- x';
    const list = readReleases([
      release('v1.0.0', { body }),
      release('v1.1.0', { body }),
      release('v1.2.0'),
      release('v2.0.0', { body }),
    ]);
    expect(versionInfo('v1.0.0', list, true).breaking.map((v) => v.tag)).toEqual([
      'v2.0.0',
      'v1.1.0',
    ]);
  });

  it('is not up to date by an old list (criterion 7)', () => {
    expect(versionInfo('v1.1.0', known('v1.1.0'), false).upToDate).toBe(false);
  });
});

describe('createUpdates', () => {
  const memory = (kept: Record<string, string> = {}) => ({
    kept,
    get: vi.fn(async (k: string) => kept[k] ?? null),
    set: vi.fn(async (k: string, v: string) => {
      kept[k] = v;
      return 'OK' as const;
    }),
  });
  const setup = (answer: () => Promise<Response>, kept?: Record<string, string>) => {
    const redis = memory(kept);
    const fetch = vi.fn(answer);
    const make = (version = 'v1.0.0') =>
      createUpdates({
        redis: redis as never,
        fetch: fetch as never,
        version,
        redisTimeoutMs: 30,
      });
    return { redis, fetch, make };
  };
  const old = (ok = true) => ({
    [LOOKUP_KEY]: JSON.stringify({
      at: Date.now() - 61 * 60_000,
      ok,
      releases: [{ tag: 'v1.1.0', breaking: false }],
    }),
  });

  it('asks once for simultaneous requests and not again within the hour (criterion 5)', async () => {
    const { fetch, make } = setup(async () => Response.json([release('v1.1.0')]));
    const check = make();
    const [a, b] = await Promise.all([check(), check()]);
    expect(a.update && b.update).toBe(true);
    await make()();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('sends the same request whatever is installed (criterion 3)', async () => {
    const calls = [];
    for (const version of ['v1.0.0', 'dev-1a2b3c4']) {
      const { fetch, make } = setup(async () => Response.json([]));
      await make(version)();
      const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
      calls.push({ url, headers: init.headers, method: init.method, body: init.body });
    }
    expect(calls[0]).toEqual(calls[1]);
    expect(calls[0]).toEqual({
      url: 'https://api.github.com/repos/renatodts/SuperBaileys/releases?per_page=100',
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'SuperBaileys' },
    });
  });

  it.each([
    ['no internet', async () => Promise.reject(new TypeError('fetch failed'))],
    ['a private repository', async () => new Response('{}', { status: 404 })],
    ['another shape', async () => Response.json({ message: 'x' })],
    ['not JSON', async () => new Response('<html>')],
  ])('%s: keeps what it knew and waits an hour (criterion 4)', async (_name, answer) => {
    const { fetch, make } = setup(answer, old());
    expect(await make('v1.0.0')()).toMatchObject({ update: true });
    expect(await make('v1.1.0')()).toMatchObject({
      update: false,
      upToDate: false,
      checked: false,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('asks once an hour also when Redis refuses the answer (review finding 2)', async () => {
    const { redis, fetch, make } = setup(async () => new Response('{}', { status: 403 }));
    redis.set.mockRejectedValue(new Error('OOM'));
    const check = make();
    for (let i = 0; i < 3; i++) await check();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('answers without Redis, and does not ask GitHub then (criterion 4)', async () => {
    const { redis, fetch, make } = setup(async () => Response.json([release('v1.1.0')]));
    redis.get.mockReturnValue(new Promise(() => undefined));
    expect(await make()()).toMatchObject({ current: 'v1.0.0', latest: null, update: false });
    expect(fetch).not.toHaveBeenCalled();
  });
});

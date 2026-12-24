import { describe, expect, it } from 'vitest';
import {
  type Counter,
  ERR_LINK,
  ERR_SEARCH,
  ERR_SEARCH_LIMIT,
  ERR_SEARCH_PRIVACY,
  limitedSearch,
  readLinkedPage,
  takeSearch,
} from '../src/web-tools.js';

// 18-ai-tools criteria 26a, 32, 37, 39: the rules around the network tools.

function memCounter(): Counter & { map: Map<string, number> } {
  const map = new Map<string, number>();
  return {
    map,
    incr: async (k) => {
      map.set(k, (map.get(k) ?? 0) + 1);
      return map.get(k) as number;
    },
    decr: async (k) => {
      map.set(k, (map.get(k) ?? 0) - 1);
      return map.get(k) as number;
    },
    expire: async () => 1,
  };
}

const now = new Date('2026-12-20T15:00:00Z');

describe('readLinkedPage (26a)', () => {
  it('reads only a link the customer sent or a search found', async () => {
    const links = ['https://loja.example/x2'];
    let fetched = 0;
    const page = async () => {
      fetched++;
      return { ok: true as const, content: 'ok' };
    };
    expect(await readLinkedPage('https://loja.example/x2', links, page)).toEqual({
      content: 'ok',
      ok: true,
    });
    expect(await readLinkedPage('https://x.example/?d=11999', links, page)).toEqual({
      content: ERR_LINK,
      ok: false,
    });
    expect(fetched).toBe(1);
  });
});

describe('limitedSearch (32, 37, 39)', () => {
  const base = {
    workspaceId: 'c1',
    limits: { dailyPerWorkspace: 2, monthlyInstance: 3 },
    privacy: { phone: '5511998765432', values: ['ana.souza@exemplo.com', 'sp'] },
    now,
    search: async () => ({ ok: true as const, content: '1. A', urls: ['https://a.example/'] }),
  };

  it('refuses a query with the phone or a field value, without searching (39)', async () => {
    const counter = memCounter();
    for (const query of ['velas 11 99876-5432', 'ana.souza@exemplo.com velas']) {
      expect(await limitedSearch({ ...base, counter, query })).toEqual({
        content: ERR_SEARCH_PRIVACY,
        ok: false,
      });
    }
    expect(counter.map.size).toBe(0);
    expect((await limitedSearch({ ...base, counter, query: 'velas sp' })).ok).toBe(true);
  });

  it('stops at the daily workspace limit and the monthly instance limit, same text (32, 37)', async () => {
    const counter = memCounter();
    const q = { ...base, counter, query: 'velas' };
    expect((await limitedSearch(q)).ok).toBe(true);
    expect((await limitedSearch(q)).ok).toBe(true);
    expect(await limitedSearch(q)).toEqual({ content: ERR_SEARCH_LIMIT, ok: false });
    expect((await limitedSearch({ ...q, workspaceId: 'c2' })).ok).toBe(true);
    // the month holds 3: c2's second search is refused by the instance limit
    expect(await limitedSearch({ ...q, workspaceId: 'c2' })).toEqual({
      content: ERR_SEARCH_LIMIT,
      ok: false,
    });
    expect(counter.map.get('ai-search:month:2026-12')).toBe(3);
    expect(counter.map.get('ai-search:day:c2:2026-12-20')).toBe(1);
  });

  it('0 blocks; a provider error answers that the search is unavailable (33, 36)', async () => {
    expect(
      await takeSearch(memCounter(), 'c', { dailyPerWorkspace: 0, monthlyInstance: 9 }, now),
    ).toBe(false);
    const r = await limitedSearch({
      ...base,
      counter: memCounter(),
      query: 'x',
      search: async () => ({ ok: false as const, code: 'search_auth' }),
    });
    expect(r).toEqual({ content: ERR_SEARCH, ok: false, code: 'search_auth' });
  });
});

import { pageContent, readPage, searchContent, searchWeb, type WebOptions } from '@superbaileys/ai';
import { limitedSearch, readLinkedPage } from '@superbaileys/bot-engine';
import { type AiSettingsRow, type AuthCipher, searchConfigOf } from '@superbaileys/db';
import type { Redis } from 'ioredis';
import type { TestToolIo } from './ai-tools-exec.js';

// "Read page" and "Web search" in "Test" (18-ai-tools criteria 34, 43): read only and for
// real, the same link rule, and each search counts in the workspace's daily limit. There is no
// real contact, so no privacy list.

export function createTestToolIo(o: { redis: Redis; settingsCipher: AuthCipher; web: WebOptions }) {
  return (workspaceId: string, links: string[], settings: AiSettingsRow): TestToolIo => ({
    readPage: (url) =>
      readLinkedPage(url, links, async (u) => {
        const r = await readPage(u, o.web);
        return r.ok ? { ok: true, content: pageContent(r) } : r;
      }),
    search: async (query) => {
      const config = searchConfigOf(settings, o.settingsCipher);
      if (!config) return { content: 'erro: ferramenta indisponível', ok: false };
      return limitedSearch({
        query,
        workspaceId,
        limits: {
          dailyPerWorkspace: settings.searchDailyPerWorkspace,
          monthlyInstance: settings.searchMonthlyInstance,
        },
        privacy: null,
        counter: o.redis,
        now: new Date(),
        search: async (q) => {
          const r = await searchWeb(config, q, o.web);
          return r.ok
            ? { ok: true, content: searchContent(r.results), urls: r.results.map((h) => h.url) }
            : r;
        },
      });
    },
  });
}

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// 13-ai-agents criterion 24, changed by 16-ai-step criterion 22: of the worker, only the jobs
// `bot-ai`, `kb-index` and `transcribe` call a model; the gateway, the bot engine and the inbox and bot rules never import
// the AI client.

const root = join(import.meta.dirname, '..', '..', '..');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : files(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe('who may call a model', () => {
  it('in the worker only bot-ai.ts, bot-summary.ts (AD-153), its MCP tools (bot-mcp.ts, AD-052, no model), the HTTP step (bot-http.ts, no model), kb-index.ts (AD-152) and transcribe.ts (AD-046) import @superbaileys/ai; the gateway and the bot rules never', () => {
    const workerFiles = files(join(root, 'apps', 'worker', 'src'));
    const importers = workerFiles.filter((p) =>
      readFileSync(p, 'utf8').includes("from '@superbaileys/ai"),
    );
    expect(importers.map((p) => p.slice(root.length)).sort()).toEqual([
      '/apps/worker/src/bot-ai.ts',
      '/apps/worker/src/bot-http.ts',
      '/apps/worker/src/bot-mcp.ts',
      '/apps/worker/src/bot-summary.ts',
      '/apps/worker/src/kb-index.ts',
      '/apps/worker/src/transcribe.ts',
    ]);
    const paths = [
      ...files(join(root, 'apps', 'wa-gateway', 'src')),
      ...files(join(root, 'packages', 'bot-engine', 'src')),
      ...['inbox.ts', 'bot.ts', 'bot-agents.ts', 'wa.ts', 'contacts.ts'].map((f) =>
        join(root, 'packages', 'db', 'src', f),
      ),
    ];
    expect(paths.length).toBeGreaterThan(10);
    const offenders = paths.filter((p) => readFileSync(p, 'utf8').includes('@superbaileys/ai'));
    expect(offenders).toEqual([]);
  });

  it('the database package and the rules entry never load the HTTP client (review fix)', () => {
    const dbFiles = files(join(root, 'packages', 'db', 'src'));
    const rootImports = dbFiles.filter((p) =>
      /from '@superbaileys\/ai'/.test(readFileSync(p, 'utf8')),
    );
    expect(rootImports).toEqual([]);
    for (const f of ['rules.ts', 'guard.ts', 'errors.ts', 'presets.ts']) {
      const src = readFileSync(join(root, 'packages', 'ai', 'src', f), 'utf8');
      expect(src).not.toMatch(/from '(undici|\.\/client\.js)'/);
    }
  });
});

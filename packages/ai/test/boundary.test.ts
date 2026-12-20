import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// 13-ai-agents criterion 24: in this feature a model is called only from the two "Testar"
// routes; no customer conversation reaches one. The worker, the gateway and the inbox and bot
// rules never import the AI client.

const root = join(import.meta.dirname, '..', '..', '..');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : files(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe('who may call a model', () => {
  it('the worker, the gateway, the inbox and the flow bot never import @superbaileys/ai', () => {
    const paths = [
      ...files(join(root, 'apps', 'worker', 'src')),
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
});

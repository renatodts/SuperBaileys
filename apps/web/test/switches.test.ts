import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// 48-screen-layout criterion 1 (AD-062): every on/off option is `Switch` from @superbaileys/ui.

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return tsxFiles(p);
    return p.endsWith('.tsx') ? [p] : [];
  });
}

describe('no bare checkbox in the panel', () => {
  it('leaves no type="checkbox" in apps/web/app', () => {
    const app = join(__dirname, '..', 'app');
    const found = tsxFiles(app).filter((f) =>
      /type=["']checkbox["']/.test(readFileSync(f, 'utf8')),
    );
    expect(found).toEqual([]);
  });
});

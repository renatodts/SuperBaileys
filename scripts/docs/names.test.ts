import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { oldNames } from './names';

const ROOT = join(import.meta.dirname, '../..');
const TEXT =
  /\.(ts|tsx|mts|mjs|js|json|css|md|sql|sh|ya?ml|example|ps1)$|(^|\/)(Dockerfile|Caddyfile)/;

describe('names:check (118-workspaces-only criterion 18)', () => {
  it('finds the old names, and leaves a real business alone', () => {
    expect(oldNames('apps/api/src/x.ts', 'const a = 1;\nconst companies = [];')).toEqual([
      'apps/api/src/x.ts:2: const companies = [];',
    ]);
    expect(oldNames('apps/web/x.ts', "carrier: 'Shipping company',")).toEqual([]);
    expect(oldNames('packages/db/migrations/0001_a.sql', 'agencies')).toEqual([]);
  });

  it('a department is no queue, and a job queue is one (124-departments criterion 2)', () => {
    const at = (text: string) => oldNames('apps/web/lib/i18n/pt/x.ts', text);
    for (const old of ['q.queueId', "api('/queues')", 'an inbox queue', "'Nova fila'"]) {
      expect(at(old)).toHaveLength(1);
    }
    for (const now of [
      'new Queue(name)',
      'queuePrefix',
      '// 58-inbox-queues',
      "'na fila de sincronização'",
    ]) {
      expect(at(now)).toEqual([]);
    }
  });

  it('the repository says workspace and department', () => {
    const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n');
    const found = files
      .filter((f) => TEXT.test(f) && existsSync(join(ROOT, f)))
      .flatMap((f) => oldNames(f, readFileSync(join(ROOT, f), 'utf8')));
    expect(found).toEqual([]);
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { forOldReaders, ofCompany, setOldOrganizations } from '../src/legacy-names.js';

const C = '00000000-0000-4000-8000-000000000001';
const LATER = '00000000-0000-4000-8000-0000000000ff';

afterEach(() => setOldOrganizations(null));

describe('jobs and events shared with v0.1.0 (118-workspaces-only criterion 23)', () => {
  it('reads both shapes, and still refuses what neither has', () => {
    const job = ofCompany(z.object({ companyId: z.string() }).strict());
    expect(job.parse({ companyId: C })).toEqual({ companyId: C });
    expect(job.parse({ companyId: C, agencyId: 'a' })).toEqual({ companyId: C });
    expect(job.safeParse({ companyId: C, other: 1 }).success).toBe(false);
  });

  it('writes the organization, asked once for all; not finding it holds nothing', async () => {
    expect(await forOldReaders({ companyId: C })).toEqual({ companyId: C, agencyId: LATER });
    let asked = 0;
    let answer: () => Promise<string | null> = () => Promise.reject(new Error('down'));
    setOldOrganizations(() => {
      asked++;
      return answer();
    });
    expect((await forOldReaders({ companyId: C })).agencyId).toBe(LATER);
    answer = () => Promise.resolve('org');
    const both = [forOldReaders({ companyId: C }), forOldReaders({ companyId: C })];
    expect((await Promise.all(both)).map((j) => j.agencyId)).toEqual(['org', 'org']);
    // a failed reading is tried once more
    expect(asked).toBe(3);
  });
});

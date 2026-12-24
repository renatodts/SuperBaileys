import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { botMcpSchema } from '../src/bot.js';
import { forOldReaders, ofWorkspace, setOldOrganizations } from '../src/legacy-names.js';

const C = '00000000-0000-4000-8000-000000000001';
const LATER = '00000000-0000-4000-8000-0000000000ff';

afterEach(() => setOldOrganizations(null));

describe('jobs and events shared with v0.1.0 (118-workspaces-only criterion 23)', () => {
  it('reads both shapes, and still refuses what neither has', () => {
    const job = ofWorkspace(z.object({ workspaceId: z.string() }).strict());
    expect(job.parse({ workspaceId: C })).toEqual({ workspaceId: C });
    expect(job.parse({ companyId: C, agencyId: 'a' })).toEqual({ workspaceId: C });
    expect(job.safeParse({ workspaceId: C, other: 1 }).success).toBe(false);
  });

  it('writes the organization, asked once for all; not finding it holds nothing', async () => {
    expect(await forOldReaders({ workspaceId: C })).toEqual({ companyId: C, agencyId: LATER });
    let asked = 0;
    let answer: () => Promise<string | null> = () => Promise.reject(new Error('down'));
    setOldOrganizations(() => {
      asked++;
      return answer();
    });
    expect((await forOldReaders({ workspaceId: C })).agencyId).toBe(LATER);
    answer = () => Promise.resolve('org');
    const both = [forOldReaders({ workspaceId: C }), forOldReaders({ workspaceId: C })];
    expect((await Promise.all(both)).map((j) => j.agencyId)).toEqual(['org', 'org']);
    // a failed reading is tried once more
    expect(asked).toBe(3);
  });

  it('reads an MCP call that v0.1.0 left for after the message, with what is inside it (criterion 23)', () => {
    const entry = {
      modelName: 'mcp_a_b',
      serverId: C,
      global: true,
      serverName: 'ERP',
      tool: 'save',
      readOnly: false,
      label: 'Save',
      dailyPerCompany: 200,
      runMode: 'after_send',
    };
    const job = {
      type: 'bot.mcp',
      runId: C,
      agencyId: LATER,
      companyId: C,
      conversationId: C,
      turn: 1,
      turnId: 't',
      flowName: 'F',
      aiAgentName: 'A',
      calls: [{ entry, args: { company: 'Acme' } }],
      at: new Date().toISOString(),
    };
    expect(botMcpSchema.parse(job)).toMatchObject({
      workspaceId: C,
      calls: [{ entry, args: { company: 'Acme' } }],
    });
  });
});

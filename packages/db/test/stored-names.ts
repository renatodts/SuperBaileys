import { sql } from 'drizzle-orm';
import { expect } from 'vitest';
import type { Db } from '../src/client.js';

// What v0.1.0 finds in the rows this version writes (124-departments criterion 4): a frozen copy of
// how it read them. The version that renames what is stored deletes this file.

/** The keys its strict schemas take, in the two steps that name a department. */
const V010_STEPS: Record<string, readonly string[]> = {
  queue: ['type', 'queueId', 'text'],
  ai: ['type', 'agentId', 'goal', 'opening', 'routes', 'maxTurns', 'noDecision', 'queueId'],
};
/** A name of now as a key, or as a whole value: v0.1.0 has no word for it. */
const NEW =
  '"(dropped)?[dD]epartment(Id|Name|Bot|Gone|BotLimit)?":|": "(department|number\\.department)["\\.]';

/** Every row that may name a department says it as v0.1.0 does. `db` is the owner's connection. */
export async function expectStoredNames(db: Pick<Db, 'execute'>): Promise<void> {
  const rows = await db.execute<{ at: string; said: string }>(sql`
    select * from (
      select 'flow' as at, flow::text as said from bot_agents
      union all select 'state', state::text from bot_runs
      union all select 'payload', payload::text from messages where kind = 'event'
      union all select 'detail', detail::text from audit_log
      union all select 'items', items::text from bot_builder_applies
      union all select 'log', jsonb_build_object('a', action, 't', target_type)::text from audit_log
      union all select 'trigger', jsonb_build_object('t', trigger)::text from bot_runs
    ) r where said ~ ${NEW}`);
  expect([...rows]).toEqual([]);
  const flows = await db.execute<{ flow: { steps?: Record<string, { type: string }> } }>(
    sql`select flow from bot_agents`,
  );
  for (const { flow } of flows) {
    for (const step of Object.values(flow.steps ?? {})) {
      const known = V010_STEPS[step.type];
      if (known) expect(known).toEqual(expect.arrayContaining(Object.keys(step)));
    }
  }
}

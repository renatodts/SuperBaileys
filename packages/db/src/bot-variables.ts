import {
  type Flow,
  missingVariables,
  type Outside,
  outsideVariables,
  type Problem,
} from '@superbaileys/bot-engine';
import { eq } from 'drizzle-orm';
import type { Tx } from './client.js';
import { botAgents, botWebhooks, customFields } from './schema.js';

// The variables of a flow against its workspace (96-flow-variables): what other flows and webhooks
// bring to it, and the check of a save. A run never calls this: a stored flow keeps running.

/** What reaches a flow from outside. `flow` stands for the stored one when it is not saved yet. */
export async function flowOutside(
  tx: Tx,
  workspaceId: string,
  flowId: string,
  flow?: Flow,
): Promise<Outside> {
  const flows = await tx
    .select({ id: botAgents.id, name: botAgents.name, flow: botAgents.flow })
    .from(botAgents)
    .where(eq(botAgents.workspaceId, workspaceId));
  const webhooks = await tx
    .select({ agentId: botWebhooks.agentId, name: botWebhooks.name, vars: botWebhooks.vars })
    .from(botWebhooks)
    .where(eq(botWebhooks.workspaceId, workspaceId));
  return outsideVariables(
    flowId,
    flows
      .map((f) => ({ ...f, flow: f.id === flowId && flow ? flow : (f.flow as Flow) }))
      .filter((f) => !!f.flow.steps),
    webhooks,
  );
}

/**
 * The variables a flow would gain that nothing fills (criteria 6, 7). What `stored` already misses
 * in the same step, against today's webhooks and bridges, does not count.
 */
export async function flowVariableProblems(
  tx: Tx,
  workspaceId: string,
  flowId: string,
  flow: Flow,
  stored: Flow | null,
): Promise<Problem[]> {
  const keys = (
    await tx
      .select({ key: customFields.key })
      .from(customFields)
      .where(eq(customFields.workspaceId, workspaceId))
  ).map((f) => f.key);
  const missing = missingVariables(flow, await flowOutside(tx, workspaceId, flowId, flow), keys);
  if (missing.length === 0) return [];
  const old = new Set(
    stored
      ? missingVariables(stored, await flowOutside(tx, workspaceId, flowId, stored), keys).map(
          (m) => `${m.stepId} ${m.name}`,
        )
      : [],
  );
  const names = new Map<string, string[]>();
  for (const m of missing) {
    if (old.has(`${m.stepId} ${m.name}`)) continue;
    names.set(m.stepId, [...(names.get(m.stepId) ?? []), m.name]);
  }
  return [...names].map(([stepId, list]) => ({ stepId, code: 'unknown_variable', names: list }));
}

import { and, count, eq, sql } from 'drizzle-orm';
import { type AuditActor, audit } from './accounts.js';
import type { Db, Tx } from './client.js';
import { InboxError } from './inbox.js';
import { agencies, companies, instanceSettings } from './schema.js';

// The installation's operation mode (91-operation-mode, AD-111): what the panel shows, and whether a
// second company may be active. It never decides what a person may do.

/** `personal`: one workspace, and the panel names none. `workspaces`: as many as there are. */
export const MODES = ['personal', 'workspaces'] as const;
export type Mode = (typeof MODES)[number];

/** As stored, for v0.1.0: its `business` is one organization with many companies. */
const STORED = { personal: 'individual', workspaces: 'agencies' } as const;

const MODE_LOCK = 7302118004;

/**
 * Taken before any row lock, so a change of mode and what it depends on never wait for each other in
 * a circle. Creating and bringing back a company take it too: both are rare.
 */
export async function lockMode(tx: Tx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${MODE_LOCK})`);
}

export async function getMode(db: Db | Tx): Promise<Mode> {
  const [row] = await db
    .select({ mode: instanceSettings.mode })
    .from(instanceSettings)
    .where(eq(instanceSettings.id, 1));
  return row?.mode === STORED.personal ? 'personal' : 'workspaces';
}

/** Active companies. Owner connection: a tenant sees only its own. */
export async function modeCounts(tx: Tx): Promise<{ companies: number }> {
  const [c] = await tx
    .select({ n: count() })
    .from(companies)
    .innerJoin(agencies, eq(agencies.id, companies.agencyId))
    .where(and(eq(agencies.status, 'active'), eq(companies.status, 'active')));
  return { companies: c?.n ?? 0 };
}

/** Owner connection. 409 `mode_too_small` with the count when an active company would be hidden. */
export async function setMode(tx: Tx, actor: AuditActor, mode: Mode): Promise<void> {
  await lockMode(tx);
  const from = await getMode(tx);
  if (from === mode) return;
  const counts = await modeCounts(tx);
  // with none there would be nothing to show
  if (mode === 'personal' && counts.companies !== 1) {
    throw new InboxError(409, 'mode_too_small', { ...counts });
  }
  const stored = STORED[mode];
  await tx
    .insert(instanceSettings)
    .values({ id: 1, mode: stored })
    .onConflictDoUpdate({
      target: instanceSettings.id,
      set: { mode: stored, updatedAt: new Date() },
    });
  await audit(tx, actor, {
    agencyId: null,
    action: 'instance.mode_changed',
    targetType: 'instance',
    detail: { from, to: mode },
  });
}

/** Before a company becomes active, with `lockMode` taken before any row lock. Owner connection. */
export async function assertModeTakesCompany(tx: Tx): Promise<void> {
  if ((await getMode(tx)) !== 'personal') return;
  if ((await modeCounts(tx)).companies > 0) throw new InboxError(409, 'mode_single_company');
}

/** v0.1.0 shows one organization in `business`, and new companies go to another (118). */
export async function openedForMany(tx: Tx): Promise<void> {
  await tx
    .update(instanceSettings)
    .set({ mode: STORED.workspaces })
    .where(eq(instanceSettings.mode, 'business'));
}

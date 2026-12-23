import { and, count, eq, sql } from 'drizzle-orm';
import { type AuditActor, audit } from './accounts.js';
import type { Db, Tx } from './client.js';
import { InboxError } from './inbox.js';
import { agencies, companies, instanceSettings } from './schema.js';

// The installation's operation mode (91-operation-mode, AD-111): what the panel shows, and whether a
// second agency or company may exist. It never decides what a person may do.

export const MODES = ['individual', 'business', 'agencies'] as const;
export type Mode = (typeof MODES)[number];

/** What counts for a mode: active agencies, and the active companies of those. */
export interface ModeCounts {
  agencies: number;
  companies: number;
}

const MODE_LOCK = 7302118004;

/**
 * Taken before any row lock, so a change of mode and what it depends on never wait for each other in
 * a circle. Shared to add a company (the lock of its agency orders those), exclusive for the rest.
 */
export async function lockMode(tx: Tx, shared = false): Promise<void> {
  await tx.execute(
    shared
      ? sql`select pg_advisory_xact_lock_shared(${MODE_LOCK})`
      : sql`select pg_advisory_xact_lock(${MODE_LOCK})`,
  );
}

export async function getMode(db: Db | Tx): Promise<Mode> {
  const [row] = await db
    .select({ mode: instanceSettings.mode })
    .from(instanceSettings)
    .where(eq(instanceSettings.id, 1));
  return (row?.mode as Mode | undefined) ?? 'agencies';
}

/** Owner connection: a tenant sees only its own agency. */
export async function modeCounts(tx: Tx): Promise<ModeCounts> {
  const [a] = await tx.select({ n: count() }).from(agencies).where(eq(agencies.status, 'active'));
  const [c] = await tx
    .select({ n: count() })
    .from(companies)
    .innerJoin(agencies, eq(agencies.id, companies.agencyId))
    .where(and(eq(agencies.status, 'active'), eq(companies.status, 'active')));
  return { agencies: a?.n ?? 0, companies: c?.n ?? 0 };
}

/** Whether nothing active would be hidden, and there is something to show. */
export const modeFits = (mode: Mode, n: ModeCounts): boolean =>
  mode === 'agencies' || (n.agencies === 1 && (mode === 'business' || n.companies === 1));

/** Owner connection. 409 `mode_too_small` with the counts when something active would be hidden. */
export async function setMode(tx: Tx, actor: AuditActor, mode: Mode): Promise<void> {
  await lockMode(tx);
  const from = await getMode(tx);
  if (from === mode) return;
  const counts = await modeCounts(tx);
  if (!modeFits(mode, counts)) throw new InboxError(409, 'mode_too_small', { ...counts });
  await tx
    .insert(instanceSettings)
    .values({ id: 1, mode })
    .onConflictDoUpdate({ target: instanceSettings.id, set: { mode, updatedAt: new Date() } });
  await audit(tx, actor, {
    agencyId: null,
    action: 'instance.mode_changed',
    targetType: 'instance',
    detail: { from, to: mode },
  });
}

/** Active companies of an agency. */
async function activeCompanies(tx: Tx, agencyId: string): Promise<number> {
  const [c] = await tx
    .select({ n: count() })
    .from(companies)
    .where(and(eq(companies.agencyId, agencyId), eq(companies.status, 'active')));
  return c?.n ?? 0;
}

/**
 * Before an agency becomes active: a new one, or `id` when it is unblocked. Owner connection. Call it
 * before any row lock, or with `lockMode` already taken before that lock.
 */
export async function assertModeTakesAgency(tx: Tx, id?: string): Promise<void> {
  await lockMode(tx);
  const mode = await getMode(tx);
  if (mode === 'agencies') return;
  if ((await modeCounts(tx)).agencies > 0) throw new InboxError(409, 'mode_single_agency');
  if (mode === 'individual' && id && (await activeCompanies(tx, id)) > 1) {
    throw new InboxError(409, 'mode_single_company');
  }
}

/**
 * The mode's lock for a change of companies: call it before any row lock, then
 * `assertModeTakesCompany` under the agency's lock.
 */
export const lockModeForCompany = (tx: Tx) => lockMode(tx, true);

/** Before a company becomes active in an agency whose row is locked. */
export async function assertModeTakesCompany(tx: Tx, agencyId: string): Promise<void> {
  if ((await getMode(tx)) !== 'individual') return;
  if ((await activeCompanies(tx, agencyId)) > 0) throw new InboxError(409, 'mode_single_company');
}

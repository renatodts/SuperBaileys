import { and, asc, eq, isNull, lte, or, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { waAuthKeys, waNumbers, workspaces } from './schema.js';
import { withSystem, withTenant } from './tenant.js';

export type WaNumber = typeof waNumbers.$inferSelect;
export type WaNumberStatus = WaNumber['status'];
export type WaDesiredState = WaNumber['desiredState'];

export interface WaTenant {
  workspaceId: string;
}

export interface WaNumberToRun extends WaTenant {
  id: string;
  desiredState: Exclude<WaDesiredState, 'stopped'>;
  desiredVersion: number;
}

/** Of a number that is not being removed (AD-148): what lists, pickers and routes may find. */
export const isKept = isNull(waNumbers.removingAt);

const tenantCtx = (t: WaTenant) => ({ workspaceIds: [t.workspaceId] });

/** Operator: registers a number for a workspace (owner connection). Null when the workspace is unknown. */
export async function createWaNumber(
  ownerDb: Db,
  input: { workspaceId: string; label: string },
): Promise<WaNumber | null> {
  return withSystem(ownerDb, async (tx) => {
    const [workspace] = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, input.workspaceId));
    if (!workspace) return null;
    const [row] = await tx
      .insert(waNumbers)
      .values({ workspaceId: input.workspaceId, label: input.label })
      .returning();
    return row ?? null;
  });
}

export async function getWaNumber(ownerDb: Db, id: string): Promise<WaNumber | null> {
  return withSystem(ownerDb, async (tx) => {
    const [row] = await tx
      .select()
      .from(waNumbers)
      .where(and(eq(waNumbers.id, id), isKept));
    return row ?? null;
  });
}

/**
 * Operator intent (AD-009): sets `desired_state` and bumps `desired_version`, so a gateway that
 * decided to stop the number at an older version no longer can. Null when the number is unknown.
 */
export async function setDesiredState(
  ownerDb: Db,
  id: string,
  state: WaDesiredState,
): Promise<WaNumber | null> {
  return withSystem(ownerDb, async (tx) => {
    const [row] = await tx
      .update(waNumbers)
      .set({
        desiredState: state,
        desiredVersion: sql`${waNumbers.desiredVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(and(eq(waNumbers.id, id), isKept))
      .returning();
    return row ?? null;
  });
}

/** The gateway's only cross-tenant read: `wa_numbers_to_run()` (SECURITY DEFINER, ids only). */
export async function numbersToRun(appDb: Db): Promise<WaNumberToRun[]> {
  const rows = await appDb.execute<{
    id: string;
    workspace_id: string;
    desired_state: 'running' | 'logout';
    desired_version: number;
  }>(sql`select * from wa_numbers_to_run()`);
  return [...rows].map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    desiredState: r.desired_state,
    desiredVersion: Number(r.desired_version),
  }));
}

/**
 * Gateway: parks a number after a final outcome, only if no operator command came since the
 * version the gateway started with. Returns whether it changed.
 */
export async function stopAtVersion(
  appDb: Db,
  number: WaTenant & { id: string },
  version: number,
): Promise<boolean> {
  return withTenant(appDb, tenantCtx(number), async (tx) => {
    const rows = await tx
      .update(waNumbers)
      .set({ desiredState: 'stopped', updatedAt: new Date() })
      .where(and(eq(waNumbers.id, number.id), eq(waNumbers.desiredVersion, version)))
      .returning({ id: waNumbers.id });
    return rows.length > 0;
  });
}

export type WaSessionStatusValue = WaNumberStatus | 'heartbeat';

export interface WaStatusUpdate extends WaTenant {
  numberId: string;
  sessionToken: string;
  /** The first event of a session: it adopts its token when newer than the last status. */
  sessionStart: boolean;
  gatewayId: string;
  status: WaSessionStatusValue;
  reason?: string | null | undefined;
  phone?: string | null | undefined;
  at: Date;
}

/**
 * Worker: applies one session status event (AD-009). A session-start event newer than the last
 * status adopts its token; every other event applies only for the row's current token, so a
 * stale gateway cannot overwrite the live session. Returns whether a row changed.
 */
export async function applyWaStatus(appDb: Db, e: WaStatusUpdate): Promise<boolean> {
  return withTenant(appDb, tenantCtx(e), async (tx) => {
    const notOlder = or(isNull(waNumbers.lastStatusAt), lte(waNumbers.lastStatusAt, e.at));
    const scope = e.sessionStart
      ? and(eq(waNumbers.id, e.numberId), notOlder)
      : and(eq(waNumbers.id, e.numberId), eq(waNumbers.sessionToken, e.sessionToken));
    const set: Partial<typeof waNumbers.$inferInsert> =
      e.status === 'heartbeat'
        ? { lastSeenAt: e.at }
        : {
            status: e.status,
            statusReason: e.reason ?? null,
            ownerGateway: e.gatewayId,
            sessionToken: e.sessionToken,
            lastStatusAt: e.at,
            updatedAt: new Date(),
            ...(e.status === 'connected' ? { lastSeenAt: e.at } : {}),
            ...(e.phone ? { phone: e.phone } : {}),
          };
    const rows = await tx
      .update(waNumbers)
      .set(set)
      .where(e.sessionStart || e.status === 'heartbeat' ? scope : and(scope, notOlder))
      .returning({ id: waNumbers.id });
    return rows.length > 0;
  });
}

/** Worker: records that a message came in or went out on the number. */
export async function touchLastMessage(
  appDb: Db,
  number: WaTenant & { id: string },
  at: Date,
): Promise<void> {
  await withTenant(appDb, tenantCtx(number), (tx) =>
    tx
      .update(waNumbers)
      .set({ lastMessageAt: at })
      .where(
        and(
          eq(waNumbers.id, number.id),
          or(isNull(waNumbers.lastMessageAt), lte(waNumbers.lastMessageAt, at)),
        ),
      ),
  );
}

export const HEARTBEAT_STALE_MS = 2 * 60_000;
const STOPPED_BY_FAILURE = new Set(['replaced', 'lock_lost', 'auth_unreadable']);

/**
 * A number someone must look at (criterion 24): it should run but is not connected or went
 * silent, or WhatsApp or a failure stopped it. Operator stops and logouts are not problems.
 */
export function isProblemNumber(n: WaNumber, now: Date): boolean {
  if (n.desiredState === 'running') {
    if (n.status !== 'connected') return true;
    return !n.lastSeenAt || now.getTime() - n.lastSeenAt.getTime() > HEARTBEAT_STALE_MS;
  }
  if (n.status === 'logged_out') return n.statusReason !== 'requested';
  if (n.status === 'forbidden') return true;
  return n.status === 'disconnected' && STOPPED_BY_FAILURE.has(n.statusReason ?? '');
}

export async function listWaNumbers(
  ownerDb: Db,
  options: { problemsOnly?: boolean; now?: Date } = {},
): Promise<WaNumber[]> {
  const rows = await withSystem(ownerDb, (tx) =>
    tx.select().from(waNumbers).where(isKept).orderBy(asc(waNumbers.createdAt)),
  );
  if (!options.problemsOnly) return rows;
  const now = options.now ?? new Date();
  return rows.filter((n) => isProblemNumber(n, now));
}

/** Rows of one number's credentials (any connection that can see the tenant). */
export async function readAuthRow(
  db: Db,
  number: WaTenant & { id: string },
  type: string,
  keyId: string,
): Promise<Buffer | null> {
  return withTenant(db, tenantCtx(number), async (tx) => {
    const [row] = await tx
      .select({ value: waAuthKeys.value })
      .from(waAuthKeys)
      .where(
        and(
          eq(waAuthKeys.numberId, number.id),
          eq(waAuthKeys.type, type),
          eq(waAuthKeys.keyId, keyId),
        ),
      );
    return row?.value ?? null;
  });
}

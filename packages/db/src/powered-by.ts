import { eq } from 'drizzle-orm';
import { type AuditActor, audit } from './accounts.js';
import type { Db, Tx } from './client.js';
import { instanceSettings } from './schema.js';

// The branding of SuperBaileys itself (135-powered-by, AD-154): one choice of the installation for the
// signature and for the invitation to star the project. Not the brand of a workspace (`branding.ts`).

/** On until somebody turns it off. */
export async function getPoweredBy(db: Db | Tx): Promise<boolean> {
  const [row] = await db
    .select({ on: instanceSettings.poweredBy })
    .from(instanceSettings)
    .where(eq(instanceSettings.id, 1));
  return row?.on ?? true;
}

/** Owner connection. */
export async function setPoweredBy(tx: Tx, actor: AuditActor, on: boolean): Promise<void> {
  await tx.insert(instanceSettings).values({ id: 1 }).onConflictDoNothing();
  const [row] = await tx
    .select({ on: instanceSettings.poweredBy })
    .from(instanceSettings)
    .where(eq(instanceSettings.id, 1))
    .for('update');
  if (row?.on === on) return;
  await tx
    .update(instanceSettings)
    .set({ poweredBy: on, updatedAt: new Date() })
    .where(eq(instanceSettings.id, 1));
  await audit(tx, actor, {
    action: 'instance.powered_by_changed',
    targetType: 'instance',
    detail: { on },
  });
}

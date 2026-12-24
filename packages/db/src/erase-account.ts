import { and, desc, eq, or, sql } from 'drizzle-orm';
import { type AuditActor, audit, type Manager, removeMember } from './accounts.js';
import type { Tx } from './client.js';
import { InboxError } from './inbox.js';
import { withOldKeys } from './legacy-organizations.js';
import {
  auditLog,
  deals,
  invitations,
  storePanelUsers,
  users,
  workspaceMembers,
  workspaces,
} from './schema.js';

// What only who operates the installation does (93-privacy criterion 31), from the command line and with the owner's
// connection: the end of a workspace's contract, and the account of somebody of a team.

/** Under these, in object storage, is every file of a workspace. */
export const workspaceFilePrefixes = (tx: Tx, id: string): Promise<string[]> =>
  withOldKeys(
    tx,
    id,
    ['media', 'contacts', 'branding'].map((kind) => `${kind}/${id}/`),
  );

/** The workspace to erase: archived, so that nobody works in it and no number runs. `typed` is its name. */
export async function workspaceToErase(tx: Tx, id: string, typed: string) {
  const [c] = await tx.select().from(workspaces).where(eq(workspaces.id, id)).for('update');
  if (!c) throw new InboxError(404, 'not_found');
  if (c.status !== 'archived') throw new InboxError(409, 'workspace_active');
  if (typed.trim() !== c.name) throw new InboxError(422, 'wrong_name');
  return c;
}

/** Everything of the workspace but its files, which go first: without its row nobody would know them. */
export async function eraseWorkspace(
  tx: Tx,
  actor: AuditActor,
  id: string,
  typed: string,
): Promise<void> {
  const c = await workspaceToErase(tx, id, typed);
  // its rows of the log name contacts and people
  await tx.delete(auditLog).where(eq(auditLog.workspaceId, id));
  // a deal holds its contact and its stage, which would refuse to go
  await tx.delete(deals).where(eq(deals.workspaceId, id));
  await tx.delete(workspaces).where(eq(workspaces.id, id));
  if (c.isDefault) {
    // the pickers start on the default workspace (AD-106)
    const [next] = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .orderBy(
        desc(workspaces.isDefault),
        sql`${workspaces.status} = 'active' desc`,
        workspaces.createdAt,
      )
      .limit(1);
    if (next)
      await tx.update(workspaces).set({ isDefault: true }).where(eq(workspaces.id, next.id));
  }
  await audit(tx, actor, {
    action: 'workspace.erased',
    targetType: 'workspace',
    targetId: id,
    detail: { name: c.name },
  });
}

/**
 * The account of a person of a team: they leave every workspace as when somebody removes them (chats go back to
 * the queue; the last admin is refused), then the account goes. What they did stays in
 * the log with their name, without their e-mail.
 */
export async function eraseUser(tx: Tx, actor: AuditActor, email: string): Promise<void> {
  const [u] = await tx
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = ${email.trim().toLowerCase()}`)
    .for('update');
  if (!u) throw new InboxError(404, 'not_found');
  if (u.isSuperAdmin) throw new InboxError(409, 'super_admin');
  const memberOf = await tx
    .select()
    .from(workspaceMembers)
    .where(eq(workspaceMembers.userId, u.id));
  // they leave by themselves, as far as the rules go; the log names the operator
  const as: Manager = {
    id: u.id,
    name: actor.name,
    adminWorkspaceIds: memberOf.map((m) => m.workspaceId),
  };
  for (const m of memberOf) await removeMember(tx, as, m.workspaceId, u.id);
  await tx.delete(invitations).where(sql`lower(${invitations.email}) = ${u.email.toLowerCase()}`);
  await tx
    .update(auditLog)
    .set({ detail: sql`${auditLog.detail} - 'email'` })
    .where(
      or(
        and(eq(auditLog.targetType, 'user'), eq(auditLog.targetId, u.id)),
        sql`lower(${auditLog.detail} ->> 'email') = ${u.email.toLowerCase()}`,
      ),
    );
  // the store's list of its team has them too (122-store-people)
  await tx
    .update(storePanelUsers)
    .set({ name: null, email: null })
    .where(
      or(
        eq(storePanelUsers.userId, u.id),
        sql`lower(${storePanelUsers.email}) = ${u.email.toLowerCase()}`,
      ),
    );
  await tx.delete(users).where(eq(users.id, u.id));
  await audit(tx, actor, {
    action: 'user.erased',
    targetType: 'user',
    targetId: u.id,
    detail: { name: u.name },
  });
}

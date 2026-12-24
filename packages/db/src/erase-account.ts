import { and, desc, eq, or, sql } from 'drizzle-orm';
import { type AuditActor, audit, type Manager, removeMember } from './accounts.js';
import type { Tx } from './client.js';
import { InboxError } from './inbox.js';
import { withOldKeys } from './legacy-organizations.js';
import { auditLog, companies, companyMembers, deals, invitations, users } from './schema.js';

// What only who operates the installation does (93-privacy criterion 31), from the command line and with the owner's
// connection: the end of a company's contract, and the account of somebody of a team.

/** Under these, in object storage, is every file of a company. */
export const companyFilePrefixes = (tx: Tx, id: string): Promise<string[]> =>
  withOldKeys(
    tx,
    id,
    ['media', 'contacts', 'branding'].map((kind) => `${kind}/${id}/`),
  );

/** The company to erase: archived, so that nobody works in it and no number runs. `typed` is its name. */
export async function companyToErase(tx: Tx, id: string, typed: string) {
  const [c] = await tx.select().from(companies).where(eq(companies.id, id)).for('update');
  if (!c) throw new InboxError(404, 'not_found');
  if (c.status !== 'archived') throw new InboxError(409, 'company_active');
  if (typed.trim() !== c.name) throw new InboxError(422, 'wrong_name');
  return c;
}

/** Everything of the company but its files, which go first: without its row nobody would know them. */
export async function eraseCompany(
  tx: Tx,
  actor: AuditActor,
  id: string,
  typed: string,
): Promise<void> {
  const c = await companyToErase(tx, id, typed);
  // its rows of the log name contacts and people
  await tx.delete(auditLog).where(eq(auditLog.companyId, id));
  // a deal holds its contact and its stage, which would refuse to go
  await tx.delete(deals).where(eq(deals.companyId, id));
  await tx.delete(companies).where(eq(companies.id, id));
  if (c.isDefault) {
    // the pickers start on the default company (AD-106)
    const [next] = await tx
      .select({ id: companies.id })
      .from(companies)
      .orderBy(
        desc(companies.isDefault),
        sql`${companies.status} = 'active' desc`,
        companies.createdAt,
      )
      .limit(1);
    if (next) await tx.update(companies).set({ isDefault: true }).where(eq(companies.id, next.id));
  }
  await audit(tx, actor, {
    action: 'company.erased',
    targetType: 'company',
    targetId: id,
    detail: { name: c.name },
  });
}

/**
 * The account of a person of a team: they leave every company as when somebody removes them (chats go back to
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
  const memberOf = await tx.select().from(companyMembers).where(eq(companyMembers.userId, u.id));
  // they leave by themselves, as far as the rules go; the log names the operator
  const as: Manager = {
    id: u.id,
    name: actor.name,
    adminCompanyIds: memberOf.map((m) => m.companyId),
  };
  for (const m of memberOf) await removeMember(tx, as, m.companyId, u.id);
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
  await tx.delete(users).where(eq(users.id, u.id));
  await audit(tx, actor, {
    action: 'user.erased',
    targetType: 'user',
    targetId: u.id,
    detail: { name: u.name },
  });
}

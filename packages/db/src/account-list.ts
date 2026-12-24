import { asc, eq, sql } from 'drizzle-orm';
import { normEmail } from './accounts.js';
import type { Tx } from './client.js';
import { foldSql } from './contacts.js';
import { InboxError } from './inbox.js';
import { shutByOrganization } from './legacy-organizations.js';
import { users, workspaceMembers, workspaces } from './schema.js';
import { escapeLike, fold } from './text.js';

// Every account of the installation, for the super-admin (90-account-list). Owner connection only:
// it reads across workspaces, and gives names, roles and counts, never the data of a workspace.

export const ACCOUNTS_PAGE = 25;
export const SENT_DAYS = 30;

/** The highest thing an account can do now; null when it opens nothing. */
export type Permission = 'super' | 'admin' | 'agent' | null;

export interface AccountItem {
  id: string;
  name: string;
  email: string;
  permission: Permission;
}

export interface AccountPage {
  items: AccountItem[];
  total: number;
  /** The page answered: the last one when a later one was asked for (criterion 3). */
  page: number;
  pageSize: number;
}

// The same rule as `user_access()`: an archived workspace gives nothing, nor one of an organization v0.1.0 blocked.
const inWorkspace = (role: 'admin' | 'agent') => sql`exists (
  select 1 from workspace_members cm
  join workspaces on workspaces.id = cm.workspace_id and workspaces.status = 'active'
  where cm.user_id = "users"."id" and cm.role = ${role} and not ${shutByOrganization})`;
const permission = sql<Permission>`case
  when ${users.isSuperAdmin} then 'super'
  when ${inWorkspace('admin')} then 'admin'
  when ${inWorkspace('agent')} then 'agent'
end`;

/** The accounts by name, a page at a time, or those whose name or e-mail has `q` (criteria 1-3). */
export async function listAccounts(
  tx: Tx,
  input: { q?: string; page?: number },
): Promise<AccountPage> {
  const q = (input.q ?? '').trim();
  const where = q
    ? sql`(${foldSql(users.name)} like ${`%${escapeLike(fold(q))}%`}
        or lower(${users.email}) like ${`%${escapeLike(normEmail(q))}%`})`
    : undefined;
  const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(users).where(where);
  const total = count?.n ?? 0;
  const last = Math.max(1, Math.ceil(total / ACCOUNTS_PAGE));
  const page = Math.min(Math.max(1, input.page ?? 1), last);
  const items = await tx
    .select({ id: users.id, name: users.name, email: users.email, permission })
    .from(users)
    .where(where)
    .orderBy(foldSql(users.name), asc(users.id))
    .limit(ACCOUNTS_PAGE)
    .offset((page - 1) * ACCOUNTS_PAGE);
  return { items, total, page, pageSize: ACCOUNTS_PAGE };
}

export interface AccountWorkspace {
  id: string;
  name: string;
  status: 'active' | 'archived';
  role: 'admin' | 'agent';
}

export interface AccountDetails {
  id: string;
  name: string;
  email: string;
  isSuperAdmin: boolean;
  createdAt: string;
  workspaces: AccountWorkspace[];
  stats: {
    lastSignInAt: string | null;
    sessions: number;
    openConversations: number;
    /** Sent to customers in the last `SENT_DAYS` days. */
    messagesSent: number;
  };
}

/** What one account may do, where, and how much it is used (criteria 4, 5). */
export async function getAccount(tx: Tx, id: string, now = new Date()): Promise<AccountDetails> {
  const [u] = await tx
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      isSuperAdmin: users.isSuperAdmin,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, id));
  if (!u) throw new InboxError(404, 'not_found');
  const seats = await tx
    .select({
      id: workspaces.id,
      name: workspaces.name,
      status: sql<
        'active' | 'archived'
      >`case when ${shutByOrganization} then 'archived' else ${workspaces.status}::text end`,
      role: workspaceMembers.role,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(eq(workspaceMembers.userId, id))
    .orderBy(foldSql(workspaces.name), asc(workspaces.id));

  // Signing out deletes the session and accepting an invitation writes no `user.login`, so the
  // last sign-in is the newer of the two.
  const at = now.toISOString();
  const since = new Date(now.getTime() - SENT_DAYS * 24 * 3600 * 1000).toISOString();
  const [n] = (await tx.execute(sql`select
    greatest(
      (select max(created_at) from audit_log where actor_user_id = ${id}::uuid and action = 'user.login'),
      (select max(created_at) from user_sessions where user_id = ${id}::uuid)
    ) as last_sign_in,
    (select count(*)::int from user_sessions
      where user_id = ${id}::uuid and expires_at > ${at}::timestamptz) as sessions,
    (select count(*)::int from conversations
      where owner_user_id = ${id}::uuid and status <> 'resolved') as open_conversations,
    (select count(*)::int from messages
      where author_user_id = ${id}::uuid and direction = 'out'
        and status is distinct from 'failed'
        and created_at > ${since}::timestamptz) as messages_sent`)) as unknown as {
    last_sign_in: string | Date | null;
    sessions: number;
    open_conversations: number;
    messages_sent: number;
  }[];
  return {
    ...u,
    createdAt: u.createdAt.toISOString(),
    workspaces: seats,
    stats: {
      lastSignInAt: n?.last_sign_in ? new Date(n.last_sign_in).toISOString() : null,
      sessions: n?.sessions ?? 0,
      openConversations: n?.open_conversations ?? 0,
      messagesSent: n?.messages_sent ?? 0,
    },
  };
}

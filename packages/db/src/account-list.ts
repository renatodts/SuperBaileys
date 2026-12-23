import { asc, eq, sql } from 'drizzle-orm';
import { normEmail } from './accounts.js';
import type { Tx } from './client.js';
import { foldSql } from './contacts.js';
import { InboxError } from './inbox.js';
import { agencies, agencyMembers, companies, companyMembers, users } from './schema.js';
import { escapeLike, fold } from './text.js';

// Every account of the installation, for the super-admin (90-account-list). Owner connection only:
// it reads across agencies, and gives names, roles and counts, never the data of a company.

export const ACCOUNTS_PAGE = 25;
export const SENT_DAYS = 30;

/** The highest thing an account can do now; null when it opens nothing. */
export type Permission = 'super' | 'master' | 'admin' | 'agent' | null;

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

// The same rule as `user_access()`: a blocked agency and an archived company give nothing.
const inCompany = (role: 'admin' | 'agent') => sql`exists (
  select 1 from company_members cm
  join companies c on c.id = cm.company_id and c.status = 'active'
  join agencies a on a.id = cm.agency_id and a.status = 'active'
  where cm.user_id = "users"."id" and cm.role = ${role})`;
const permission = sql<Permission>`case
  when ${users.isSuperAdmin} then 'super'
  when exists (
    select 1 from agency_members am
    join agencies a on a.id = am.agency_id and a.status = 'active'
    where am.user_id = "users"."id") then 'master'
  when ${inCompany('admin')} then 'admin'
  when ${inCompany('agent')} then 'agent'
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

export interface AccountAgency {
  id: string;
  name: string;
  status: 'active' | 'blocked';
  /** A master works in every active company: how many there are. Null for who is not one. */
  masterOf: number | null;
  /** The companies they are a member of; empty for a master, who has them all. */
  companies: {
    id: string;
    name: string;
    status: 'active' | 'archived';
    role: 'admin' | 'agent';
  }[];
}

export interface AccountDetails {
  id: string;
  name: string;
  email: string;
  isSuperAdmin: boolean;
  createdAt: string;
  agencies: AccountAgency[];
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
  const agency = { id: agencies.id, name: agencies.name, status: agencies.status };
  const masters = await tx
    .select({
      ...agency,
      masterOf: sql<number>`(select count(*)::int from companies c
        where c.agency_id = "agencies"."id" and c.status = 'active')`,
    })
    .from(agencyMembers)
    .innerJoin(agencies, eq(agencies.id, agencyMembers.agencyId))
    .where(eq(agencyMembers.userId, id));
  const seats = await tx
    .select({
      agency,
      company: {
        id: companies.id,
        name: companies.name,
        status: companies.status,
        role: companyMembers.role,
      },
    })
    .from(companyMembers)
    .innerJoin(companies, eq(companies.id, companyMembers.companyId))
    .innerJoin(agencies, eq(agencies.id, companyMembers.agencyId))
    .where(eq(companyMembers.userId, id))
    .orderBy(foldSql(companies.name), asc(companies.id));
  const list = new Map<string, AccountAgency>(
    masters.map((m) => [m.id, { ...m, companies: [] }] as const),
  );
  for (const s of seats) {
    const at = list.get(s.agency.id) ?? { ...s.agency, masterOf: null, companies: [] };
    if (at.masterOf === null) at.companies.push(s.company);
    list.set(at.id, at);
  }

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
    agencies: [...list.values()].sort(
      (a, b) => fold(a.name).localeCompare(fold(b.name)) || a.id.localeCompare(b.id),
    ),
    stats: {
      lastSignInAt: n?.last_sign_in ? new Date(n.last_sign_in).toISOString() : null,
      sessions: n?.sessions ?? 0,
      openConversations: n?.open_conversations ?? 0,
      messagesSent: n?.messages_sent ?? 0,
    },
  };
}

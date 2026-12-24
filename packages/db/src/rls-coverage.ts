import type postgres from 'postgres';
import { APP_ROLE } from './roles.js';

/** Tables the runtime role may only read and append to (AD-025, AD-113). */
export const APPEND_ONLY = ['audit_log', 'erasures'];

/** Of a person, read before any scope is known; the workspace is only the host a session is good for (AD-100). */
const OF_A_PERSON = ['user_sessions'];

/**
 * Lists every way the public schema breaks the tenant isolation rules of AD-003:
 * a table with `workspace_id`, `company_id` or `agency_id` must have row level security enabled and forced, at least one
 * policy, and DML granted to the runtime role; one with `workspace_id` or `company_id` must also have
 * policies that call `app_workspace_visible`, and `app_company_visible` when v0.1.0 has the table too, which
 * its `agency_id` tells (AD-138). Returns an empty list when the schema is safe.
 */
export async function findRlsGaps(sql: postgres.Sql): Promise<string[]> {
  const tables = await sql<
    { table: string; rls: boolean; forced: boolean; hasWorkspace: boolean; old: boolean }[]
  >`
    select c.relname as table, c.relrowsecurity as rls, c.relforcerowsecurity as forced,
      exists (
        select 1 from information_schema.columns k
        where k.table_schema = 'public' and k.table_name = c.relname and k.column_name in ('company_id', 'workspace_id')
      ) as "hasWorkspace",
      exists (
        select 1 from information_schema.columns k
        where k.table_schema = 'public' and k.table_name = c.relname and k.column_name = 'agency_id'
      ) as old
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relname <> all(${OF_A_PERSON})
      and exists (
        select 1 from information_schema.columns k
        where k.table_schema = 'public' and k.table_name = c.relname and k.column_name in ('agency_id', 'company_id', 'workspace_id')
      )
    order by c.relname
  `;
  const gaps: string[] = [];
  for (const t of tables) {
    if (!t.rls) gaps.push(`${t.table}: row level security not enabled`);
    if (!t.forced) gaps.push(`${t.table}: row level security not forced`);
    const policies = await sql<{ qual: string | null; check: string | null }[]>`
      select qual, with_check as check from pg_policies
      where schemaname = 'public' and tablename = ${t.table}
    `;
    if (policies.length === 0) gaps.push(`${t.table}: no policy`);
    const asks = [...(t.old ? ['app_company_visible'] : []), 'app_workspace_visible'];
    for (const visible of t.hasWorkspace ? asks : []) {
      const checks = policies.some(
        (p) =>
          (p.qual ?? '').includes(visible) &&
          // `false`: the runtime role only reads and locks
          (p.check === 'false' || (p.check ?? '').includes(visible)),
      );
      if (!checks) gaps.push(`${t.table}: has a workspace but no policy checks ${visible}`);
    }
    const [g] = await sql<{ sel: boolean; ins: boolean; upd: boolean; del: boolean }[]>`
      select has_table_privilege(${APP_ROLE}, ${`public.${t.table}`}, 'SELECT') as sel,
        has_table_privilege(${APP_ROLE}, ${`public.${t.table}`}, 'INSERT') as ins,
        has_table_privilege(${APP_ROLE}, ${`public.${t.table}`}, 'UPDATE') as upd,
        has_table_privilege(${APP_ROLE}, ${`public.${t.table}`}, 'DELETE') as del
    `;
    if (APPEND_ONLY.includes(t.table)) {
      if (!g?.sel || !g.ins) gaps.push(`${t.table}: ${APP_ROLE} lacks SELECT or INSERT`);
      if (g?.upd || g?.del)
        gaps.push(`${t.table}: append-only but ${APP_ROLE} may update or delete`);
    } else if (!g?.sel || !g.ins || !g.upd || !g.del) {
      gaps.push(`${t.table}: ${APP_ROLE} lacks DML grants`);
    }
  }
  return gaps;
}

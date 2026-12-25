import postgres from 'postgres';
import { SEARCH_PATH } from './client.js';

export const APP_ROLE = 'superbaileys_app';

/**
 * Creates the restricted runtime role, or resets its password, and grants it DML on every
 * table plus default privileges for tables the owner creates later. Runs as the owner.
 */
export async function ensureAppRole(ownerUrl: string, password: string): Promise<void> {
  if (!/^[A-Za-z0-9]+$/.test(password)) throw new Error('APP_DB_PASSWORD must be alphanumeric');
  const sql = postgres(ownerUrl, {
    max: 1,
    onnotice: () => {},
    connection: { search_path: SEARCH_PATH },
  });
  try {
    await sql.begin(async (tx) => {
      // Serialise concurrent boots: CREATE ROLE is not idempotent.
      await tx`select pg_advisory_xact_lock(7302118002)`;
      const existing = await tx`select 1 from pg_roles where rolname = ${APP_ROLE}`;
      const template =
        existing.length > 0
          ? 'ALTER ROLE %I WITH LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD %L'
          : 'CREATE ROLE %I WITH LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD %L';
      const rows =
        await tx`select format(${template}, ${APP_ROLE}::text, ${password}::text) as stmt`;
      await tx.unsafe(String(rows[0]?.stmt));
      const info = await tx`select current_database() as db, current_user as owner`;
      const db = String(info[0]?.db);
      const owner = String(info[0]?.owner);
      await tx.unsafe(`GRANT CONNECT ON DATABASE "${db}" TO ${APP_ROLE}`);
      await tx.unsafe(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE}`);
      await tx.unsafe(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE}`,
      );
      await tx.unsafe(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE}`);
      // The gateway's only cross-tenant read (AD-009): ids and intent of numbers to run.
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION wa_numbers_to_run() TO ${APP_ROLE}`);
      // Numbers being removed (128-remove-number): ids only.
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION wa_numbers_to_remove() TO ${APP_ROLE}`);
      // Request-time access lookup (AD-018): the given user's own memberships only.
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION user_access(uuid) TO ${APP_ROLE}`);
      // Agency-wide limits and the cross-agency reset check (05-accounts door 7, AD-024).
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION agency_usage(uuid, text) TO ${APP_ROLE}`);
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION user_outside_agency(uuid, uuid) TO ${APP_ROLE}`);
      // Public brand reads (06-white-label door 3): agency id and brand JSON only.
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION branding_for_host(text) TO ${APP_ROLE}`);
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION branding_for_agency(uuid) TO ${APP_ROLE}`);
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION panel_for_host(text) TO ${APP_ROLE}`);
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION panel_for_workspace(uuid) TO ${APP_ROLE}`);
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION default_brand() TO ${APP_ROLE}`);
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION tls_allowed_for_host(text) TO ${APP_ROLE}`);
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION webhook_for_call(uuid) TO ${APP_ROLE}`);
      // Workspaces with round-robin work (58-inbox-queues door 2): ids only.
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION queues_to_distribute() TO ${APP_ROLE}`);
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION queue_bot_entries() TO ${APP_ROLE}`);
      // Stores with a won deal to send (70-store-sale-link): ids only.
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION stores_to_send() TO ${APP_ROLE}`);
      // 73-store-check: stores whose orders are due, and the 30 days of the events
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION stores_to_check() TO ${APP_ROLE}`);
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION stores_to_read_team() TO ${APP_ROLE}`);
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION purge_store_events() TO ${APP_ROLE}`);
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION expire_store_messages() TO ${APP_ROLE}`);
      // 71-store-orders: whose store a signed message is for
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION store_for_call(uuid) TO ${APP_ROLE}`);
      // Workspaces whose tags the daily job compares (64-tag-suggestions): ids only.
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION workspaces_with_tags() TO ${APP_ROLE}`);
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION workspaces_to_index(integer) TO ${APP_ROLE}`);
      // 125-inbox-search: ids of the messages found, of the workspaces of the request only
      await tx.unsafe(
        `GRANT EXECUTE ON FUNCTION search_messages(text, timestamptz, uuid, integer) TO ${APP_ROLE}`,
      );
      // The audit log is append-only for the runtime role (AD-025), also after the grant above.
      await tx.unsafe(`REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM ${APP_ROLE}`);
      // 93-privacy (AD-113): what was erased is never changed, and the audit log loses a person only
      // through the function, which refuses while they exist.
      await tx.unsafe(`REVOKE UPDATE, DELETE, TRUNCATE ON erasures FROM ${APP_ROLE}`);
      await tx.unsafe(
        `GRANT EXECUTE ON FUNCTION anonymize_audit(uuid, uuid[], uuid[], uuid[], text[], text[]) TO ${APP_ROLE}`,
      );
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION workspaces_with_files_due() TO ${APP_ROLE}`);
      await tx.unsafe(`GRANT EXECUTE ON FUNCTION workspaces_with_retention_due() TO ${APP_ROLE}`);
      // Instance settings, AI settings and global skills: written by the super-admin through the owner pool
      // only (18-ai-tools door 1); every runtime reads them.
      await tx.unsafe(
        `REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ai_settings, ai_global_skills, ai_global_mcp_servers, instance_settings FROM ${APP_ROLE}`,
      );
      await tx.unsafe(
        `ALTER DEFAULT PRIVILEGES FOR ROLE "${owner}" IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${APP_ROLE}`,
      );
      await tx.unsafe(
        `ALTER DEFAULT PRIVILEGES FOR ROLE "${owner}" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${APP_ROLE}`,
      );
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** Throws when the connection's role would bypass row level security. */
export async function assertRestrictedRole(sql: postgres.Sql): Promise<void> {
  const rows = await sql`
    select current_user as name, rolsuper, rolbypassrls from pg_roles where rolname = current_user
  `;
  const row = rows[0];
  if (!row || row.rolsuper || row.rolbypassrls) {
    throw new Error(
      `DATABASE_URL must use a role subject to row level security (got "${row?.name}", which is superuser or has BYPASSRLS); use ${APP_ROLE}`,
    );
  }
}

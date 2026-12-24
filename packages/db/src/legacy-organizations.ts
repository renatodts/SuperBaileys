import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import { jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { type AuditActor, audit } from './accounts.js';
import { hostOf, normalizeDomain, type PanelPin, panelTarget, writePanelHost } from './branding.js';
import type { Db, Tx } from './client.js';
import { InboxError } from './inbox.js';
import { companies } from './schema.js';
import { withTenant } from './tenant.js';

// v0.1.0 kept companies inside organizations (`agencies`). Nothing else in the code knows them: triggers
// fill what it still reads (migration 0085), and what an installation that ran it still needs is here
// (118-workspaces-only). All of it goes with those tables, one version later.

const organizations = pgTable('agencies', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  status: text('status').notNull(),
  domain: text('domain'),
  domainSetup: jsonb('domain_setup'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

const organizationId = sql<string>`"companies"."agency_id"`;

/**
 * Of `companies`: v0.1.0 blocked its organization. Nobody gets in, as if it were archived; the same rule
 * as `user_access()`.
 */
export const shutByOrganization = sql<boolean>`exists (
  select 1 from agencies o where o.id = ${organizationId} and o.status = 'blocked')`;

/** Of `companies`: the domain its organization had, while it waits for a company. */
export const organizationDomain = sql<string | null>`(
  select o.domain from agencies o where o.id = ${organizationId})`;

/**
 * Opens the organization of a company when v0.1.0 blocked it, and archives the others it held, which were
 * shut with it. Null when it was not blocked.
 */
export async function openOrganization(
  tx: Tx,
  companyId: string,
): Promise<{ id: string; name: string }[] | null> {
  const [opened] = await tx
    .update(organizations)
    .set({ status: 'active', updatedAt: new Date() })
    .where(
      and(
        eq(organizations.status, 'blocked'),
        eq(
          organizations.id,
          tx.select({ id: organizationId }).from(companies).where(eq(companies.id, companyId)),
        ),
      ),
    )
    .returning({ id: organizations.id });
  if (!opened) return null;
  const shut = await tx
    .update(companies)
    .set({ status: 'archived' })
    .where(and(eq(organizationId, opened.id), eq(companies.status, 'active')))
    .returning({ id: companies.id, name: companies.name });
  return shut.filter((c) => c.id !== companyId);
}

// ------------------------------------------------------------------ queues and files

async function organizationOf(tx: Tx, companyId: string): Promise<string | null> {
  const [c] = await tx
    .select({ id: organizationId })
    .from(companies)
    .where(eq(companies.id, companyId));
  return c?.id ?? null;
}

/** For `setOldOrganizations` of `@superbaileys/shared`: what v0.1.0 asks for in every job and event. */
export const organizationReader = (db: Db) => (companyId: string) =>
  withTenant(db, { companyIds: [companyId] }, (tx) => organizationOf(tx, companyId));

/** Whether a panel's host is of this company, or of the organization it was in; the main host is of all. */
export async function pinHolds(db: Db, pin: PanelPin | null, companyId: string): Promise<boolean> {
  if (!pin) return true;
  if (pin.companyId !== null) return pin.companyId === companyId;
  return pin.organizationId === (await organizationReader(db)(companyId));
}

const FILE_KEY = /^(media|contacts|branding)\/([0-9a-f-]{36})\/(.*)$/;

/** The same files where v0.1.0 kept them, under the organization: some may be there still. */
export async function withOldKeys(tx: Tx, companyId: string, keys: string[]): Promise<string[]> {
  const mine = keys.flatMap((key) => {
    const m = FILE_KEY.exec(key);
    return m?.[2] === companyId ? [m] : [];
  });
  const organization = mine.length > 0 ? await organizationOf(tx, companyId) : null;
  if (!organization) return keys;
  return [
    ...keys,
    ...mine.map(([, kind, , rest]) => `${kind}/${organization}/${companyId}/${rest}`),
  ];
}

// ------------------------------------------------------------------ domains with no company yet

/** A domain an organization had when it stopped having any: it works as before until a company takes it. */
export interface WaitingDomain {
  domain: string;
  /** The organization's name: what the people of the domain know it by. */
  name: string;
  /** Its active companies, whose people the domain lets in; `domain`: one of its own. */
  workspaces: { id: string; name: string; domain: string | null }[];
}

/** Owner connection only, like the one below. */
export async function waitingDomains(tx: Tx): Promise<WaitingDomain[]> {
  const rows = await tx
    .select({
      domain: organizations.domain,
      name: organizations.name,
      id: companies.id,
      company: companies.name,
      own: companies.domain,
    })
    .from(organizations)
    .leftJoin(
      companies,
      and(
        eq(organizationId, organizations.id),
        eq(companies.status, 'active'),
        eq(organizations.status, 'active'),
      ),
    )
    .where(isNotNull(organizations.domain))
    .orderBy(asc(organizations.domain), asc(companies.name), asc(companies.id));
  const out = new Map<string, WaitingDomain>();
  for (const r of rows) {
    const domain = r.domain as string;
    const w = out.get(domain) ?? { domain, name: r.name, workspaces: [] };
    if (r.id) w.workspaces.push({ id: r.id, name: r.company ?? '', domain: r.own });
    out.set(domain, w);
  }
  return [...out.values()];
}

/**
 * Gives a waiting domain to one of its companies, live as it was, or lets it go with null (118
 * criterion 10). It leaves the organization first, so no host has two owners.
 */
export async function settleWaitingDomain(
  tx: Tx,
  actor: AuditActor,
  input: { domain: string; companyId: string | null },
  requestHost: string,
): Promise<void> {
  const domain = normalizeDomain(input.domain);
  const [a] = await tx
    .select()
    .from(organizations)
    .where(sql`lower(${organizations.domain}) = ${domain}`)
    .for('update');
  if (!a) throw new InboxError(404, 'not_found');
  // the person would be signed out in the middle of it
  if (domain === hostOf(requestHost)) throw new InboxError(422, 'domain_in_use');
  const clear = () =>
    tx
      .update(organizations)
      .set({ domain: null, domainSetup: null, updatedAt: new Date() })
      .where(eq(organizations.id, a.id));
  if (input.companyId === null) {
    await clear();
    await audit(tx, actor, {
      action: 'agency.domain_set',
      targetType: 'agency',
      targetId: a.id,
      detail: { from: a.domain, to: null },
    });
    return;
  }
  const [c] = await tx
    .select()
    .from(companies)
    .where(and(eq(companies.id, input.companyId), eq(organizationId, a.id)))
    .for('update');
  if (!c || c.status !== 'active' || a.status !== 'active') throw new InboxError(404, 'not_found');
  if (c.domain) throw new InboxError(409, 'workspace_has_domain', { domain: c.domain });
  await clear();
  // a registration of a host that is live is somebody's old one: it could never finish, only refuse this
  for (const t of [organizations, companies]) {
    await tx
      .update(t)
      .set({ domainSetup: sql`nullif(${t.domainSetup} - 'claim', '{}')` })
      .where(sql`lower(${t.domainSetup}->'claim'->>'domain') = ${domain}`);
  }
  const [now] = await tx
    .select({ setup: companies.domainSetup })
    .from(companies)
    .where(eq(companies.id, c.id));
  const live = (a.domainSetup as { live?: unknown } | null)?.live;
  const setup = { ...((now?.setup as object | null) ?? {}), ...(live ? { live } : {}) };
  const domainSetup = Object.keys(setup).length > 0 ? setup : null;
  if (!(await writePanelHost(tx, c.id, { domain, domainSetup })))
    throw new InboxError(409, 'domain_taken');
  await audit(tx, actor, {
    ...panelTarget({ companyId: c.id, companyName: c.name }, { from: null, to: domain }),
    action: 'company.domain_set',
  });
}

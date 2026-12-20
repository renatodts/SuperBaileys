import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// Tenant isolation (AD-003): every table under `agencies` carries `agency_id` and has forced
// row level security; company-scoped tables also carry `company_id`. Policies live in the
// hand-written migration `0001_rls.sql`; the rls-coverage test fails if a new table lacks them.

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

export const agencyStatus = pgEnum('agency_status', ['active', 'blocked']);
export const agencyRole = pgEnum('agency_role', ['master']);
export const companyRole = pgEnum('company_role', ['admin', 'agent']);
export const companyStatus = pgEnum('company_status', ['active', 'archived']);

export const agencies = pgTable(
  'agencies',
  {
    id: id(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    status: agencyStatus('status').notNull().default('active'),
    limits: jsonb('limits').notNull().default(sql`'{}'::jsonb`),
    branding: jsonb('branding').notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('agencies_slug_key').on(t.slug)],
);

/** Instance-level: a user may belong to several agencies/companies. No RLS. */
export const users = pgTable(
  'users',
  {
    id: id(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    isSuperAdmin: boolean('is_super_admin').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('users_email_key').on(sql`lower(${t.email})`)],
);

export const agencyMembers = pgTable(
  'agency_members',
  {
    id: id(),
    agencyId: uuid('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: agencyRole('role').notNull().default('master'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('agency_members_agency_user_key').on(t.agencyId, t.userId)],
);

export const companies = pgTable(
  'companies',
  {
    id: id(),
    agencyId: uuid('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    status: companyStatus('status').notNull().default('active'),
    timezone: text('timezone').notNull().default('America/Sao_Paulo'),
    businessHours: jsonb('business_hours').notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('companies_agency_idx').on(t.agencyId)],
);

export const companyMembers = pgTable(
  'company_members',
  {
    id: id(),
    agencyId: uuid('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'cascade' }),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: companyRole('role').notNull().default('agent'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('company_members_company_user_key').on(t.companyId, t.userId),
    index('company_members_user_idx').on(t.userId),
  ],
);

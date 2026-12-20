import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { type Db, hashPassword, schema, withSystem } from '@superbaileys/db';
import { and, eq, sql } from 'drizzle-orm';

// Operator CLI for agencies, companies and users (03-inbox S6, door 6). Owner connection only:
// the panel screens for accounts belong to the "Contas e acessos" milestone.

export interface AccountsCliContext {
  ownerDb: Db;
  out: (line: string) => void;
  /** Reads a password piped on stdin (`--password-stdin`). */
  readStdin: () => Promise<string>;
}

export const EXIT = { ok: 0, invalid: 1 } as const;
export const MIN_PASSWORD = 12;

const USAGE = `usage: accounts <command>
  agency add --name <text> --slug <slug>              create an agency
  company add --agency <id> --name <text>             create a company in an agency
  user add --email <e-mail> --name <text> [--password-stdin]
                                                      create a user; prints a generated password once
  user password --email <e-mail> [--password-stdin]  set a new password; prints it when generated
  member add --company <id> --email <e-mail> --role agent|admin
                                                      give a user access to a company (repeat to change the role)
  master add --agency <id> --email <e-mail>           make a user master of an agency`;

class CliError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 16 characters from an unambiguous alphabet. */
export function generatePassword(): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return [...randomBytes(16)].map((b) => alphabet[b % alphabet.length]).join('');
}

function need(values: Record<string, unknown>, name: string): string {
  const v = values[name];
  if (typeof v !== 'string' || !v.trim()) throw new CliError(`--${name} is required`);
  return v.trim();
}

async function passwordFrom(
  ctx: AccountsCliContext,
  fromStdin: boolean,
): Promise<{ password: string; generated: boolean }> {
  if (!fromStdin) return { password: generatePassword(), generated: true };
  const password = (await ctx.readStdin()).replace(/\r?\n$/, '');
  if (password.length < MIN_PASSWORD) {
    throw new CliError(`password must have at least ${MIN_PASSWORD} characters`);
  }
  return { password, generated: false };
}

async function userByEmail(ctx: AccountsCliContext, email: string) {
  const [u] = await withSystem(ctx.ownerDb, (tx) =>
    tx.select().from(schema.users).where(sql`lower(${schema.users.email}) = lower(${email})`),
  );
  if (!u) throw new CliError(`unknown e-mail: ${email}`);
  return u;
}

export async function runAccountsCli(argv: string[], ctx: AccountsCliContext): Promise<number> {
  const [group, action, ...rest] = argv;
  try {
    const { values } = parseArgs({
      args: rest,
      options: {
        name: { type: 'string' },
        slug: { type: 'string' },
        agency: { type: 'string' },
        company: { type: 'string' },
        email: { type: 'string' },
        role: { type: 'string' },
        'password-stdin': { type: 'boolean' },
      },
      strict: true,
      allowPositionals: false,
    });
    const cmd = `${group ?? ''} ${action ?? ''}`;
    switch (cmd) {
      case 'agency add': {
        const name = need(values, 'name');
        const slug = need(values, 'slug');
        if (!/^[a-z0-9-]{2,60}$/.test(slug)) throw new CliError('slug must be 2-60 of a-z, 0-9, -');
        const [row] = await withSystem(ctx.ownerDb, (tx) =>
          tx.insert(schema.agencies).values({ name, slug }).onConflictDoNothing().returning(),
        );
        if (!row) throw new CliError(`slug already used: ${slug}`);
        ctx.out(row.id);
        return EXIT.ok;
      }
      case 'company add': {
        const agencyId = need(values, 'agency');
        const name = need(values, 'name');
        if (!UUID.test(agencyId)) throw new CliError(`unknown agency: ${agencyId}`);
        const row = await withSystem(ctx.ownerDb, async (tx) => {
          const [a] = await tx
            .select()
            .from(schema.agencies)
            .where(eq(schema.agencies.id, agencyId));
          if (!a) return null;
          const [c] = await tx.insert(schema.companies).values({ agencyId, name }).returning();
          return c ?? null;
        });
        if (!row) throw new CliError(`unknown agency: ${agencyId}`);
        ctx.out(row.id);
        return EXIT.ok;
      }
      case 'user add': {
        const email = need(values, 'email');
        const name = need(values, 'name');
        if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new CliError(`invalid e-mail: ${email}`);
        const { password, generated } = await passwordFrom(ctx, !!values['password-stdin']);
        const passwordHash = await hashPassword(password);
        const [row] = await withSystem(ctx.ownerDb, (tx) =>
          tx
            .insert(schema.users)
            .values({ email, name, passwordHash })
            .onConflictDoNothing()
            .returning(),
        );
        if (!row) throw new CliError('e-mail already registered');
        ctx.out(row.id);
        if (generated) ctx.out(`password: ${password}`);
        return EXIT.ok;
      }
      case 'user password': {
        const user = await userByEmail(ctx, need(values, 'email'));
        const { password, generated } = await passwordFrom(ctx, !!values['password-stdin']);
        const passwordHash = await hashPassword(password);
        await withSystem(ctx.ownerDb, async (tx) => {
          await tx
            .update(schema.users)
            .set({ passwordHash, updatedAt: new Date() })
            .where(eq(schema.users.id, user.id));
          // a new password ends every open session of the user
          await tx.delete(schema.userSessions).where(eq(schema.userSessions.userId, user.id));
        });
        ctx.out(user.id);
        if (generated) ctx.out(`password: ${password}`);
        return EXIT.ok;
      }
      case 'member add': {
        const companyId = need(values, 'company');
        const role = need(values, 'role');
        if (role !== 'agent' && role !== 'admin')
          throw new CliError(`role must be agent or admin, got: ${role}`);
        if (!UUID.test(companyId)) throw new CliError(`unknown company: ${companyId}`);
        const user = await userByEmail(ctx, need(values, 'email'));
        const row = await withSystem(ctx.ownerDb, async (tx) => {
          const [c] = await tx
            .select()
            .from(schema.companies)
            .where(eq(schema.companies.id, companyId));
          if (!c) return null;
          const [m] = await tx
            .insert(schema.companyMembers)
            .values({ agencyId: c.agencyId, companyId, userId: user.id, role })
            .onConflictDoUpdate({
              target: [schema.companyMembers.companyId, schema.companyMembers.userId],
              set: { role },
            })
            .returning();
          return m ?? null;
        });
        if (!row) throw new CliError(`unknown company: ${companyId}`);
        ctx.out(row.id);
        return EXIT.ok;
      }
      case 'master add': {
        const agencyId = need(values, 'agency');
        if (!UUID.test(agencyId)) throw new CliError(`unknown agency: ${agencyId}`);
        const user = await userByEmail(ctx, need(values, 'email'));
        const id = await withSystem(ctx.ownerDb, async (tx) => {
          const [a] = await tx
            .select()
            .from(schema.agencies)
            .where(eq(schema.agencies.id, agencyId));
          if (!a) return null;
          await tx
            .insert(schema.agencyMembers)
            .values({ agencyId, userId: user.id })
            .onConflictDoNothing();
          const [m] = await tx
            .select()
            .from(schema.agencyMembers)
            .where(
              and(
                eq(schema.agencyMembers.agencyId, agencyId),
                eq(schema.agencyMembers.userId, user.id),
              ),
            );
          return m?.id ?? null;
        });
        if (!id) throw new CliError(`unknown agency: ${agencyId}`);
        ctx.out(id);
        return EXIT.ok;
      }
      default:
        ctx.out(USAGE);
        return EXIT.invalid;
    }
  } catch (err) {
    if (err instanceof CliError) {
      ctx.out(err.message);
      return EXIT.invalid;
    }
    if (err instanceof TypeError && (err as { code?: string }).code?.startsWith('ERR_PARSE_ARGS')) {
      ctx.out(err.message);
      ctx.out(USAGE);
      return EXIT.invalid;
    }
    throw err;
  }
}

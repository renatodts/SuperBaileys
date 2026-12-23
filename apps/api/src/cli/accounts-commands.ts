import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import {
  type AuditActor,
  createUser,
  type Db,
  findUserByEmail,
  InboxError,
  insertAgency,
  insertAgencyMaster,
  insertCompany,
  MIN_PASSWORD,
  setUserPassword,
  upsertCompanyMember,
  withSystem,
} from '@superbaileys/db';

// Operator CLI for agencies, companies and users (03-inbox S6, door 6). Owner connection only.
// Every command calls the same account functions as the api's routes (`@superbaileys/db`
// accounts.ts, 05-accounts), so the rules and the audit log are shared; the CLI only parses
// arguments and words the errors. As the operator, it bypasses agency limits.

export interface AccountsCliContext {
  ownerDb: Db;
  out: (line: string) => void;
  /** Reads a password piped on stdin (`--password-stdin`). */
  readStdin: () => Promise<string>;
}

export const EXIT = { ok: 0, invalid: 1 } as const;
export { MIN_PASSWORD };

/** Who the audit log names for CLI changes. */
const CLI_ACTOR: AuditActor = { id: null, name: 'CLI do operador' };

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
  return { password: (await ctx.readStdin()).replace(/\r?\n$/, ''), generated: false };
}

async function userByEmail(ctx: AccountsCliContext, email: string) {
  const u = await findUserByEmail(ctx.ownerDb, email);
  if (!u) throw new CliError(`unknown e-mail: ${email}`);
  return u;
}

/** Runs a shared account function and words its errors for the operator. */
async function shared<T>(fn: () => Promise<T>, words: Partial<Record<string, string>>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof InboxError) {
      if (err.code === 'weak_password') {
        throw new CliError(`password must have at least ${MIN_PASSWORD} characters`);
      }
      throw new CliError(words[err.code] ?? err.code);
    }
    throw err;
  }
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
        const row = await shared(
          () => withSystem(ctx.ownerDb, (tx) => insertAgency(tx, CLI_ACTOR, { name, slug })),
          {
            invalid_request: 'slug must be 2-60 of a-z, 0-9, -',
            slug_taken: `slug already used: ${slug}`,
            mode_single_agency:
              'the operation mode takes one agency; change it in Settings > Platform',
          },
        );
        ctx.out(row.id);
        return EXIT.ok;
      }
      case 'company add': {
        const agencyId = need(values, 'agency');
        const name = need(values, 'name');
        if (!UUID.test(agencyId)) throw new CliError(`unknown agency: ${agencyId}`);
        const row = await shared(
          () => withSystem(ctx.ownerDb, (tx) => insertCompany(tx, CLI_ACTOR, agencyId, name)),
          {
            not_found: `unknown agency: ${agencyId}`,
            invalid_request: 'name must be 1-80 characters',
            mode_single_company:
              'the operation mode takes one company; change it in Settings > Platform',
          },
        );
        ctx.out(row.id);
        return EXIT.ok;
      }
      case 'user add': {
        const email = need(values, 'email');
        const name = need(values, 'name');
        const { password, generated } = await passwordFrom(ctx, !!values['password-stdin']);
        const row = await shared(() => createUser(ctx.ownerDb, { email, name, password }), {
          invalid_request: `invalid e-mail: ${email}`,
          email_taken: 'e-mail already registered',
        });
        ctx.out(row.id);
        if (generated) ctx.out(`password: ${password}`);
        return EXIT.ok;
      }
      case 'user password': {
        const user = await userByEmail(ctx, need(values, 'email'));
        const { password, generated } = await passwordFrom(ctx, !!values['password-stdin']);
        // a new password ends every open session of the user
        await shared(
          () => withSystem(ctx.ownerDb, (tx) => setUserPassword(tx, user.id, password)),
          {},
        );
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
        const row = await shared(
          () =>
            withSystem(ctx.ownerDb, (tx) =>
              upsertCompanyMember(tx, CLI_ACTOR, { companyId, userId: user.id, role }),
            ),
          { not_found: `unknown company: ${companyId}` },
        );
        ctx.out(row.id);
        return EXIT.ok;
      }
      case 'master add': {
        const agencyId = need(values, 'agency');
        if (!UUID.test(agencyId)) throw new CliError(`unknown agency: ${agencyId}`);
        const user = await userByEmail(ctx, need(values, 'email'));
        const row = await shared(
          () =>
            withSystem(ctx.ownerDb, (tx) => insertAgencyMaster(tx, CLI_ACTOR, agencyId, user.id)),
          { not_found: `unknown agency: ${agencyId}` },
        );
        ctx.out(row.id);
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

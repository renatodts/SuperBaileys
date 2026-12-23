import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import {
  type AuditActor,
  companyFilePrefixes,
  companyToErase,
  createUser,
  type Db,
  eraseCompany,
  eraseUser,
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
  /** Deletes the files under a prefix; missing without the S3 variables. */
  deleteFiles?: ((prefix: string) => Promise<number>) | undefined;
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
  master add --agency <id> --email <e-mail>           make a user master of an agency
  company erase --company <id> --confirm <its name>   delete an archived company with everything in it, files too
  user erase --email <e-mail> --confirm <the same>    delete a person's account; what they did keeps their name
                                                      both cannot be undone`;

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
        confirm: { type: 'string' },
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
      case 'company erase': {
        const companyId = need(values, 'company');
        const confirm = need(values, 'confirm');
        if (!UUID.test(companyId)) throw new CliError(`unknown company: ${companyId}`);
        const { deleteFiles } = ctx;
        if (!deleteFiles) throw new CliError('the S3 variables are needed to delete the files');
        const words = {
          not_found: `unknown company: ${companyId}`,
          company_active: 'archive the company in the panel first',
          wrong_name: '--confirm must be the name of the company',
        };
        const files = async (of: { id: string; agencyId: string }) => {
          let n = 0;
          for (const prefix of companyFilePrefixes(of)) n += await deleteFiles(prefix);
          return n;
        };
        // files first: a failure leaves the company, and the command runs again. The company stays locked
        // meanwhile, so nobody unarchives it without its files
        const { company, first } = await shared(
          () =>
            withSystem(ctx.ownerDb, async (tx) => {
              const company = await companyToErase(tx, companyId, confirm);
              const first = await files(company);
              await eraseCompany(tx, CLI_ACTOR, companyId, confirm);
              return { company, first };
            }),
          words,
        );
        // what a download under way stored meanwhile
        const deleted = first + (await files(company));
        ctx.out(`erased: ${companyId}, ${deleted} files`);
        return EXIT.ok;
      }
      case 'user erase': {
        const email = need(values, 'email');
        if (need(values, 'confirm').toLowerCase() !== email.toLowerCase())
          throw new CliError('--confirm must be the same e-mail');
        await shared(() => withSystem(ctx.ownerDb, (tx) => eraseUser(tx, CLI_ACTOR, email)), {
          not_found: `unknown e-mail: ${email}`,
          super_admin: 'the super-admin cannot be erased',
          last_admin: 'the only admin of a company: make somebody else admin first',
          last_master: 'the only master of an agency: make somebody else master first',
        });
        ctx.out('erased');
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

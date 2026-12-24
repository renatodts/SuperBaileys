import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import {
  type AuditActor,
  createUser,
  type Db,
  eraseUser,
  eraseWorkspace,
  findUserByEmail,
  InboxError,
  insertWorkspace,
  MIN_PASSWORD,
  setUserPassword,
  upsertWorkspaceMember,
  withSystem,
  workspaceFilePrefixes,
  workspaceToErase,
} from '@superbaileys/db';
import { currentCommand } from './legacy-names.js';

// Operator CLI for workspaces and users (03-inbox S6, door 6). Owner connection only.
// Every command calls the same account functions as the api's routes (`@superbaileys/db`
// accounts.ts, 05-accounts), so the rules and the audit log are shared; the CLI only parses
// arguments and words the errors. As the operator, it bypasses the limits.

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
  workspace add --name <text>                           create a workspace
  user add --email <e-mail> --name <text> [--password-stdin]
                                                      create a user; prints a generated password once
  user password --email <e-mail> [--password-stdin]  set a new password; prints it when generated
  member add --workspace <id> --email <e-mail> --role agent|admin
                                                      give a user access to a workspace (repeat to change the role)
  workspace erase --workspace <id> --confirm <its name>   delete an archived workspace with everything in it, files too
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
  const current = currentCommand(argv);
  const code = await runCurrent(current.argv, ctx);
  if (current.notice) ctx.out(current.notice);
  return code;
}

async function runCurrent(argv: string[], ctx: AccountsCliContext): Promise<number> {
  const [group, action, ...rest] = argv;
  try {
    const { values } = parseArgs({
      args: rest,
      options: {
        name: { type: 'string' },
        slug: { type: 'string' },
        agency: { type: 'string' },
        workspace: { type: 'string' },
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
      case 'agency add':
        throw new CliError(
          'there are no agencies any more: workspace add --name <text> creates a workspace on its own',
        );
      case 'master add':
        throw new CliError(
          'there are no masters any more: member add --workspace <id> --email <e-mail> --role admin, once for each workspace',
        );
      case 'workspace add': {
        const name = need(values, 'name');
        const row = await shared(
          () => withSystem(ctx.ownerDb, (tx) => insertWorkspace(tx, CLI_ACTOR, name)),
          {
            invalid_request: 'name must be 1-80 characters',
            mode_single_workspace:
              'the operation mode takes one workspace; change it in Settings > Platform',
          },
        );
        ctx.out(row.id);
        if (values.agency) ctx.out('--agency was ignored: a workspace is on its own now');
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
        const workspaceId = need(values, 'workspace');
        const role = need(values, 'role');
        if (role !== 'agent' && role !== 'admin')
          throw new CliError(`role must be agent or admin, got: ${role}`);
        if (!UUID.test(workspaceId)) throw new CliError(`unknown workspace: ${workspaceId}`);
        const user = await userByEmail(ctx, need(values, 'email'));
        const row = await shared(
          () =>
            withSystem(ctx.ownerDb, (tx) =>
              upsertWorkspaceMember(tx, CLI_ACTOR, { workspaceId, userId: user.id, role }),
            ),
          { not_found: `unknown workspace: ${workspaceId}` },
        );
        ctx.out(row.id);
        return EXIT.ok;
      }
      case 'workspace erase': {
        const workspaceId = need(values, 'workspace');
        const confirm = need(values, 'confirm');
        if (!UUID.test(workspaceId)) throw new CliError(`unknown workspace: ${workspaceId}`);
        const { deleteFiles } = ctx;
        if (!deleteFiles) throw new CliError('the S3 variables are needed to delete the files');
        const words = {
          not_found: `unknown workspace: ${workspaceId}`,
          workspace_active: 'archive the workspace in the panel first',
          wrong_name: '--confirm must be the name of the workspace',
        };
        const files = async (prefixes: string[]) => {
          let n = 0;
          for (const prefix of prefixes) n += await deleteFiles(prefix);
          return n;
        };
        // files first: a failure leaves the workspace, and the command runs again. The workspace stays locked
        // meanwhile, so nobody unarchives it without its files
        const { prefixes, first } = await shared(
          () =>
            withSystem(ctx.ownerDb, async (tx) => {
              await workspaceToErase(tx, workspaceId, confirm);
              const prefixes = await workspaceFilePrefixes(tx, workspaceId);
              const first = await files(prefixes);
              await eraseWorkspace(tx, CLI_ACTOR, workspaceId, confirm);
              return { prefixes, first };
            }),
          words,
        );
        // what a download under way stored meanwhile
        const deleted = first + (await files(prefixes));
        ctx.out(`erased: ${workspaceId}, ${deleted} files`);
        return EXIT.ok;
      }
      case 'user erase': {
        const email = need(values, 'email');
        if (need(values, 'confirm').toLowerCase() !== email.toLowerCase())
          throw new CliError('--confirm must be the same e-mail');
        await shared(() => withSystem(ctx.ownerDb, (tx) => eraseUser(tx, CLI_ACTOR, email)), {
          not_found: `unknown e-mail: ${email}`,
          super_admin: 'the super-admin cannot be erased',
          last_admin: 'the only admin of a workspace: make somebody else admin first',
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

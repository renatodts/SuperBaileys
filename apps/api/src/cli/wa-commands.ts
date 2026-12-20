import { parseArgs } from 'node:util';
import {
  type AuthCipher,
  authKeyAad,
  createWaNumber,
  type Db,
  getWaNumber,
  listWaNumbers,
  readAuthRow,
  schema,
  setDesiredState,
  type WaNumber,
  withSystem,
} from '@superbaileys/db';
import { enqueueSend, toRecipientJid, WA_KEYS, WA_PAIR_TTL_S } from '@superbaileys/shared';
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import QRCode from 'qrcode';

export interface WaCliContext {
  ownerDb: Db;
  redis: Redis;
  cipher: AuthCipher;
  out: (line: string) => void;
  production: boolean;
  pollMs?: number;
  queuePrefix?: string;
}

/** Exit codes of the operator CLI (plan Surface). */
export const EXIT = { ok: 0, invalid: 1, timeout: 2 } as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const USAGE = `usage: wa <command>
  seed                                   create a dev agency and company (not in production)
  add --company <id> --label <text>      register a WhatsApp number for a company
  connect <numberId> [--timeout 180]     start the session; prints the QR, waits for connected
  pair <numberId> --phone <digits>       link by pairing code instead of QR
  send <numberId> --to <digits|jid> --text <text> [--quote <waMessageId>]
  stop <numberId>                        end the session, keep the credentials
  logout <numberId>                      unlink the number and delete its credentials
  list [--problems]                      numbers and their status`;

class CliError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function findNumber(ctx: WaCliContext, id: string | undefined): Promise<WaNumber> {
  if (!id || !UUID.test(id)) throw new CliError('number not found', EXIT.invalid);
  const n = await getWaNumber(ctx.ownerDb, id);
  if (!n) throw new CliError('number not found', EXIT.invalid);
  return n;
}

async function nudge(ctx: WaCliContext, numberId: string): Promise<void> {
  await ctx.redis.publish(WA_KEYS.control, JSON.stringify({ numberId }));
}

/** Linked = WhatsApp confirmed the device (`creds.account`), not just a pairing request. */
async function isLinked(ctx: WaCliContext, n: WaNumber): Promise<boolean> {
  const row = await readAuthRow(ctx.ownerDb, n, 'creds', 'creds');
  if (!row) return false;
  try {
    const json = ctx.cipher.decrypt(row, authKeyAad(n.id, 'creds', 'creds')).toString('utf8');
    return !!(JSON.parse(json) as { account?: unknown }).account;
  } catch {
    return false;
  }
}

const FINAL_FAILURES = new Set(['qr_expired', 'logged_out', 'forbidden']);
/** A connected number whose heartbeat (every 30 s) is this recent is live. */
const ALIVE_MS = 60_000;

/** Waits for the number to report `connected` after `since`, printing QR or pairing code as they come. */
async function waitConnected(
  ctx: WaCliContext,
  n: WaNumber,
  since: Date,
  timeoutS: number,
  mode: 'qr' | 'pair',
): Promise<number> {
  const deadline = Date.now() + timeoutS * 1000;
  let lastShown: string | null = null;
  while (Date.now() < deadline) {
    const row = await getWaNumber(ctx.ownerDb, n.id);
    const fresh = row?.lastStatusAt && row.lastStatusAt.getTime() >= since.getTime();
    // An already-open session publishes no new `connected`: its recent heartbeat proves it.
    const alive =
      row?.status === 'connected' &&
      row.desiredState === 'running' &&
      !!row.lastSeenAt &&
      Date.now() - row.lastSeenAt.getTime() <= ALIVE_MS;
    if (row && ((fresh && row.status === 'connected') || alive)) {
      ctx.out(`connected ${row.phone ?? ''}`.trim());
      return EXIT.ok;
    }
    const parked = row?.status === 'disconnected' && row.desiredState === 'stopped';
    if (row && fresh && (FINAL_FAILURES.has(row.status) || parked)) {
      ctx.out(`${row.status}${row.statusReason ? ` (${row.statusReason})` : ''}`);
      return EXIT.timeout;
    }
    const shown =
      mode === 'pair'
        ? await ctx.redis.get(WA_KEYS.pairCode(n.id))
        : await ctx.redis.get(WA_KEYS.qr(n.id));
    if (shown && shown !== lastShown) {
      lastShown = shown;
      if (mode === 'pair') ctx.out(`pairing code: ${shown}`);
      else ctx.out(await QRCode.toString(shown, { type: 'terminal', small: true }));
    }
    await sleep(ctx.pollMs ?? 1000);
  }
  ctx.out('timed out waiting for the number to connect');
  return EXIT.timeout;
}

function formatRow(n: WaNumber): string {
  return [
    n.id,
    n.status + (n.statusReason ? `(${n.statusReason})` : ''),
    `desired=${n.desiredState}`,
    n.phone ?? '-',
    `seen=${n.lastSeenAt?.toISOString() ?? '-'}`,
    `msg=${n.lastMessageAt?.toISOString() ?? '-'}`,
    JSON.stringify(n.label),
  ].join('  ');
}

export async function runWaCli(argv: string[], ctx: WaCliContext): Promise<number> {
  const [command, ...rest] = argv;
  try {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        company: { type: 'string' },
        label: { type: 'string' },
        timeout: { type: 'string' },
        phone: { type: 'string' },
        to: { type: 'string' },
        text: { type: 'string' },
        quote: { type: 'string' },
        problems: { type: 'boolean' },
      },
    });
    switch (command) {
      case 'seed': {
        if (ctx.production) throw new CliError('seed is for development only', EXIT.invalid);
        const ids = await withSystem(ctx.ownerDb, async (tx) => {
          let [agency] = await tx
            .select()
            .from(schema.agencies)
            .where(eq(schema.agencies.slug, 'dev'));
          if (!agency)
            [agency] = await tx
              .insert(schema.agencies)
              .values({ name: 'Dev agency', slug: 'dev' })
              .returning();
          if (!agency) throw new Error('seed failed');
          let [company] = await tx
            .select()
            .from(schema.companies)
            .where(eq(schema.companies.agencyId, agency.id));
          if (!company)
            [company] = await tx
              .insert(schema.companies)
              .values({ agencyId: agency.id, name: 'Demo company' })
              .returning();
          if (!company) throw new Error('seed failed');
          return { agency: agency.id, company: company.id };
        });
        ctx.out(`agency ${ids.agency}`);
        ctx.out(`company ${ids.company}`);
        return EXIT.ok;
      }
      case 'add': {
        const companyId = values.company;
        const label = values.label?.trim();
        if (!label) throw new CliError('--label is required', EXIT.invalid);
        if (!companyId || !UUID.test(companyId))
          throw new CliError('company not found', EXIT.invalid);
        const n = await createWaNumber(ctx.ownerDb, { companyId, label });
        if (!n) throw new CliError('company not found', EXIT.invalid);
        ctx.out(n.id);
        return EXIT.ok;
      }
      case 'connect': {
        const n = await findNumber(ctx, positionals[0]);
        const timeout = values.timeout ? Number(values.timeout) : 180;
        if (!Number.isFinite(timeout) || timeout <= 0)
          throw new CliError('invalid --timeout', EXIT.invalid);
        const since = new Date();
        await setDesiredState(ctx.ownerDb, n.id, 'running');
        await nudge(ctx, n.id);
        return await waitConnected(ctx, n, since, timeout, 'qr');
      }
      case 'pair': {
        const n = await findNumber(ctx, positionals[0]);
        const phone = values.phone ?? '';
        if (!/^\d{10,15}$/.test(phone)) throw new CliError('invalid phone', EXIT.invalid);
        if (await isLinked(ctx, n)) throw new CliError('already linked', EXIT.invalid);
        const timeout = values.timeout ? Number(values.timeout) : 180;
        const since = new Date();
        await ctx.redis.set(
          WA_KEYS.pairRequest(n.id),
          JSON.stringify({ phone }),
          'EX',
          WA_PAIR_TTL_S,
        );
        await setDesiredState(ctx.ownerDb, n.id, 'running');
        await nudge(ctx, n.id);
        return await waitConnected(ctx, n, since, timeout, 'pair');
      }
      case 'send': {
        const n = await findNumber(ctx, positionals[0]);
        const to = values.to ?? '';
        if (!toRecipientJid(to)) throw new CliError('invalid recipient', EXIT.invalid);
        const text = values.text ?? '';
        if (!text || text.length > 4096)
          throw new CliError('--text must have 1 to 4096 characters', EXIT.invalid);
        const job = await enqueueSend(
          ctx.redis,
          {
            numberId: n.id,
            agencyId: n.agencyId,
            companyId: n.companyId,
            to,
            text,
            quotedId: values.quote,
          },
          { prefix: ctx.queuePrefix },
        );
        ctx.out(`queued ${job.clientMessageId}`);
        return EXIT.ok;
      }
      case 'stop':
      case 'logout': {
        const n = await findNumber(ctx, positionals[0]);
        await setDesiredState(ctx.ownerDb, n.id, command === 'stop' ? 'stopped' : 'logout');
        await nudge(ctx, n.id);
        ctx.out(`${command} requested`);
        return EXIT.ok;
      }
      case 'list': {
        const rows = await listWaNumbers(ctx.ownerDb, { problemsOnly: !!values.problems });
        for (const n of rows) ctx.out(formatRow(n));
        return EXIT.ok;
      }
      default:
        ctx.out(USAGE);
        return EXIT.invalid;
    }
  } catch (err) {
    if (err instanceof CliError) {
      ctx.out(err.message);
      return err.code;
    }
    if (
      err instanceof TypeError &&
      'code' in err &&
      String(err.code).startsWith('ERR_PARSE_ARGS')
    ) {
      ctx.out(err.message);
      return EXIT.invalid;
    }
    throw err;
  }
}

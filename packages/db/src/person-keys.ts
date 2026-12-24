import { createHmac, hkdfSync } from 'node:crypto';
import { contactsText, type WaSpecial } from '@superbaileys/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from './client.js';
import { phoneVariants } from './phone.js';
import { erasures } from './schema.js';

// How the system knows that somebody was erased without keeping who (93-privacy doors 1 and 2, AD-113):
// keyed hashes of their WhatsApp ids and e-mails. A plain hash of a phone is guessed in minutes, so the key
// comes from APP_SECRET and is never in the database. A new APP_SECRET forgets every erasure.

/** The keyed hash of a WhatsApp id or an e-mail, within one workspace. */
export type PersonKeys = (workspaceId: string, id: string) => string;

export function createPersonKeys(appSecret: string): PersonKeys {
  const key = Buffer.from(
    hkdfSync('sha256', appSecret, 'superbaileys', 'erasures/v1', 32) as ArrayBuffer,
  );
  return (workspaceId, id) =>
    createHmac('sha256', key).update(`${workspaceId}:${id.trim().toLowerCase()}`).digest('hex');
}

/**
 * Taken before any other lock by whoever stores something about a person (`share`) and by an erasure
 * (`exclusive`): what is being stored ends first and is erased too, and what comes later sees the erasure.
 */
export async function lockErasures(
  tx: Tx,
  workspaceId: string,
  mode: 'share' | 'exclusive',
): Promise<void> {
  const key = sql`hashtextextended(${`erase:${workspaceId}`}, 0)`;
  await tx.execute(
    mode === 'share'
      ? sql`select pg_advisory_xact_lock_shared(${key})`
      : sql`select pg_advisory_xact_lock(${key})`,
  );
}

/**
 * When each of these ids was last erased at the person's request; ids never erased are absent. Takes the
 * shared lock. Without the keys it cannot tell, so it refuses instead of storing the person again.
 */
export async function erasedUntil(
  tx: Tx,
  workspaceId: string,
  keys: PersonKeys | undefined,
  ids: (string | null | undefined)[],
): Promise<Map<string, Date>> {
  await lockErasures(tx, workspaceId, 'share');
  const out = new Map<string, Date>();
  const list = [...new Set(ids.filter((v): v is string => !!v))];
  if (list.length === 0) return out;
  const asked = and(eq(erasures.workspaceId, workspaceId), eq(erasures.kind, 'request'));
  const [some] = await tx.select({ id: erasures.id }).from(erasures).where(asked).limit(1);
  if (!some) return out;
  if (!keys)
    throw new Error('this workspace has erasures: the person keys are needed to store more');
  const byKey = new Map(list.map((id) => [keys(workspaceId, id), id]));
  const rows = await tx
    .select({ keys: erasures.personKeys, at: erasures.erasedAt })
    .from(erasures)
    .where(and(asked, sql`${erasures.personKeys} && ${sql.param([...byKey.keys()])}::text[]`));
  for (const row of rows) {
    for (const key of row.keys) {
      const id = byKey.get(key);
      if (id && (out.get(id) ?? new Date(0)) < row.at) out.set(id, row.at);
    }
  }
  return out;
}

/** What replaces `@<number>` of somebody erased in a group message. */
export const ERASED_MENTION = '@…';

const user = (jid: string) => jid.split('@')[0]?.split(':')[0] ?? jid;

/** The text without the numbers of these people, in the form a mention has. */
export function withoutMentions(text: string, ids: ReadonlySet<string>): string {
  const users = new Set([...ids].map(user));
  return text.replace(/@(\d+)/g, (token, digits: string) =>
    users.has(digits) ? ERASED_MENTION : token,
  );
}

/** The WhatsApp ids that the phones of a contact card stand for. */
export const cardIds = (phones: string[]): string[] =>
  phones.flatMap((v) =>
    phoneVariants(v.replace(/\D/g, '')).map((digits) => `${digits}@s.whatsapp.net`),
  );

/** A message of contact cards without the ones of these people; null when none of the cards is theirs. */
export function withoutCards(
  special: WaSpecial | undefined,
  ids: ReadonlySet<string>,
): { special: WaSpecial | undefined; text: string } | null {
  if (special?.type !== 'contacts') return null;
  const left = special.contacts.filter((c) => !cardIds(c.phones).some((v) => ids.has(v)));
  if (left.length === special.contacts.length) return null;
  return left.length
    ? { special: { type: 'contacts', contacts: left }, text: contactsText(left) }
    : { special: undefined, text: '…' };
}

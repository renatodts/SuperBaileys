import { eq } from 'drizzle-orm';
import type { Db, Tx } from './client.js';
import { InboxError } from './inbox.js';
import { users } from './schema.js';

// The attendant's signature on the messages they send (57-inbox-replies S2): off by default, per
// person, stored with each message so a repeat of the send is the same text.

export const SIGNATURE_MAX = 40;
/** Characters WhatsApp reads as formatting, which would break the bold line. */
const FORMATTING = /[*_~`]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing them is the point
const CONTROL = /[\u0000-\u001f\u007f]/;

export interface SignaturePreference {
  signMessages: boolean;
  /** What the person typed; null means their own name. */
  signature: string | null;
}

/** A typed signature, or null to go back to the person's name (criterion 10). */
export function cleanSignature(raw: string | null): string | null {
  const v = (raw ?? '').trim();
  if (!v) return null;
  if (v.length > SIGNATURE_MAX || FORMATTING.test(v) || CONTROL.test(v)) {
    throw new InboxError(400, 'invalid_signature');
  }
  return v;
}

/** A person's name as a signature: the same rules, applied instead of refused. */
const fromName = (name: string) =>
  name
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SIGNATURE_MAX)
    .trim();

export async function getSignaturePreference(
  db: Db | Tx,
  userId: string,
): Promise<SignaturePreference> {
  const [u] = await db
    .select({ signMessages: users.signMessages, signature: users.signature })
    .from(users)
    .where(eq(users.id, userId));
  return u ?? { signMessages: false, signature: null };
}

export async function setSignaturePreference(
  db: Db | Tx,
  userId: string,
  patch: { signMessages?: boolean | undefined; signature?: string | null | undefined },
): Promise<void> {
  await db
    .update(users)
    .set({
      ...(patch.signMessages === undefined ? {} : { signMessages: patch.signMessages }),
      ...(patch.signature === undefined ? {} : { signature: cleanSignature(patch.signature) }),
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));
}

/** The signature this person's next message carries, or null when they do not sign. */
export async function activeSignature(tx: Tx, userId: string): Promise<string | null> {
  const [u] = await tx
    .select({ on: users.signMessages, signature: users.signature, name: users.name })
    .from(users)
    .where(eq(users.id, userId));
  if (!u?.on) return null;
  return u.signature ?? (fromName(u.name) || null);
}

const prefix = (signature: string) => `*${signature}:*\n`;

/** What the customer reads (criterion 10). */
export const signed = (signature: string | undefined | null, text: string): string =>
  signature ? prefix(signature) + text : text;

/** The text without the signature line, for an edit made on the phone of a signed message. */
export const unsigned = (signature: unknown, text: string): string =>
  typeof signature === 'string' && text.startsWith(prefix(signature))
    ? text.slice(prefix(signature).length)
    : text;

// The panel's language of one person (65-i18n-web, AD-084). Only the panel reads it: nothing sent to
// a customer depends on it.
import { eq } from 'drizzle-orm';
import type { Db, Tx } from './client.js';
import { users } from './schema.js';

export const PANEL_LOCALES = ['en', 'pt-BR'] as const;
export type PanelLocale = (typeof PANEL_LOCALES)[number];

/** The language the person picked, or null: the panel then follows the browser. */
export async function getLocalePreference(
  db: Db | Tx,
  userId: string,
): Promise<PanelLocale | null> {
  const [u] = await db.select({ locale: users.locale }).from(users).where(eq(users.id, userId));
  return u?.locale ?? null;
}

export async function setLocalePreference(
  db: Db | Tx,
  userId: string,
  locale: PanelLocale | null,
): Promise<void> {
  await db.update(users).set({ locale, updatedAt: new Date() }).where(eq(users.id, userId));
}

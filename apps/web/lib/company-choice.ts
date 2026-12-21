/**
 * The company a page with a company picker opens on (48-screen-layout criteria 11, 12, AD-062).
 * The choice is a convenience kept per user in the browser; it never names a company the person
 * cannot see, because only ids from the page's own list are returned.
 */

export interface PickableCompany {
  id: string;
  isDefault?: boolean;
}

/**
 * In order: the company in the page's link, the one the person last picked on any page, the
 * agency's default company, the first of the list; '' for an empty list. Each only when it is in
 * `list`.
 */
export function pickCompany(
  list: readonly PickableCompany[],
  opts: { wanted?: string | null; remembered?: string | null } = {},
): string {
  const has = (id: string | null | undefined) => !!id && list.some((c) => c.id === id);
  if (has(opts.wanted)) return opts.wanted as string;
  if (has(opts.remembered)) return opts.remembered as string;
  return list.find((c) => c.isDefault)?.id ?? list[0]?.id ?? '';
}

/** The browser storage key of a user's choice. */
export const companyKey = (userId: string) => `sb:company:${userId}`;

/** Minimal storage, so tests pass a fake; `localStorage` in the browser. */
export interface ChoiceStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The remembered company id, or null when there is none or storage throws (private mode). */
export function readChoice(store: ChoiceStore | null | undefined, userId: string): string | null {
  try {
    return store?.getItem(companyKey(userId)) ?? null;
  } catch {
    return null;
  }
}

/** Remembers a choice; a storage that throws is ignored (the page falls back to the default). */
export function writeChoice(
  store: ChoiceStore | null | undefined,
  userId: string,
  companyId: string,
): void {
  if (!companyId) return;
  try {
    store?.setItem(companyKey(userId), companyId);
  } catch {
    // nothing to do: criterion 12 falls back to criterion 11
  }
}

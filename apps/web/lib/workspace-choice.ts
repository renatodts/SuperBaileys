/**
 * The workspace a page with a workspace picker opens on (48-screen-layout criteria 11, 12, AD-062).
 * The choice is a convenience kept per user in the browser; it never names a workspace the person
 * cannot see, because only ids from the page's own list are returned.
 */

export interface PickableWorkspace {
  id: string;
  isDefault?: boolean;
}

/**
 * In order: the workspace in the page's link, the one the person last picked on any page, the
 * installation's default workspace, the first of the list; '' for an empty list. Each only when it is in
 * `list`.
 */
export function pickWorkspace(
  list: readonly PickableWorkspace[],
  opts: { wanted?: string | null; remembered?: string | null } = {},
): string {
  const has = (id: string | null | undefined) => !!id && list.some((c) => c.id === id);
  if (has(opts.wanted)) return opts.wanted as string;
  if (has(opts.remembered)) return opts.remembered as string;
  return list.find((c) => c.isDefault)?.id ?? list[0]?.id ?? '';
}

/** The browser storage key of a user's choice. */
export const workspaceKey = (userId: string) => `sb:workspace:${userId}`;

/** Minimal storage, so tests pass a fake; `localStorage` in the browser. */
export interface ChoiceStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The remembered workspace id, or null when there is none or storage throws (private mode). */
export function readChoice(store: ChoiceStore | null | undefined, userId: string): string | null {
  try {
    // the key of v0.1.0, until the next choice
    return store?.getItem(workspaceKey(userId)) ?? store?.getItem(`sb:company:${userId}`) ?? null;
  } catch {
    return null;
  }
}

/** Remembers a choice; a storage that throws is ignored (the page falls back to the default). */
export function writeChoice(
  store: ChoiceStore | null | undefined,
  userId: string,
  workspaceId: string,
): void {
  if (!workspaceId) return;
  try {
    store?.setItem(workspaceKey(userId), workspaceId);
  } catch {
    // nothing to do: criterion 12 falls back to criterion 11
  }
}

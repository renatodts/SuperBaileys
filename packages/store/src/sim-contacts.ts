import type { StoreChange } from './contract.js';
import type { SimEvent } from './sim-sales.js';

// The contacts of the simulated store, and its own reading of what changed (72-store-contacts
// criterion 20): the rules of docs/store-contract.md.

/** The key the simulated store reads our changes with. */
export const SIM_FEED_KEY = 'simulated-store-feed-key';

export interface SimContact {
  id: string;
  version: number;
  deleted: boolean;
  name: string | null;
  whatsapp: string | null;
  email: string | null;
}

type Reply = [status: number, body: unknown];
const text = (v: unknown) => v === null || typeof v === 'string';

/** Applies `contact.changed` or `contact.deleted` to `contacts`. */
export function applyContactEvent(contacts: Map<string, SimContact>, event: SimEvent): Reply {
  const invalid = (field: string): Reply => [400, { error: 'invalid', field }];
  const data = event.data as Partial<SimContact>;
  if (typeof data?.id !== 'string' || !data.id) return invalid('data.id');
  const { id, version } = data;
  if (!Number.isInteger(version) || version === undefined || version < 1) {
    return invalid('data.version');
  }
  const deleted = event.type === 'contact.deleted';
  if (!deleted) {
    for (const key of ['name', 'whatsapp', 'email'] as const) {
      if (!text(data[key])) return invalid(`data.${key}`);
    }
  }
  if (version <= (contacts.get(id)?.version ?? 0)) return [200, { applied: false }];
  const { name = null, whatsapp = null, email = null } = deleted ? {} : data;
  contacts.set(id, { id, version, deleted, name, whatsapp, email });
  return [200, { applied: true }];
}

/** Reads every page after a point; the point to give back the next time. */
export async function readFeed(
  address: string,
  key: string,
  after: string | null,
  apply: (change: StoreChange) => void,
): Promise<string | null> {
  let point = after;
  for (;;) {
    const url = new URL(address);
    if (point !== null) url.searchParams.set('after', point);
    const res = await fetch(url, { headers: { authorization: `Bearer ${key}` } });
    if (!res.ok) throw new Error(`reading of changes answered ${res.status}`);
    const page = (await res.json()) as { changes: StoreChange[]; next: string };
    for (const change of page.changes) apply(change);
    point = page.next;
    if (page.changes.length === 0) return point;
  }
}

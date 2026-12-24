import { z } from 'zod';

// Jobs and events are shared with v0.1.0 while an update runs, or after going back to it: a queue may
// hold what the other version wrote, for a day when it is delayed. It called a workspace a company, names
// its organization in each and refuses a name it does not know, so this version reads both shapes and
// writes the old one (118-workspaces-only criterion 23).

type OrganizationOf = (workspaceId: string) => Promise<string | null>;

/** Where v0.1.0 finds the workspaces made since; also what a process that never asked writes. */
const LATER = '00000000-0000-4000-8000-0000000000ff';
let read: OrganizationOf | null = null;
const known = new Map<string, Promise<string>>();

/** Each service says, when it starts, how the organization of a workspace is read. */
export function setOldOrganizations(organizationOf: OrganizationOf | null): void {
  read = organizationOf;
  known.clear();
}

/**
 * The organization v0.1.0 has a workspace in; it never changes. Everybody waits for the same reading, so
 * what a caller sends one after the other keeps its order.
 */
export function oldOrganization(workspaceId: string): Promise<string> {
  if (!read) return Promise.resolve(LATER);
  const have = known.get(workspaceId);
  if (have) return have;
  const ask = read;
  const asked = ask(workspaceId)
    .catch(() => ask(workspaceId))
    .catch(() => null)
    .then((found) => {
      // only v0.1.0 needs it: failing to read it never holds a message
      if (!found) known.delete(workspaceId);
      return found ?? LATER;
    });
  known.set(workspaceId, asked);
  return asked;
}

/** What goes to Redis: the job or event as v0.1.0 takes it. */
export async function forOldReaders<T extends { workspaceId: string }>(
  data: T,
): Promise<Omit<T, 'workspaceId'> & { companyId: string; agencyId: string }> {
  const { workspaceId, ...rest } = data;
  return { ...rest, companyId: workspaceId, agencyId: await oldOrganization(workspaceId) };
}

/** The schema of a job or event of a workspace, whichever version wrote it. */
export const ofWorkspace = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((data) => {
    if (typeof data !== 'object' || data === null || !('companyId' in data)) return data;
    const { agencyId: _, companyId, ...rest } = data as Record<string, unknown>;
    return { workspaceId: companyId, ...rest };
  }, schema);

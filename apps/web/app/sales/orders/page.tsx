import { redirect } from 'next/navigation';
import { one, type Query } from '../../../lib/settings';

export const dynamic = 'force-dynamic';

/** The orders of the store are with the closed sales (92-sales-tabs criterion 13): this address goes on working. */
export default async function OldAddress({ searchParams }: { searchParams: Promise<Query> }) {
  const workspaceId = one((await searchParams).workspaceId);
  redirect(
    `/sales?${new URLSearchParams({ tab: 'closed', ...(workspaceId ? { workspaceId } : {}) })}`,
  );
}

import { redirect } from 'next/navigation';
import { requireMe } from '../../../../lib/server';
import { type Query, salesSettingsAddress } from '../../../../lib/settings';

export const dynamic = 'force-dynamic';

/** The events of the store are in Settings (92-sales-tabs criterion 13): this address goes on working. */
export default async function OldAddress({ searchParams }: { searchParams: Promise<Query> }) {
  redirect(salesSettingsAddress(await requireMe(), 'store', await searchParams));
}

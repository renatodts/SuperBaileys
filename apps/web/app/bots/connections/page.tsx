import { redirect } from 'next/navigation';
import { requireMe } from '../../../lib/server';
import { sharedConnectionsAddress } from '../../../lib/settings';

export const dynamic = 'force-dynamic';

/** The connections left Bots for Settings (AD-138, AD-151); old links still open them. */
export default async function ConnectionsPage() {
  const me = await requireMe();
  if (me.isSuperAdmin) redirect(sharedConnectionsAddress(me));
  redirect(me.canManageTeam ? '/settings/ai' : '/');
}

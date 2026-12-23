import { redirect } from 'next/navigation';
import { requireMe } from '../../../lib/server';
import { AI_CONNECTIONS_HREF } from '../../../lib/settings';

export const dynamic = 'force-dynamic';

/** The connections left Bots for Settings › Platform (118-workspaces-only); old links still open them. */
export default async function ConnectionsPage() {
  redirect((await requireMe()).isSuperAdmin ? AI_CONNECTIONS_HREF : '/bots');
}

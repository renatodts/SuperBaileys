import { redirect } from 'next/navigation';
import { canWork } from '../lib/brand';
import { requireMe } from '../lib/server';
import { Inbox } from './inbox';
import { NoAccess } from './ui';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const me = await requireMe();
  // 05-accounts criterion 7: the super-admin with no agency goes to the settings of the platform, someone with
  // no access at all sees how to get it.
  if (me.isSuperAdmin && !me.activeAgencyId) redirect('/settings');
  if (!canWork(me)) return <NoAccess me={me} />;
  return <Inbox me={me} />;
}

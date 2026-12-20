import { redirect } from 'next/navigation';
import { requireMe } from '../lib/server';
import { Inbox } from './inbox';
import { NoAccess } from './ui';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const me = await requireMe();
  // 05-accounts criterion 7: the super-admin with no agency goes to the admin panel, someone with
  // no access at all sees how to get it.
  if (me.isSuperAdmin && !me.activeAgencyId) redirect('/admin');
  if (!me.activeAgencyId || (me.companies.length === 0 && !me.isMaster))
    return <NoAccess me={me} />;
  return <Inbox me={me} />;
}

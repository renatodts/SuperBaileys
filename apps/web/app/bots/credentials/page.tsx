import { redirect } from 'next/navigation';
import { canWork } from '../../../lib/brand';
import { requireMe } from '../../../lib/server';
import { CredentialsPage } from './list';

export const dynamic = 'force-dynamic';

export default async function HttpCredentialsPage() {
  const me = await requireMe();
  // 51-http-integrations criterion 1: company admins and agency masters, like MCPs
  if (!canWork(me) || !me.canManageTeam) redirect('/');
  return <CredentialsPage me={me} />;
}

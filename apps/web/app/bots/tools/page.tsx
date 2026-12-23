import { redirect } from 'next/navigation';
import { canWork } from '../../../lib/brand';
import { requireMe } from '../../../lib/server';
import { DefaultTools } from './tools';

export const dynamic = 'force-dynamic';

export default async function DefaultToolsPage() {
  const me = await requireMe();
  if (!canWork(me) || !me.canManageTeam) redirect('/');
  return <DefaultTools me={me} />;
}

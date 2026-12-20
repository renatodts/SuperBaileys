import { redirect } from 'next/navigation';
import { canWork } from '../../../lib/brand';
import { requireMe } from '../../../lib/server';
import { Connections } from './connections';

export const dynamic = 'force-dynamic';

export default async function ConnectionsPage() {
  const me = await requireMe();
  // 13-ai-agents criteria 9, 30: the agency's AI keys are for masters only
  if (!canWork(me) || !me.isMaster) redirect(me.canManageTeam ? '/bots' : '/');
  return <Connections me={me} />;
}

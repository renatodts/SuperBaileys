import { redirect } from 'next/navigation';
import { canWork } from '../../../lib/brand';
import { requireMe } from '../../../lib/server';
import { AiAgentList } from './list';

export const dynamic = 'force-dynamic';

export default async function AiAgentsPage() {
  const me = await requireMe();
  // 13-ai-agents criteria 16, 21: company admins and agency masters
  if (!canWork(me) || !me.canManageTeam) redirect('/');
  return <AiAgentList me={me} />;
}

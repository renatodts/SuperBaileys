import { redirect } from 'next/navigation';
import { canWork } from '../../../lib/brand';
import { requireMe } from '../../../lib/server';
import { DefaultTools } from './tools';

export const dynamic = 'force-dynamic';

export default async function DefaultToolsPage() {
  const me = await requireMe();
  if (!canWork(me) || !me.canManageTeam) redirect('/');
  // the agency's choice; a company's own setting is in the AI agents' "Settings"
  if (!me.isMaster) redirect('/bots/ai');
  return <DefaultTools me={me} />;
}

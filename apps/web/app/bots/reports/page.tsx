import { redirect } from 'next/navigation';
import { canWork } from '../../../lib/brand';
import { requireMe } from '../../../lib/server';
import { BotReports } from './reports';

export const dynamic = 'force-dynamic';

export default async function BotReportsPage() {
  const me = await requireMe();
  // 33-bot-fixes-reports criterion 18: company admins and agency masters, like "Fluxos"
  if (!canWork(me) || !me.canManageTeam) redirect('/');
  return <BotReports me={me} />;
}

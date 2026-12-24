import { redirect } from 'next/navigation';
import { canWork } from '../../lib/brand';
import { requireMe } from '../../lib/server';
import { BotList } from './list';

export const dynamic = 'force-dynamic';

export default async function BotsPage() {
  const me = await requireMe();
  // 11-bot criterion 1: "Bots" is for workspace admins
  if (!canWork(me) || !me.canManageTeam) redirect('/');
  return <BotList me={me} />;
}

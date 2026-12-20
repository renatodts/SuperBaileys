import { redirect } from 'next/navigation';
import { canWork } from '../../../lib/brand';
import { requireMe } from '../../../lib/server';
import { AgentEditor } from './editor';

export const dynamic = 'force-dynamic';

export default async function BotPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await requireMe();
  if (!canWork(me) || !me.canManageTeam) redirect('/');
  const { id } = await params;
  return <AgentEditor me={me} id={id} />;
}

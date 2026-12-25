import { redirect } from 'next/navigation';
import { canWork } from '../../../lib/brand';
import { requireMe } from '../../../lib/server';
import { KnowledgeList } from './list';

export const dynamic = 'force-dynamic';

export default async function KnowledgePage({
  searchParams,
}: {
  searchParams: Promise<{ workspace?: string | string[] }>;
}) {
  const me = await requireMe();
  // 36-knowledge-base criterion 1: workspace admins, like Skills
  if (!canWork(me) || !me.canManageTeam) redirect('/');
  // Settings › AI connections links here for the workspace being set up
  const { workspace } = await searchParams;
  return <KnowledgeList me={me} wanted={typeof workspace === 'string' ? workspace : undefined} />;
}

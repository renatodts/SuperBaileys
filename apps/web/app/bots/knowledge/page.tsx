import { redirect } from 'next/navigation';
import { canWork } from '../../../lib/brand';
import { requireMe } from '../../../lib/server';
import { KnowledgeList } from './list';

export const dynamic = 'force-dynamic';

export default async function KnowledgePage() {
  const me = await requireMe();
  // 36-knowledge-base criterion 1: company admins and agency masters, like Skills
  if (!canWork(me) || !me.canManageTeam) redirect('/');
  return <KnowledgeList me={me} />;
}

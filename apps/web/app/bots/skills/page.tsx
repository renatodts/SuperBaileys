import { redirect } from 'next/navigation';
import { canWork } from '../../../lib/brand';
import { requireMe } from '../../../lib/server';
import { SkillList } from './list';

export const dynamic = 'force-dynamic';

export default async function SkillsPage() {
  const me = await requireMe();
  // 18-ai-tools criterion 20: company admins and agency masters, like AI agents
  if (!canWork(me) || !me.canManageTeam) redirect('/');
  return <SkillList me={me} />;
}

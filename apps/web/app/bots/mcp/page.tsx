import { redirect } from 'next/navigation';
import { canWork } from '../../../lib/brand';
import { requireMe } from '../../../lib/server';
import { McpPage } from './list';

export const dynamic = 'force-dynamic';

export default async function McpServersPage() {
  const me = await requireMe();
  // 35-mcp-servers criterion 1: company admins and agency masters, like Skills
  if (!canWork(me) || !me.canManageTeam) redirect('/');
  return <McpPage me={me} />;
}

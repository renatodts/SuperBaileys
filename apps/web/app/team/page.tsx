import { redirect } from 'next/navigation';
import { requireMe } from '../../lib/server';
import { Team } from './team';

export const dynamic = 'force-dynamic';

export default async function TeamPage() {
  const me = await requireMe();
  if (!me.canManageTeam) redirect('/');
  return <Team me={me} />;
}

import { redirect } from 'next/navigation';
import { canWork } from '../../lib/brand';
import { requireMe } from '../../lib/server';
import { Numbers } from './numbers';

export const dynamic = 'force-dynamic';

export default async function NumbersPage() {
  const me = await requireMe();
  // 06-white-label criterion 26: no numbers page for someone with no workspace to work in
  if (!canWork(me)) redirect('/');
  return <Numbers me={me} />;
}

import { redirect } from 'next/navigation';
import { canWork } from '../../lib/brand';
import { requireMe } from '../../lib/server';
import { SalesBoard } from './board';

export const dynamic = 'force-dynamic';

export default async function SalesPage() {
  const me = await requireMe();
  // 09-sales criterion 1: no funnel for someone with no company to work in
  if (!canWork(me)) redirect('/');
  return <SalesBoard me={me} />;
}

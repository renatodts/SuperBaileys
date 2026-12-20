import { redirect } from 'next/navigation';
import { canWork } from '../../../lib/brand';
import { requireMe } from '../../../lib/server';
import { DealView } from './deal';

export const dynamic = 'force-dynamic';

export default async function DealPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await requireMe();
  if (!canWork(me)) redirect('/');
  const { id } = await params;
  return <DealView me={me} id={id} />;
}

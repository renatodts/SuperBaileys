import { redirect } from 'next/navigation';
import { canWork } from '../../../lib/brand';
import { requireMe } from '../../../lib/server';
import { ContactView } from './contact';

export const dynamic = 'force-dynamic';

export default async function ContactPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await requireMe();
  if (!canWork(me)) redirect('/');
  const { id } = await params;
  return <ContactView me={me} id={id} />;
}

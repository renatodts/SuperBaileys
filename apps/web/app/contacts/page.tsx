import { redirect } from 'next/navigation';
import { canWork } from '../../lib/brand';
import { requireMe } from '../../lib/server';
import { Contacts } from './contacts';

export const dynamic = 'force-dynamic';

export default async function ContactsPage() {
  const me = await requireMe();
  // 08-crm criterion 1: no contacts page for someone with no workspace to work in
  if (!canWork(me)) redirect('/');
  return <Contacts me={me} />;
}

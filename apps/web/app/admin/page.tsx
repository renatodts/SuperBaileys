import { redirect } from 'next/navigation';
import { requireMe } from '../../lib/server';
import { Admin } from './admin';

export const dynamic = 'force-dynamic';

export default async function AdminPage() {
  const me = await requireMe();
  if (!me.isSuperAdmin) redirect('/');
  return <Admin me={me} version={process.env.APP_VERSION || null} />;
}

import { redirect } from 'next/navigation';
import { canWork } from '../../lib/brand';
import { requireMe } from '../../lib/server';
import { SalesBoard } from './board';

export const dynamic = 'force-dynamic';

export default async function SalesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const me = await requireMe();
  // 09-sales criterion 1: no funnel for someone with no company to work in
  if (!canWork(me)) redirect('/');
  // 10-chat-voice-deals criterion 13: "Ver todos no funil" opens on a company and a contact
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : undefined);
  return (
    <SalesBoard
      me={me}
      companyId={one(sp.companyId)}
      contact={one(sp.contact)}
      pipeline={one(sp.pipeline)}
    />
  );
}

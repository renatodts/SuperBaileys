import { redirect } from 'next/navigation';
import { canWork, lacksCompany } from '../../lib/brand';
import { salesTabOf } from '../../lib/sales';
import { getT, requireMe } from '../../lib/server';
import { TopBar } from '../chrome';
import { NoCompany } from '../ui';
import { Sales } from './sales';

export const dynamic = 'force-dynamic';

export default async function SalesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const me = await requireMe();
  // 09-sales criterion 1: no funnel for someone with no company to work in
  if (!canWork(me)) redirect('/');
  if (lacksCompany(me)) {
    const tr = await getT();
    return (
      <div className="app">
        <TopBar me={me} current="sales" />
        <main className="page sales">
          <h1>{tr('sales.sales')}</h1>
          <NoCompany />
        </main>
      </div>
    );
  }
  // 10-chat-voice-deals criterion 13: "See all in the pipeline" opens on a company and a contact
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : undefined);
  return (
    <Sales
      me={me}
      companyId={one(sp.companyId)}
      contact={one(sp.contact)}
      pipeline={one(sp.pipeline)}
      tab={salesTabOf(one(sp.tab))}
    />
  );
}

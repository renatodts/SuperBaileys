import { redirect } from 'next/navigation';
import { getT, requireMe } from '../../../lib/server';
import { TopBar } from '../../chrome';
import { Icon } from '../../visual';
import { StoreSettings } from './store';

export const dynamic = 'force-dynamic';

/** The company's online store (69-store-products criterion 2): admins and masters only. */
export default async function StorePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const tr = await getT();
  const { companyId } = await searchParams;
  const me = await requireMe();
  const managed = me.companies.filter((c) => c.role === 'admin');
  if (managed.length === 0) redirect('/sales');
  return (
    <div className="app">
      <TopBar me={me} current="sales" />
      <main className="page store-page">
        <p>
          <a href="/sales" className="back-link">
            <Icon name="back" size={16} /> {tr('sales.sales')}
          </a>
        </p>
        <h1>{tr('store.store')}</h1>
        <p className="muted">{tr('store.intro')}</p>
        <StoreSettings
          companies={managed}
          userId={me.user.id}
          wanted={typeof companyId === 'string' ? companyId : undefined}
        />
      </main>
    </div>
  );
}

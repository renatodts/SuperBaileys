import { redirect } from 'next/navigation';
import { canWork, lacksCompany } from '../../../lib/brand';
import { getT, requireMe } from '../../../lib/server';
import { TopBar } from '../../chrome';
import { NoCompany } from '../../ui';
import { Icon } from '../../visual';
import { CompanyOrders } from './company-orders';

export const dynamic = 'force-dynamic';

/** The company's store orders (71-store-orders criterion 20): every member. */
export default async function StoreOrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const tr = await getT();
  const { companyId } = await searchParams;
  const me = await requireMe();
  if (!canWork(me)) redirect('/');
  return (
    <div className="app">
      <TopBar me={me} current="sales" />
      <main className="page orders-page">
        <p>
          <a href="/sales" className="back-link">
            <Icon name="back" size={16} /> {tr('sales.sales')}
          </a>
        </p>
        <h1>{tr('orders.storeOrders')}</h1>
        <p className="muted">{tr('orders.about')}</p>
        {lacksCompany(me) ? (
          <NoCompany />
        ) : (
          <CompanyOrders
            companies={me.companies}
            userId={me.user.id}
            wanted={typeof companyId === 'string' ? companyId : undefined}
          />
        )}
      </main>
    </div>
  );
}

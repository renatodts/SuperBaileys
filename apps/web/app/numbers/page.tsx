import { requireMe } from '../../lib/server';
import { Numbers } from './numbers';

export const dynamic = 'force-dynamic';

export default async function NumbersPage() {
  const me = await requireMe();
  return <Numbers me={me} />;
}

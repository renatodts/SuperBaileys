import { requireMe } from '../lib/server';
import { Inbox } from './inbox';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const me = await requireMe();
  return <Inbox me={me} />;
}

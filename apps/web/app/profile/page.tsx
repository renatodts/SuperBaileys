import { requireMe } from '../../lib/server';
import { Profile } from './profile';

export const dynamic = 'force-dynamic';

export default async function ProfilePage() {
  const me = await requireMe();
  return <Profile me={me} />;
}

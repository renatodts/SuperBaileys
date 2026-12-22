import { redirect } from 'next/navigation';
import { requireMe } from '../../lib/server';
import { settingsHome } from '../../lib/settings';

export const dynamic = 'force-dynamic';

export default async function SettingsHome() {
  redirect(settingsHome(await requireMe()));
}

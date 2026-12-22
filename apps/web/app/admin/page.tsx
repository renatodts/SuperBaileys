import { redirect } from 'next/navigation';

/** The old address of the platform's settings (79-settings-page criterion 4). */
export default function AdminPage() {
  redirect('/settings/platform');
}

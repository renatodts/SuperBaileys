import { redirect } from 'next/navigation';

/** The old address of the person's own settings (79-settings-page criterion 4). */
export default function ProfilePage() {
  redirect('/settings/profile');
}

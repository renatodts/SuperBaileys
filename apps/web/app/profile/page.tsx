import { redirect } from 'next/navigation';

/** The old address of the person's own settings (82-settings-page criterion 4). */
export default function ProfilePage() {
  redirect('/settings/profile');
}

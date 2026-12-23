import { redirect } from 'next/navigation';

/** The old address of the agencies (82-settings-page criterion 4). */
export default function AdminPage() {
  redirect('/settings/agency');
}

import type { ReactNode } from 'react';
import { LinkHolder } from './link-holder';

/** Stays while the person goes from one category to another (82-settings-page criterion 6). */
export default function SettingsLayout({ children }: { children: ReactNode }) {
  return <LinkHolder>{children}</LinkHolder>;
}

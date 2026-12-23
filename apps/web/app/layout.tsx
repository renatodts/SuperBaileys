import { Toaster } from '@superbaileys/ui';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { brandVars } from '../lib/brand';
import { loadBrand, loadLocale } from '../lib/server';
import { BrandProvider } from './brand';
import { I18nProvider } from './i18n';
import { PageOpened } from './page-opened';
import '@superbaileys/ui/card.css';
import '@superbaileys/ui/chips.css';
import '@superbaileys/ui/drawer.css';
import '@superbaileys/ui/menu.css';
import '@superbaileys/ui/modal.css';
import '@superbaileys/ui/section-nav.css';
import '@superbaileys/ui/side-panel.css';
import '@superbaileys/ui/skeleton.css';
import '@superbaileys/ui/sortable.css';
import '@xyflow/react/dist/base.css';
import '@superbaileys/ui/switch.css';
import '@superbaileys/ui/toast.css';
import '@superbaileys/ui/tour.css';
import './globals.css';
import './onboarding.css';
import './skeletons.css';

export const dynamic = 'force-dynamic';

// 06-white-label criteria 5, 13: the title, favicon and colours of the request's brand.
export async function generateMetadata(): Promise<Metadata> {
  const brand = await loadBrand();
  return {
    title: brand.appName,
    ...(brand.logoUrl ? { icons: { icon: brand.logoUrl } } : {}),
  };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [brand, { locale, saved, currency }] = await Promise.all([loadBrand(), loadLocale()]);
  return (
    <html lang={locale} style={brandVars(brand)}>
      <body>
        <I18nProvider locale={locale} saved={saved} currency={currency}>
          <PageOpened />
          <BrandProvider brand={brand}>{children}</BrandProvider>
          <Toaster
            headers=".modal-head, .side-panel-head, .chat-panel > header, .contact-panel > header, .chat > header, .topbar"
            within=".chat-main, main"
          />
        </I18nProvider>
      </body>
    </html>
  );
}

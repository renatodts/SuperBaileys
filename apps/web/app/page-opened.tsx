'use client';

import { skeletonsNavigated } from '@superbaileys/ui';
import { usePathname } from 'next/navigation';
import { useInsertionEffect } from 'react';

/** Tells the skeletons that another page opened, by a full load or by a link inside the panel (AD-119). */
export function PageOpened() {
  const path = usePathname();
  // before the layout effects of the page's skeletons
  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs again for each page
  useInsertionEffect(() => skeletonsNavigated('page'), [path]);
  return null;
}

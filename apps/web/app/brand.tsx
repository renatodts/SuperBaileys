'use client';

import { createContext, type ReactNode, useContext, useState } from 'react';
import { type Brand, DEFAULT_BRAND } from '../lib/brand';
import { Icon } from './visual';

// White-label (06-white-label): the request's brand, loaded once by the root layout.

const BrandContext = createContext<Brand>(DEFAULT_BRAND);

export function BrandProvider({ brand, children }: { brand: Brand; children: ReactNode }) {
  return <BrandContext.Provider value={brand}>{children}</BrandContext.Provider>;
}

export const useBrand = () => useContext(BrandContext);

/** Logo and app name; a logo that fails to load leaves the name alone (criterion 13). */
export function BrandMark({ brand, size = 'bar' }: { brand?: Brand; size?: 'bar' | 'login' }) {
  const fromContext = useBrand();
  const b = brand ?? fromContext;
  const [broken, setBroken] = useState(false);
  return (
    <span className={size === 'login' ? 'brand brand-login' : 'brand'}>
      {b.logoUrl && !broken && (
        // biome-ignore lint/performance/noImgElement: a same-origin logo; next/image adds nothing here
        <img src={b.logoUrl} alt="" onError={() => setBroken(true)} />
      )}
      {!b.logoUrl && b.appName === DEFAULT_BRAND.appName && (
        <span className="emblem">
          <Icon name="chat" size={23} />
        </span>
      )}
      <span>{b.appName}</span>
    </span>
  );
}
